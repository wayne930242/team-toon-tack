/**
 * Linear completion handler
 */

import type { CompletionMode } from "../../utils.js";
import { createAdapter } from "../adapters/index.js";
import { updateIssueStatus } from "../linear.js";
import { writeErrorCode } from "../machine/index.js";
import { getStatusTransitions } from "../status-helpers.js";
import { commentMissing, postCompletionComment } from "./comment.js";
import { updateParentStatus, updateParentToTesting } from "./parent-issue.js";
import type { CompletionContext, CompletionResult } from "./types.js";

/** Linear calls the completion handlers make; injectable so tests need no network. */
export interface CompletionDeps {
	updateIssueStatus: typeof updateIssueStatus;
	updateParentToTesting: typeof updateParentToTesting;
}

const defaultDeps: CompletionDeps = {
	updateIssueStatus,
	updateParentToTesting,
};

const STRICT_FALLBACK_HINT =
	'completion_mode is upstream_strict; set it to "upstream_not_strict" or "simple" (ttt config) to keep Done';

function logParentUnchanged(
	parentIssueId: string,
	unfinishedChildren: string[],
): void {
	console.log(
		`Linear: Parent ${parentIssueId} unchanged (unfinished sub-issues: ${unfinishedChildren.join(", ")})`,
	);
}

/**
 * Handle simple completion mode
 * Mark task as done, also mark parent as done once all its sub-issues are finished
 */
async function handleSimpleCompletion(
	context: CompletionContext,
): Promise<CompletionResult> {
	const { task, config, localConfig } = context;
	const transitions = getStatusTransitions(config);

	// Mark task as done
	const successWrite = await updateIssueStatus(
		task.linearId,
		transitions.done,
		config,
		localConfig.team,
	);
	if (successWrite.success) {
		console.log(`Linear: ${task.id} → ${transitions.done}`);
	} else {
		return {
			success: false,
			status: task.status,
			message: `Failed to move ${task.id} to ${transitions.done}`,
			errorCode: writeErrorCode(successWrite),
		};
	}

	// Also mark parent as done if exists
	let parent: CompletionResult["parent"];
	if (task.parentIssueId) {
		const result = await updateParentStatus(
			task.parentIssueId,
			task.id,
			transitions.done,
			localConfig.qa_pm_teams,
			config,
		);
		if (result.success) {
			console.log(`Linear: Parent ${task.parentIssueId} → ${transitions.done}`);
			parent = { id: task.parentIssueId, status: transitions.done };
		} else if (result.unfinishedChildren?.length) {
			logParentUnchanged(task.parentIssueId, result.unfinishedChildren);
		}
	}

	return { success: true, status: transitions.done, ...(parent && { parent }) };
}

/**
 * Handle strict review completion mode
 * Mark task to dev team's testing status
 */
async function handleStrictReview(
	context: CompletionContext,
): Promise<CompletionResult> {
	const { task, config, localConfig } = context;
	const transitions = getStatusTransitions(config);

	// Get the testing status to use (from dev team)
	const devTestingStatus =
		localConfig.dev_testing_status || transitions.testing;

	if (devTestingStatus) {
		const successWrite = await updateIssueStatus(
			task.linearId,
			devTestingStatus,
			config,
			localConfig.team,
		);
		if (successWrite.success) {
			console.log(`Linear: ${task.id} → ${devTestingStatus}`);
		} else {
			return {
				success: false,
				status: task.status,
				message: `Failed to move ${task.id} to ${devTestingStatus}`,
				errorCode: writeErrorCode(successWrite),
			};
		}

		// Also mark parent to testing if exists
		let parent: CompletionResult["parent"];
		if (task.parentIssueId && localConfig.qa_pm_teams?.length) {
			const result = await updateParentToTesting(
				task.parentIssueId,
				task.id,
				localConfig.qa_pm_teams,
				config,
				devTestingStatus,
			);
			if (result.success) {
				console.log(
					`Linear: Parent ${task.parentIssueId} → ${result.testingStatus}`,
				);
				parent = {
					id: task.parentIssueId,
					status: result.testingStatus ?? devTestingStatus,
				};
			} else if (result.unfinishedChildren?.length) {
				logParentUnchanged(task.parentIssueId, result.unfinishedChildren);
			}
		}

		return {
			success: true,
			status: devTestingStatus,
			...(parent && { parent }),
		};
	}

	// Fallback to done if no testing status configured
	console.warn("No dev testing status configured, falling back to done");
	const successWrite = await updateIssueStatus(
		task.linearId,
		transitions.done,
		config,
		localConfig.team,
	);
	if (successWrite.success) {
		console.log(`Linear: ${task.id} → ${transitions.done}`);
	} else {
		return {
			success: false,
			status: task.status,
			message: `Failed to move ${task.id} to ${transitions.done}`,
			errorCode: writeErrorCode(successWrite),
		};
	}

	return { success: true, status: transitions.done };
}

/**
 * Handle upstream completion modes (upstream_strict and upstream_not_strict)
 * Mark as done, then update parent to testing
 */
export async function handleUpstreamCompletion(
	context: CompletionContext,
	isStrict: boolean,
	deps: CompletionDeps = defaultDeps,
): Promise<CompletionResult> {
	const { task, config, localConfig } = context;
	const transitions = getStatusTransitions(config);

	// Get the testing status to use (from dev team)
	const devTestingStatus =
		localConfig.dev_testing_status || transitions.testing;

	const canUpdateParent = Boolean(
		task.parentIssueId && localConfig.qa_pm_teams?.length,
	);

	// upstream_strict with nothing to hand off to ends in testing anyway, so go
	// there directly instead of writing Done and overwriting it a moment later
	if (isStrict && !canUpdateParent && devTestingStatus) {
		const reason = task.parentIssueId
			? "qa_pm_teams is not configured"
			: "no parent issue";
		const successWrite = await deps.updateIssueStatus(
			task.linearId,
			devTestingStatus,
			config,
			localConfig.team,
		);
		if (successWrite.success) {
			console.log(
				`Linear: ${task.id} → ${devTestingStatus} (${reason}; ${STRICT_FALLBACK_HINT})`,
			);
			return { success: true, status: devTestingStatus };
		}
		return {
			success: false,
			status: task.status,
			message: `Failed to move ${task.id} to ${devTestingStatus}`,
			errorCode: writeErrorCode(successWrite),
		};
	}

	// First, mark as done
	const doneSuccessWrite = await deps.updateIssueStatus(
		task.linearId,
		transitions.done,
		config,
		localConfig.team,
	);
	if (doneSuccessWrite.success) {
		console.log(`Linear: ${task.id} → ${transitions.done}`);
	}

	// Try to update parent to testing
	let parentUpdateSuccess = false;
	let parentTestingStatus: string | undefined;
	// Parent is valid but waits for its other sub-issues; it moves when the last one completes
	let parentAwaitingSiblings = false;

	if (task.parentIssueId && canUpdateParent) {
		const result = await deps.updateParentToTesting(
			task.parentIssueId,
			task.id,
			localConfig.qa_pm_teams ?? [],
			config,
			devTestingStatus,
		);
		parentUpdateSuccess = result.success;
		parentTestingStatus = result.testingStatus;

		if (parentUpdateSuccess) {
			console.log(
				`Linear: Parent ${task.parentIssueId} → ${parentTestingStatus}`,
			);
		} else if (result.unfinishedChildren?.length) {
			parentAwaitingSiblings = true;
			logParentUnchanged(task.parentIssueId, result.unfinishedChildren);
		}
	}

	// Fallback logic for upstream_strict
	if (
		isStrict &&
		!parentUpdateSuccess &&
		!parentAwaitingSiblings &&
		devTestingStatus
	) {
		// Parent could not be moved to testing, fallback to testing
		const fallbackSuccessWrite = await deps.updateIssueStatus(
			task.linearId,
			devTestingStatus,
			config,
			localConfig.team,
		);
		if (fallbackSuccessWrite.success) {
			console.log(
				`Linear: ${task.id} → ${devTestingStatus} (fallback: parent ${task.parentIssueId} could not be moved to testing - its team is not in qa_pm_teams or the update failed; ${STRICT_FALLBACK_HINT})`,
			);
			return { success: true, status: devTestingStatus };
		}
		return {
			success: false,
			status: task.status,
			message: `Failed to move ${task.id} to ${devTestingStatus}`,
			errorCode: writeErrorCode(fallbackSuccessWrite),
		};
	}

	if (!doneSuccessWrite.success) {
		return {
			success: false,
			status: task.status,
			message: `Failed to move ${task.id} to ${transitions.done}`,
			errorCode: writeErrorCode(doneSuccessWrite),
		};
	}

	return {
		success: true,
		status: transitions.done,
		...(parentUpdateSuccess && task.parentIssueId && parentTestingStatus
			? { parent: { id: task.parentIssueId, status: parentTestingStatus } }
			: {}),
	};
}

/**
 * Handle Linear task completion with complex completion modes
 */
export async function handleLinearCompletion(
	context: CompletionContext,
): Promise<CompletionResult> {
	const { task, localConfig, commit, promptMessage } = context;

	// Determine completion mode
	const completionMode: CompletionMode =
		localConfig.completion_mode ||
		(localConfig.qa_pm_teams && localConfig.qa_pm_teams.length > 0
			? "upstream_strict"
			: "simple");

	let result: CompletionResult;

	// Execute based on completion mode
	switch (completionMode) {
		case "simple":
			result = await handleSimpleCompletion(context);
			break;

		case "strict_review":
			result = await handleStrictReview(context);
			break;

		case "upstream_strict":
			result = await handleUpstreamCompletion(context, true);
			break;

		case "upstream_not_strict":
			result = await handleUpstreamCompletion(context, false);
			break;

		default:
			result = await handleSimpleCompletion(context);
	}

	// A message stands on its own; a commit is optional.
	if (result.success && promptMessage) {
		const comment = await postCompletionComment(
			createAdapter(context.config),
			task,
			commit,
			promptMessage,
		);
		if (!comment.ok) {
			return {
				...commentMissing(task, result.status ?? task.status, comment.reason),
				...(result.parent && { parent: result.parent }),
			};
		}
		console.log(
			comment.posted ? "Linear: 已新增完成留言" : "Linear: 完成留言已存在",
		);
		result.commented = comment.posted;
	}

	return result;
}
