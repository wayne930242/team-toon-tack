/**
 * Linear completion handler
 */

import { type CompletionMode, getLinearClient } from "../../utils.js";
import { createAdapter } from "../adapters/index.js";
import { updateIssueStatus } from "../linear.js";
import { writeErrorCode } from "../machine/index.js";
import { closedAs, getStatusTransitions } from "../ticket-state.js";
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

/** Mark the parent, if any, as done once all its sub-issues are finished. */
async function moveParentToDone({
	task,
	config,
	localConfig,
}: CompletionContext): Promise<CompletionResult["parent"]> {
	if (!task.parentIssueId) return undefined;
	const { done } = getStatusTransitions(config);
	const result = await updateParentStatus(
		task.parentIssueId,
		task.id,
		done,
		localConfig.qa_pm_teams,
		config,
	);
	if (result.success) {
		console.log(`Linear: Parent ${task.parentIssueId} → ${done}`);
		return { id: task.parentIssueId, status: done };
	}
	if (result.unfinishedChildren?.length) {
		logParentUnchanged(task.parentIssueId, result.unfinishedChildren);
	}
	return undefined;
}

/** Hand the parent, if any, to its QA team's testing status, as above. */
async function moveParentToTesting({
	task,
	config,
	localConfig,
}: CompletionContext): Promise<CompletionResult["parent"]> {
	if (!task.parentIssueId || !localConfig.qa_pm_teams?.length) return undefined;
	const result = await updateParentToTesting(
		task.parentIssueId,
		task.id,
		localConfig.qa_pm_teams,
		config,
		localConfig.dev_testing_status || getStatusTransitions(config).testing,
	);
	if (result.success && result.testingStatus) {
		console.log(
			`Linear: Parent ${task.parentIssueId} → ${result.testingStatus}`,
		);
		return { id: task.parentIssueId, status: result.testingStatus };
	}
	if (result.unfinishedChildren?.length) {
		logParentUnchanged(task.parentIssueId, result.unfinishedChildren);
	}
	return undefined;
}

/**
 * A ticket the source already has in a status of type completed stays in
 * it, whatever the mode; only its parent moves. Undefined for any other.
 */
async function keepCompleted(
	context: CompletionContext,
	mode: CompletionMode,
): Promise<CompletionResult | undefined> {
	const { task } = context;
	const issue = await getLinearClient().issue(task.linearId);
	const state = await issue.state;
	if (!state || closedAs(state.type) !== "done") return undefined;
	console.log(`Linear: ${task.id} is already ${state.name}`);
	const parent = await (mode === "simple"
		? moveParentToDone(context)
		: moveParentToTesting(context));
	return {
		success: true,
		status: state.name,
		statusType: state.type,
		...(parent && { parent }),
	};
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

	const parent = await moveParentToDone(context);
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

		const parent = await moveParentToTesting(context);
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
				`Linear: ${task.id} → ${devTestingStatus} (fallback: parent ${task.parentIssueId} could not be moved to testing - it is canceled, its team is not in qa_pm_teams, or the update failed; ${STRICT_FALLBACK_HINT})`,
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

function completeByMode(
	context: CompletionContext,
	mode: CompletionMode,
): Promise<CompletionResult> {
	switch (mode) {
		case "strict_review":
			return handleStrictReview(context);
		case "upstream_strict":
			return handleUpstreamCompletion(context, true);
		case "upstream_not_strict":
			return handleUpstreamCompletion(context, false);
		default:
			return handleSimpleCompletion(context);
	}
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

	const kept = await keepCompleted(context, completionMode);
	const result = kept ?? (await completeByMode(context, completionMode));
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
