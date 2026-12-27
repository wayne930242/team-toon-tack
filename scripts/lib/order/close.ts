/**
 * `ttt order close`: after the train merged, complete every in-review ticket
 * and say on each where it landed.
 *
 * A rerun continues where the last one stopped: a ticket the order already
 * marks done is skipped, a ticket already done at the source is not moved
 * again, and the comment is posted only when the ticket does not carry this
 * order's marker yet.
 */

import { type Config, getSourceType, type LocalConfig } from "../../utils.js";
import { crossSourceOf, issueFacts, recordCloses } from "../bound/commands.js";
import { hasMarker } from "../done/comment.js";
import { handleCompletion } from "../done/index.js";
import { commentAuthor } from "../handoff/author.js";
import { latestRisk } from "../handoff/declaration.js";
import { applyLocalStatus } from "../local-status.js";
import { classify, type ErrorCode, writeErrorCode } from "../machine/index.js";
import { sourceIssueToTask } from "../remote-task.js";
import { closedAs, getStatusTransitions } from "../status-helpers.js";
import type { OrderRemote, TicketResult } from "./remote.js";
import { riskForOrder } from "./risk.js";
import type { OrderTicket, WorkOrder } from "./types.js";

/** The line that identifies this order's comment on a ticket. */
export function orderCommentMarker(orderId: string): string {
	return `**Work order:** \`${orderId}\``;
}

export function buildOrderComment(
	order: WorkOrder,
	ticket: OrderTicket,
): string {
	const lines = ["## ✅ 已合併 (Merged)", ""];
	if (ticket.mr) lines.push(`- **MR:** ${ticket.mr}`);
	if (order.train.mr) lines.push(`- **Train MR:** ${order.train.mr}`);
	lines.push(`- **Merge commit:** \`${order.train.merged_commit}\``);
	if (order.train.version) lines.push(`- **Version:** ${order.train.version}`);
	if (ticket.risk) lines.push(`risk: ${ticket.risk}`);
	lines.push(`- ${orderCommentMarker(order.id)}`);
	return lines.join("\n");
}

export interface CloseContext {
	config: Config;
	localConfig: LocalConfig;
	remote: OrderRemote;
	dryRun: boolean;
	/**
	 * status_source: local: the source may never have seen the claim or the
	 * review, so a ticket in Todo or In Progress there is "sent back" only
	 * when the source moved it since cycle.toon last saw it
	 */
	localMode?: boolean;
	/** The source status cycle.toon last saw for a ticket (local mode) */
	seenStatus?: (id: string) => string | undefined;
	/**
	 * True when cycle.toon records that `sync --update` pushed the ticket's
	 * latest review (local mode): the source has seen it, so a ticket back in
	 * Todo or In Progress there was sent back, whatever cycle.toon saw since
	 */
	reviewPushed?: (id: string) => boolean;
}

/** A closed ticket: `status` is where the completion mode left it. */
export type CloseResult = TicketResult & { status?: string; risk?: string };

/**
 * Complete one in-review ticket and comment on it. `order` must already
 * record the merge. Changes nothing with `dryRun`.
 */
export async function closeTicket(
	order: WorkOrder,
	ticket: OrderTicket,
	context: CloseContext,
): Promise<CloseResult> {
	const { config, localConfig, remote, dryRun } = context;
	const id = ticket.id;
	// A rule's refusal unless the failure says otherwise
	const fail = (detail: string, code: ErrorCode = "refused"): CloseResult => ({
		id,
		ok: false,
		detail,
		code,
	});

	try {
		const issue = await remote.adapter.searchIssue(id);
		if (!issue) return fail("not found at the source", "not_found");
		const crossed = await crossSourceOf(config, issue.id, "close");
		if (crossed) return fail(crossed);

		const risk = riskForOrder(
			ticket,
			latestRisk(
				issue.id,
				issue.comments,
				commentAuthor(config),
				issue.sourceId,
			),
		);
		const doneStatus = getStatusTransitions(config).done;
		const type = remote.statuses.find((s) => s.name === issue.status)?.type;
		if (closedAs(type) === "dropped") {
			return fail(
				`is ${issue.status} at the source; leave it out with 'ttt order return ${order.id} ${id} --reason canceled'`,
			);
		}
		const alreadyDone = issue.status === doneStatus || type === "completed";
		const transitions = getStatusTransitions(config);
		// A ticket sent back to work after the seal (Todo, In Progress, Backlog,
		// Triage) is not closed. Any other open status is a review status, so a
		// ticket reviewed with `ttt order review --status <name>` still closes.
		const backStatuses = [transitions.todo, transitions.in_progress].filter(
			(s): s is string => Boolean(s),
		);
		const movedBack =
			type === "unstarted" ||
			type === "backlog" ||
			type === "triage" ||
			backStatuses.includes(issue.status);
		// In local mode a status the source still shows as cycle.toon saw it
		// is this machine's claim or review not pushed yet; one the source
		// moved to since is a send-back, and so is any such status once
		// `sync --update` pushed the latest review (a read-only sync may have
		// copied the send-back into cycle.toon since)
		const seen = context.seenStatus?.(id);
		const sentBack =
			!context.localMode ||
			(seen !== undefined && seen !== issue.status) ||
			context.reviewPushed?.(id) === true;
		if (!alreadyDone && movedBack && sentBack) {
			return fail(
				`is ${issue.status} at the source, no longer in review; send it back with 'ttt order review' if it is not merged yet, or leave it out with 'ttt order return ${order.id} ${id} --reason ...'`,
			);
		}
		const commented = hasMarker(issue.comments, orderCommentMarker(order.id));

		if (dryRun) {
			const steps = [
				alreadyDone ? "" : `complete (now ${issue.status})`,
				commented ? "" : "comment",
			].filter(Boolean);
			return {
				id,
				ok: true,
				detail:
					steps.length > 0
						? `would ${steps.join(" and ")}`
						: `already ${issue.status} and commented; would only mark it done`,
			};
		}

		let status = issue.status;
		if (!alreadyDone) {
			const task = sourceIssueToTask(issue, getSourceType(config));
			applyLocalStatus(task, "claim");
			// No commit or message: the order's own comment follows below
			const result = await handleCompletion({
				task,
				config,
				localConfig,
				commit: null,
				promptMessage: "",
			});
			if (!result.success) {
				return fail(
					result.message ?? "the status update failed",
					result.errorCode,
				);
			}
			status = result.status ?? doneStatus;
			const resultType = remote.statuses.find((s) => s.name === status)?.type;
			if (status !== doneStatus && resultType !== "completed") {
				// The completion mode handed it to testing: the train is merged, but
				// the ticket is not done, so the order must not close over it
				return fail(
					`is ${status}, not ${doneStatus}: completion_mode '${localConfig.completion_mode ?? "default"}' stops at the testing status. Move it to ${doneStatus} or set completion_mode (ttt config), then rerun 'ttt order close ${order.id}'`,
				);
			}
		}

		if (!commented) {
			const posted = await remote.adapter.addComment(
				issue.sourceId,
				buildOrderComment(order, { ...ticket, risk }),
			);
			if (!posted.success) {
				// The status moved: the comment's own failure decides the code
				return fail(
					`is ${status}, but the comment failed (${posted.error ?? "unknown error"}); rerun to post it`,
					writeErrorCode(posted),
				);
			}
		}

		// The ticket's work-store record ends with it
		await recordCloses(config, localConfig, [
			{
				...issueFacts(issue, config, localConfig),
				status,
				type:
					remote.statuses.find((s) => s.name === status)?.type ??
					(status === doneStatus ? "completed" : undefined),
			},
		]);

		return {
			id,
			ok: true,
			status,
			...(risk ? { risk } : {}),
			detail: alreadyDone ? `already ${status}` : `→ ${status}`,
		};
	} catch (error) {
		const { code, message } = classify(error);
		return fail(message, code);
	}
}
