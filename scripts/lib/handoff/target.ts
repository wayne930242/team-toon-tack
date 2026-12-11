import type { Config } from "../../utils.js";
import { createAdapter, sourceOf } from "../adapters/index.js";
import type { SourceIssue, TaskSourceAdapter } from "../adapters/types.js";
import { digestOf } from "./block.js";
import { HandoffRefusal } from "./verify.js";

/** Exact destination shown in a preview and covered by its digest. */
export interface CommentTarget {
	source: string;
	origin: string;
	workspace: string;
	projectId: string;
	ticket: string;
	sourceId: string;
	actor: string;
}

interface PostingIssue {
	adapter: TaskSourceAdapter;
	issue: SourceIssue;
}

export async function readPostingIssue(
	config: Config,
	ticket: string,
	scoped = false,
): Promise<PostingIssue> {
	const adapter = createAdapter(config);
	if (scoped) {
		if (!adapter.verifyMutationActor)
			throw new HandoffRefusal("This source cannot verify the comment actor.");
		await adapter.verifyMutationActor();
	}
	const issue = await adapter.searchIssue(ticket);
	if (!issue)
		throw new HandoffRefusal(`${ticket} not found at the source.`, "not_found");
	return { adapter, issue };
}

export async function readCommentTarget(
	config: Config,
	ticket: string,
): Promise<(PostingIssue & { target: CommentTarget }) | undefined> {
	const targetOf = sourceOf(config).commentApprovalTarget;
	if (!targetOf) return undefined;
	const posting = await readPostingIssue(config, ticket, true);
	return { ...posting, target: targetOf(config, posting.issue) };
}

export function commentDigest(
	body: string,
	target: CommentTarget | undefined,
): string {
	return digestOf(target ? JSON.stringify([body, target]) : body);
}
