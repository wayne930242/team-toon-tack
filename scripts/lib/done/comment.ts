/**
 * The completion comment of `ttt done -m`, posted once: a rerun after a
 * failure finds the comment by its marker and does not post it again.
 * `ttt order close` finds its own comment the same way (hasMarker).
 */
import type { Task } from "../../utils.js";
import type { SourceComment, TaskSourceAdapter } from "../adapters/index.js";
import {
	buildCompletionComment,
	type CommitInfo,
	formatCommitLink,
} from "../git.js";

/** The line that identifies the completion comment for `commit`. */
export function completionCommentMarker(commit: CommitInfo): string {
	return `**Commit:** ${formatCommitLink(commit)}`;
}

export function hasMarker(
	comments: SourceComment[] | undefined,
	marker: string,
): boolean {
	return (
		comments?.some((c) => !c.authorUnproven && c.body.includes(marker)) ?? false
	);
}

export type CommentOutcome =
	| { ok: true; posted: boolean }
	| { ok: false; reason: string };

/**
 * Post the completion comment unless the ticket already carries it.
 * Reports why the comment is missing when it could not be checked or
 * posted.
 */
export async function postCompletionComment(
	adapter: TaskSourceAdapter,
	task: Pick<Task, "id" | "sourceId" | "linearId">,
	commit: CommitInfo | null,
	promptMessage: string,
): Promise<CommentOutcome> {
	const sourceId = task.sourceId ?? task.linearId;
	const body = buildCompletionComment(commit, promptMessage);
	try {
		const issue = await adapter.searchIssue(task.id);
		if (!issue) {
			return { ok: false, reason: "cannot read the ticket's comments" };
		}
		const canon = (text: string) => adapter.canonicalBody?.(text) ?? text;
		const exists = commit
			? hasMarker(issue.comments, canon(completionCommentMarker(commit)))
			: issue.comments?.some(
					(c) =>
						!c.authorUnproven && canon(c.body).trim() === canon(body).trim(),
				);
		if (exists) return { ok: true, posted: false };
		const result = await adapter.addComment(sourceId, body);
		return result.success
			? { ok: true, posted: true }
			: { ok: false, reason: result.error ?? "the source refused it" };
	} catch (error) {
		return {
			ok: false,
			reason: error instanceof Error ? error.message : String(error),
		};
	}
}

/** The failure `ttt done` reports when the status moved but the comment did not land. */
export function commentMissing(
	task: Pick<Task, "id">,
	status: string,
	reason: string,
): { success: false; status: string; message: string; errorCode: "refused" } {
	return {
		success: false,
		status,
		errorCode: "refused",
		message: `${task.id} is ${status}, but the completion comment is missing (${reason}). Rerun 'ttt done ${task.id}' with the same message and options to post it; it is not posted twice.`,
	};
}
