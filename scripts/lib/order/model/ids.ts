/**
 * Order and ticket ids, the writer's stamp, the log, and the guards every
 * rule starts with.
 */
import { OrderError, type OrderTicket, type WorkOrder } from "../types.js";

/** Who is writing, and when. */
export interface Stamp {
	by: string;
	at: string;
}

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SHA = /^[0-9a-f]{7,40}$/i;

/** Whether ttt could have named a project or an order code this. */
export function isSegment(value: string): boolean {
	return SEGMENT.test(value);
}

export function assertSegment(value: string, what: string): void {
	if (!isSegment(value)) {
		throw new OrderError(
			`Invalid ${what} "${value}": use letters, digits, ".", "_" or "-", starting with a letter or digit.`,
			"usage",
		);
	}
}

export function assertSha(value: string, flag: string): void {
	if (!SHA.test(value)) {
		throw new OrderError(
			`${flag} expects a commit SHA (7-40 hex characters), got "${value}".`,
			"usage",
		);
	}
}

export function parseOrderId(id: string): { project: string; code: string } {
	const parts = id.split("/");
	if (parts.length !== 2) {
		throw new OrderError(
			`Invalid order id "${id}": expected <project>/<code>, e.g. app/2026-11-11-a.`,
			"usage",
		);
	}
	const [project, code] = parts;
	assertSegment(project, "project");
	assertSegment(code, "order code");
	return { project, code };
}

/** a, b, ... z, aa, ab, ... */
function letterAt(index: number): string {
	let n = index;
	let letters = "";
	do {
		letters = String.fromCharCode(97 + (n % 26)) + letters;
		n = Math.floor(n / 26) - 1;
	} while (n >= 0);
	return letters;
}

/** The next `<date>-<letter>` code not used by `existingCodes`. */
export function nextCode(existingCodes: string[], date: string): string {
	const taken = new Set(existingCodes);
	for (let index = 0; ; index++) {
		const code = `${date}-${letterAt(index)}`;
		if (!taken.has(code)) return code;
	}
}

export function localDate(now: Date): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function log(order: WorkOrder, stamp: Stamp, event: string): void {
	order.log.push({ at: stamp.at, by: stamp.by, event });
}

export function newOrder(
	id: string,
	stamp: Stamp,
	reviewer?: string,
): WorkOrder {
	parseOrderId(id);
	const order: WorkOrder = {
		id,
		owner: stamp.by,
		...(reviewer ? { reviewer } : {}),
		stage: "open",
		rev: 0,
		train: {},
		tickets: [],
		log: [],
	};
	log(order, stamp, "opened");
	return order;
}

/** Can this copy be changed at all? */
export function assertWritable(order: WorkOrder): void {
	if (order.handed_off) {
		throw new OrderError(
			`Order ${order.id} was handed off by ${order.handed_off.by} at ${order.handed_off.at}; this copy is read-only. ` +
				`When it comes back, import the returned copy ('ttt order import <file>'), or take this copy back with 'ttt order reclaim ${order.id}'.`,
		);
	}
	if (order.stage === "closed") {
		throw new OrderError(
			`Order ${order.id} is closed (merged ${order.train.merged_commit ?? "?"}) and takes no more changes. ` +
				`Open the next one with 'ttt order open' or 'ttt claim <id> --order auto'.`,
		);
	}
}

/** Can this copy take a new ticket? */
export function assertAcceptsTickets(order: WorkOrder): void {
	assertWritable(order);
	if (order.stage !== "open") {
		throw new OrderError(
			`Order ${order.id} is ${order.stage} and takes no more tickets. ` +
				`'ttt claim <id> --order auto' puts the ticket in the project's next order.`,
		);
	}
}

export function findTicket(
	order: WorkOrder,
	ticketId: string,
): OrderTicket | undefined {
	return order.tickets.find((t) => t.id === ticketId);
}

export function requireTicket(order: WorkOrder, ticketId: string): OrderTicket {
	const ticket = findTicket(order, ticketId);
	if (!ticket) {
		throw new OrderError(
			`${ticketId} is not in order ${order.id}. Add it with 'ttt claim ${ticketId} --order ${order.id}'.`,
			"not_found",
		);
	}
	return ticket;
}

/** A dropped or returned ticket has left the batch: another order may take it. */
export function hasLeft(ticket: OrderTicket): boolean {
	return ticket.state === "dropped" || ticket.state === "returned";
}

/** True when both name one commit, however far each is abbreviated. */
function sameCommit(a: string, b: string): boolean {
	const [x, y] = [a.toLowerCase(), b.toLowerCase()];
	return x.startsWith(y) || y.startsWith(x);
}

/**
 * A review is stale when it is not bound to the ticket's current head: the
 * head moved after the verdict was recorded, the verdict was recorded before
 * the ticket had a head (`reviewed` is then undefined; an older order's
 * verdict without `review_head` counts as one), or the ticket has no head at
 * all (`head` is then undefined). Returns undefined when the review stands,
 * or when there is no review.
 */
export function reviewStaleness(
	ticket: OrderTicket,
): { reviewed: string | undefined; head: string | undefined } | undefined {
	if (!ticket.review) return undefined;
	if (!ticket.head || !ticket.review_head) {
		return { reviewed: ticket.review_head, head: ticket.head };
	}
	if (sameCommit(ticket.review_head, ticket.head)) return undefined;
	return { reviewed: ticket.review_head, head: ticket.head };
}

/** "reviewed <sha>, head now <sha>", for messages about a stale review. */
export function describeStaleness(stale: {
	reviewed: string | undefined;
	head: string | undefined;
}): string {
	const reviewed = stale.reviewed
		? `reviewed ${stale.reviewed}`
		: "review not recorded for a head";
	return `${reviewed}, ${stale.head ? `head now ${stale.head}` : "no head"}`;
}

export function compact<T extends object>(value: T): T {
	return Object.fromEntries(
		Object.entries(value).filter(([, v]) => v !== undefined),
	) as T;
}
