import { createLinearClient } from "../linear-auth.js";
import { listLinearIssues } from "./linear-list.js";
import type { IssueTextSearch, SourceIssue } from "./types.js";

export async function searchLinearText(
	options: IssueTextSearch,
): Promise<SourceIssue[]> {
	if (options.teamIds.length === 0) return [];
	return listLinearIssues(createLinearClient(), options);
}
