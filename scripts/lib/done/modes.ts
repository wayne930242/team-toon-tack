import type { CompletionMode } from "../../utils.js";
import { createAdapter } from "../adapters/index.js";
import { writeErrorCode } from "../machine/index.js";
import { getStatusTransitions } from "../status-helpers.js";
import { commentMissing, postCompletionComment } from "./comment.js";
import type {
	CompletionContext,
	CompletionPort,
	CompletionResult,
} from "./types.js";

const STRICT_FALLBACK_HINT =
	'completion_mode is upstream_strict; set it to "upstream_not_strict" or "simple" (ttt config) to keep Done';

function logParentUnchanged(
	name: string,
	parentIssueId: string,
	unfinishedChildren: string[],
): void {
	console.log(
		`${name}: Parent ${parentIssueId} unchanged (unfinished sub-issues: ${unfinishedChildren.join(", ")})`,
	);
}

/**
 * Handle simple completion mode
 * Mark task as done, also mark parent as done once all its sub-issues are finished
 */
async function handleSimpleCompletion(
	context: CompletionContext,
	port: CompletionPort,
): Promise<CompletionResult> {
	const { task, config } = context;
	const transitions = getStatusTransitions(config);

	// Mark task as done
	const successWrite = await port.moveTo(task, transitions.done);
	if (successWrite.success) {
		console.log(`${port.name}: ${task.id} → ${transitions.done}`);
	} else {
		return {
			success: false,
			status: task.status,
			message: `Failed to move ${task.id} to ${transitions.done}`,
			errorCode: writeErrorCode(successWrite),
		};
	}

	// Also mark parent as done if exists
	if (!task.parentIssueId) port.noParent?.(task.id);
	if (task.parentIssueId) {
		const result = await port.updateParentStatus(
			task.parentIssueId,
			task.id,
			transitions.done,
		);
		if (result.success) {
			console.log(
				`${port.name}: Parent ${task.parentIssueId} → ${transitions.done}`,
			);
		} else if (result.unfinishedChildren?.length) {
			logParentUnchanged(
				port.name,
				task.parentIssueId,
				result.unfinishedChildren,
			);
		}
	}

	return { success: true, status: transitions.done };
}

/**
 * Handle strict review completion mode
 * Mark task to dev team's testing status
 */
async function handleStrictReview(
	context: CompletionContext,
	port: CompletionPort,
): Promise<CompletionResult> {
	const { task, config, localConfig } = context;
	const transitions = getStatusTransitions(config);

	// Get the testing status to use (from dev team)
	const devTestingStatus =
		localConfig.dev_testing_status || transitions.testing;

	if (devTestingStatus) {
		const successWrite = await port.moveTo(task, devTestingStatus);
		if (successWrite.success) {
			console.log(`${port.name}: ${task.id} → ${devTestingStatus}`);
		} else {
			return {
				success: false,
				status: task.status,
				message: `Failed to move ${task.id} to ${devTestingStatus}`,
				errorCode: writeErrorCode(successWrite),
			};
		}

		// Also mark parent to testing if exists
		if (task.parentIssueId && localConfig.qa_pm_teams?.length) {
			const result = await port.updateParentToTesting(
				task.parentIssueId,
				task.id,
				localConfig.qa_pm_teams,
				devTestingStatus,
			);
			if (result.success) {
				console.log(
					`${port.name}: Parent ${task.parentIssueId} → ${result.testingStatus}`,
				);
			} else if (result.unfinishedChildren?.length) {
				logParentUnchanged(
					port.name,
					task.parentIssueId,
					result.unfinishedChildren,
				);
			}
		}

		return { success: true, status: devTestingStatus };
	}

	// Fallback to done if no testing status configured
	console.warn("No dev testing status configured, falling back to done");
	const successWrite = await port.moveTo(task, transitions.done);
	if (successWrite.success) {
		console.log(`${port.name}: ${task.id} → ${transitions.done}`);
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
export async function runUpstreamCompletion(
	context: CompletionContext,
	isStrict: boolean,
	port: CompletionPort,
): Promise<CompletionResult> {
	const { task, config, localConfig } = context;
	const transitions = getStatusTransitions(config);

	// Get the testing status to use (from dev team)
	const devTestingStatus =
		localConfig.dev_testing_status || transitions.testing;

	if (!task.parentIssueId) port.noParent?.(task.id);
	const canUpdateParent = Boolean(
		task.parentIssueId && localConfig.qa_pm_teams?.length,
	);

	// upstream_strict with nothing to hand off to ends in testing anyway, so go
	// there directly instead of writing Done and overwriting it a moment later
	if (isStrict && !canUpdateParent && devTestingStatus) {
		const reason = task.parentIssueId
			? "qa_pm_teams is not configured"
			: "no parent issue";
		const successWrite = await port.moveTo(task, devTestingStatus);
		if (successWrite.success) {
			console.log(
				`${port.name}: ${task.id} → ${devTestingStatus} (${reason}; ${STRICT_FALLBACK_HINT})`,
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
	const doneSuccessWrite = await port.moveTo(task, transitions.done);
	if (doneSuccessWrite.success) {
		console.log(`${port.name}: ${task.id} → ${transitions.done}`);
	}

	// Try to update parent to testing
	let parentUpdateSuccess = false;
	let parentTestingStatus: string | undefined;
	// Parent is valid but waits for its other sub-issues; it moves when the last one completes
	let parentAwaitingSiblings = false;

	if (task.parentIssueId && canUpdateParent) {
		const result = await port.updateParentToTesting(
			task.parentIssueId,
			task.id,
			localConfig.qa_pm_teams ?? [],
			devTestingStatus,
		);
		parentUpdateSuccess = result.success;
		parentTestingStatus = result.testingStatus;

		if (parentUpdateSuccess) {
			console.log(
				`${port.name}: Parent ${task.parentIssueId} → ${parentTestingStatus}`,
			);
		} else if (result.unfinishedChildren?.length) {
			parentAwaitingSiblings = true;
			logParentUnchanged(
				port.name,
				task.parentIssueId,
				result.unfinishedChildren,
			);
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
		const fallbackSuccessWrite = await port.moveTo(task, devTestingStatus);
		if (fallbackSuccessWrite.success) {
			console.log(
				`${port.name}: ${task.id} → ${devTestingStatus} (fallback: parent ${task.parentIssueId} could not be moved to testing - its team is not in qa_pm_teams or the update failed; ${STRICT_FALLBACK_HINT})`,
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

	return { success: true, status: transitions.done };
}

/**
 * Run the shared completion modes through the source's port.
 */
export async function handleModeCompletion(
	context: CompletionContext,
	port: CompletionPort,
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
			result = await handleSimpleCompletion(context, port);
			break;

		case "strict_review":
			result = await handleStrictReview(context, port);
			break;

		case "upstream_strict":
			result = await runUpstreamCompletion(context, true, port);
			break;

		case "upstream_not_strict":
			result = await runUpstreamCompletion(context, false, port);
			break;

		default:
			result = await handleSimpleCompletion(context, port);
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
			return commentMissing(task, result.status ?? task.status, comment.reason);
		}
		console.log(
			comment.posted
				? `${port.name}: 已新增完成留言`
				: `${port.name}: 完成留言已存在`,
		);
	}

	return result;
}
