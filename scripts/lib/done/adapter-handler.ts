/**
 * Completion through the task source adapter, for sources without Linear's
 * completion modes (Trello, the local board): move to the done status and
 * comment the commit.
 */

import { getSourceName } from "../../utils.js";
import { createAdapter } from "../adapters/index.js";
import { buildCompletionComment } from "../git.js";
import { classify, describeError, writeErrorCode } from "../machine/index.js";
import { getStatusTransitions } from "../status-helpers.js";
import { commentMissing, postCompletionComment } from "./comment.js";
import type { CompletionContext, CompletionResult } from "./types.js";

export async function handleAdapterCompletion(
	context: CompletionContext,
): Promise<CompletionResult> {
	const { task, config, localConfig, commit, promptMessage } = context;
	const sourceId = task.sourceId ?? task.linearId;

	if (!sourceId) {
		return {
			success: false,
			message: "No source ID found",
			errorCode: "not_found",
		};
	}

	const transitions = getStatusTransitions(config);
	const sourceName = getSourceName(config);

	try {
		const adapter = createAdapter(config);
		const teamId = config.teams[localConfig.team]?.id;

		if (!teamId) {
			return {
				success: false,
				message: "Team not found",
				errorCode: "not_found",
			};
		}

		const statuses = await adapter.getStatuses(teamId);
		const doneStatus = statuses.find((s) => s.name === transitions.done);

		if (!doneStatus) {
			return {
				success: false,
				message: "Done status not found",
				errorCode: "not_found",
			};
		}

		// Text the source would not post is refused before the status moves
		const refusal =
			promptMessage &&
			adapter.refuseText?.(buildCompletionComment(commit, promptMessage));
		if (refusal) {
			return { success: false, message: refusal, errorCode: "refused" };
		}

		// Update status
		const result = await adapter.updateIssueStatus(sourceId, doneStatus.id);
		if (result.success) {
			console.log(`${sourceName}: ${task.id} → ${transitions.done}`);
		} else {
			return {
				success: false,
				message:
					result.error || `Failed to move ${task.id} to ${transitions.done}`,
				errorCode: writeErrorCode(result),
			};
		}

		// A message stands on its own; a commit is optional.
		let commented = false;
		if (promptMessage) {
			const comment = await postCompletionComment(
				adapter,
				task,
				commit,
				promptMessage,
			);
			if (!comment.ok) {
				return commentMissing(task, transitions.done, comment.reason);
			}
			commented = comment.posted;
			console.log(
				comment.posted
					? `${sourceName}: 已新增完成留言`
					: `${sourceName}: 完成留言已存在`,
			);
		}

		return { success: true, status: transitions.done, commented };
	} catch (error) {
		console.error(`Failed to update ${sourceName}: ${describeError(error)}`);
		const { code, message } = classify(error);
		return { success: false, message, errorCode: code };
	}
}
