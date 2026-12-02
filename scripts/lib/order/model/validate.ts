/**
 * Validation: order text comes from disk or from someone else's export.
 */

import { checkRisk } from "../../handoff/risk.js";
import {
	ORDER_STAGES,
	OrderError,
	type OrderLogEntry,
	type OrderTicket,
	type OrderTicketNote,
	type ReturnNotice,
	TICKET_STATES,
	type WorkOrder,
} from "../types.js";
import { compact, parseOrderId } from "./ids.js";

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown, field: string): string {
	// A bare number, such as an all-digit SHA or MR id typed by hand, decodes
	// as a number
	if (typeof value === "number") return String(value);
	if (typeof value !== "string" || !value) {
		throw new OrderError(`Invalid work order: "${field}" must be text.`);
	}
	return value;
}

function optionalText(value: unknown, field: string): string | undefined {
	if (value === undefined || value === null || value === "") return undefined;
	return text(value, field);
}

function oneOf<T extends string>(
	value: unknown,
	allowed: readonly T[],
	field: string,
): T {
	if (!allowed.includes(value as T)) {
		throw new OrderError(
			`Invalid work order: "${field}" must be one of ${allowed.join(", ")}.`,
		);
	}
	return value as T;
}

function list(value: unknown, field: string): unknown[] {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value)) {
		throw new OrderError(`Invalid work order: "${field}" must be a list.`);
	}
	return value;
}

function optionalNote(
	value: unknown,
	field: string,
): OrderTicketNote | undefined {
	if (!isRecord(value)) return undefined;
	return {
		at: text(value.at, `${field}.at`),
		by: text(value.by, `${field}.by`),
		reason: text(value.reason, `${field}.reason`),
	};
}

/** Fields added after 3.13 are optional, so older files and blocks load. */
function validateTicket(raw: unknown, where: string): OrderTicket {
	if (!isRecord(raw)) {
		throw new OrderError(`Invalid work order: ${where} is malformed.`);
	}
	const carriedFrom = isRecord(raw.carried_from) ? raw.carried_from : undefined;
	return compact<OrderTicket>({
		id: text(raw.id, `${where}.id`),
		state: oneOf(raw.state, TICKET_STATES, `${where}.state`),
		branch: optionalText(raw.branch, `${where}.branch`),
		mr: optionalText(raw.mr, `${where}.mr`),
		head: optionalText(raw.head, `${where}.head`),
		review: optionalText(raw.review, `${where}.review`),
		risk:
			raw.risk === undefined
				? undefined
				: checkRisk(text(raw.risk, `${where}.risk`)),
		review_head: optionalText(raw.review_head, `${where}.review_head`),
		reason: optionalText(raw.reason, `${where}.reason`),
		returned: optionalNote(raw.returned, `${where}.returned`),
		reworked: optionalNote(raw.reworked, `${where}.reworked`),
		carried_from: carriedFrom
			? {
					order: text(carriedFrom.order, `${where}.carried_from.order`),
					at: text(carriedFrom.at, `${where}.carried_from.at`),
					by: text(carriedFrom.by, `${where}.carried_from.by`),
				}
			: undefined,
		tests: list(raw.tests, `${where}.tests`).map((run, runIndex) => {
			const at = `${where}.tests[${runIndex}]`;
			if (!isRecord(run)) {
				throw new OrderError(`Invalid work order: ${at} is malformed.`);
			}
			return {
				command: text(run.command, `${at}.command`),
				sha: text(run.sha, `${at}.sha`),
				result: text(run.result, `${at}.result`),
				at: text(run.at, `${at}.at`),
			};
		}),
	});
}

function validateTickets(value: unknown): OrderTicket[] {
	const tickets = list(value, "tickets").map((raw, index) =>
		validateTicket(raw, `tickets[${index}]`),
	);
	const duplicate = tickets.find(
		(t, index) => tickets.findIndex((o) => o.id === t.id) !== index,
	);
	if (duplicate) {
		throw new OrderError(
			`Invalid work order: ticket ${duplicate.id} is listed twice.`,
		);
	}
	return tickets;
}

/** Check a decoded return notice, dropping unknown fields. */
export function validateReturnNotice(value: unknown): ReturnNotice {
	if (!isRecord(value)) {
		throw new OrderError("Invalid return notice: not a TOON object.");
	}
	const order = text(value.order, "order");
	parseOrderId(order);
	const tickets = validateTickets(value.tickets);
	const active = tickets.find((t) => t.state !== "returned");
	if (active) {
		throw new OrderError(
			`Invalid return notice: ${active.id} is ${active.state}, not returned.`,
		);
	}
	return {
		order,
		rev: typeof value.rev === "number" ? value.rev : 0,
		by: text(value.by, "by"),
		at: text(value.at, "at"),
		tickets,
	};
}

/** Check decoded text against the order shape, dropping unknown fields. */
export function validateOrder(value: unknown): WorkOrder {
	if (!isRecord(value)) {
		throw new OrderError("Invalid work order: not a TOON object.");
	}
	const id = text(value.id, "id");
	parseOrderId(id);
	const train = isRecord(value.train) ? value.train : {};
	const handedOff = isRecord(value.handed_off) ? value.handed_off : undefined;
	const rev = typeof value.rev === "number" ? value.rev : 0;

	const tickets = validateTickets(value.tickets);

	return compact<WorkOrder>({
		id,
		owner: text(value.owner, "owner"),
		reviewer: optionalText(value.reviewer, "reviewer"),
		stage: oneOf(value.stage, ORDER_STAGES, "stage"),
		rev,
		handed_off: handedOff
			? {
					at: text(handedOff.at, "handed_off.at"),
					by: text(handedOff.by, "handed_off.by"),
				}
			: undefined,
		train: compact({
			branch: optionalText(train.branch, "train.branch"),
			mr: optionalText(train.mr, "train.mr"),
			gated_head: optionalText(train.gated_head, "train.gated_head"),
			merged_commit: optionalText(train.merged_commit, "train.merged_commit"),
			version: optionalText(train.version, "train.version"),
		}),
		tickets,
		log: list(value.log, "log").map((raw, index): OrderLogEntry => {
			if (!isRecord(raw)) {
				throw new OrderError(`Invalid work order: log[${index}] is malformed.`);
			}
			return {
				at: text(raw.at, `log[${index}].at`),
				by: text(raw.by, `log[${index}].by`),
				event: text(raw.event, `log[${index}].event`),
			};
		}),
	});
}
