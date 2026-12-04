import { randomUUID } from "node:crypto";
import type { LinearClient } from "@linear/sdk";
import { classify, failedWrite, TttError } from "../machine/index.js";
import type { CreateIssueOptions, SourceIssue, SourceWrite } from "./types.js";

// The SDK's payload.issue is another network request. Ask the mutation for
// the human-readable identifier so a failed read-back cannot hide it.
const CREATE = `mutation createIssue($input: IssueCreateInput!) {
	issueCreate(input: $input) { success issue { id identifier } }
}`;
interface Created {
	id: string;
	identifier: string;
}
interface Receipt {
	issueCreate: { success: boolean; issue: Created | null };
}

export async function createLinearIssue(
	client: LinearClient,
	options: CreateIssueOptions,
	read: (id: string) => Promise<SourceIssue | null>,
): Promise<SourceWrite & { issue?: SourceIssue }> {
	const id = randomUUID();
	const input = {
		id,
		teamId: options.teamId,
		title: options.title,
		description: options.description,
		assigneeId: options.assigneeId,
		priority: options.priority,
		labelIds: options.labelIds,
		stateId: options.statusId,
		parentId: options.parentIssueId,
		cycleId: options.cycleId,
		estimate: options.estimate,
	};
	const titleSearch = `ttt show --remote --query '${options.title.replaceAll("'", "'\\''")}'`;
	let receipt: Receipt["issueCreate"];
	try {
		const { data } = await client.client.rawRequest<
			Receipt,
			{ input: typeof input }
		>(CREATE, { input });
		if (!data?.issueCreate) throw new Error("missing mutation acknowledgement");
		receipt = data.issueCreate;
	} catch (error) {
		const failure = failedWrite(error);
		if (failure.errorCode !== "network" && failure.errorCode !== "internal")
			return failure;
		throw new TttError(
			failure.errorCode,
			`No acknowledgement from Linear (${failure.error}). The issue may have been created. Before retrying, search by title: ${titleSearch}`,
			{ created: null, sourceId: id, title: options.title, cached: false },
		);
	}
	if (!receipt.success)
		return {
			success: false,
			error: "Linear createIssue returned success=false",
		};
	if (!receipt.issue)
		throw new TttError(
			"internal",
			`Linear created issue ${id} but did not return its identifier. It was not cached. Do not recreate it; find it with: ${titleSearch}`,
			{ created: true, sourceId: id, cached: false },
		);
	const { identifier, id: sourceId } = receipt.issue;
	try {
		const issue = await read(sourceId);
		if (!issue) throw new Error("issue was not found on read-back");
		return { success: true, issue };
	} catch (error) {
		const { code, message } = classify(error);
		throw new TttError(
			code,
			`Linear created ${identifier}, but reading its details failed (${message}). The local cache was not updated. Do not recreate it; run: ttt sync ${identifier}`,
			{ created: true, id: identifier, sourceId, cached: false },
		);
	}
}
