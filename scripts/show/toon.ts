/**
 * `ttt show <id> --remote --toon`: one ticket read at its source as one
 * TOON document, for callers that parse it (pi-team-work). Messages go to
 * stderr; stdout holds the document only.
 */

import type {
	SourceComment,
	SourceIssue,
	SourceStatus,
} from "../lib/adapters/types.js";
import { trustedHandoffs } from "../lib/handoff/block.js";
import { latestRisk } from "../lib/handoff/declaration.js";
import { encodeRiskDocument as encode } from "../lib/handoff/risk-toon.js";
import { closedAs } from "../lib/ticket-state.js";

/** open or closed, from the status's type; unknown without one. */
export function stateOf(
	status: string,
	statuses: SourceStatus[],
): "open" | "closed" | "unknown" {
	const type = statuses.find((s) => s.name === status)?.type;
	if (!type) return "unknown";
	return closedAs(type) ? "closed" : "open";
}

/**
 * The document: `ticket` (fields), `comments` oldest first, then `handoffs`:
 * the comments' `toon ttt-handoff` blocks their author signed
 * (trustedHandoffs), newest first.
 */
export function ticketToon(
	issue: SourceIssue,
	statuses: SourceStatus[],
	localStatus?: string,
	authorOf?: (c: SourceComment) => string | undefined,
): string {
	return encode(ticketDocument(issue, statuses, localStatus, authorOf));
}

/** The document `ticketToon` encodes. */
export function ticketDocument(
	issue: SourceIssue,
	statuses: SourceStatus[],
	localStatus?: string,
	authorOf?: (c: SourceComment) => string | undefined,
	teamConfigured?: boolean,
) {
	const ticket = {
		id: issue.id,
		title: issue.title,
		status: issue.status,
		state: stateOf(issue.status, statuses),
		priority: issue.priority,
		labels: issue.labels,
		assignees: issue.assignees,
		url: issue.url ?? "",
		...(issue.ref ? { ref: { ...issue.ref } } : {}),
		...(issue.parentIssueId ? { parent: issue.parentIssueId } : {}),
		...(localStatus ? { localStatus } : {}),
		...(teamConfigured !== undefined ? { teamConfigured } : {}),
		description: issue.description ?? "",
	};
	const comments = (issue.comments ?? []).map((c) => ({
		id: c.id,
		user: c.user ?? "",
		createdAt: c.createdAt,
		body: c.body,
	}));
	const handoffs = trustedHandoffs(issue.comments, authorOf);
	const risk = latestRisk(issue.id, issue.comments, authorOf, issue.sourceId);
	return { ticket, comments, handoffs, ...(risk ? { risk } : {}) };
}
