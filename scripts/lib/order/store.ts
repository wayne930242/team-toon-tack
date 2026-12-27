/**
 * Work order files: `<.ttt>/orders/<project>/<code>.toon`.
 *
 * Every change is lock, read, mutate, write-to-temp, rename, so a crash leaves
 * either the old file or the new one, and two writers cannot interleave.
 * Callers do their remote work outside `updateOrder` and persist each result
 * with a short update.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { decode } from "@toon-format/toon";
import { getPaths, type LocalConfig } from "../../utils.js";
import { withFileLock, withProcessLock } from "../file-lock.js";
import { encodeRiskDocument as encode } from "../handoff/risk-toon.js";
import { refuseDuringMigration } from "../migration-marker.js";
import {
	addTickets,
	adoptCarried,
	assertAcceptsTickets,
	assertSegment,
	hasLeft,
	isSegment,
	localDate,
	newOrder,
	nextCode,
	parseOrderId,
	type Stamp,
	validateOrder,
	withdrawTickets,
} from "./model.js";
import { OrderError, type OrderTicket, type WorkOrder } from "./types.js";

function ordersDir(): string {
	return path.join(getPaths().baseDir, "orders");
}

function orderPath(id: string): string {
	const { project, code } = parseOrderId(id);
	return path.join(ordersDir(), project, `${code}.toon`);
}

/** Project used when none is named: the directory that holds `.ttt`. */
export function defaultProject(): string {
	const name = path.basename(path.dirname(getPaths().baseDir));
	try {
		assertSegment(name, "project");
	} catch {
		throw new OrderError(
			`Cannot derive a project name from "${name}"; pass --project <name>.`,
			"usage",
		);
	}
	return name;
}

/** The writer's name in `owner` and the log: TTT_ACTOR, else user@host. */
export function resolveActor(localConfig: LocalConfig): string {
	if (process.env.TTT_ACTOR) return process.env.TTT_ACTOR;
	const user = Array.isArray(localConfig.current_user)
		? localConfig.current_user[0]
		: localConfig.current_user;
	return `${user || os.userInfo().username}@${os.hostname()}`;
}

export function stampFor(localConfig: LocalConfig): Stamp {
	return { by: resolveActor(localConfig), at: new Date().toISOString() };
}

async function withProjectLock<T>(
	project: string,
	fn: () => Promise<T>,
): Promise<T> {
	const dir = path.join(ordersDir(), project);
	await fs.mkdir(dir, { recursive: true });
	const lockPath = path.join(dir, ".lock");
	return withFileLock(
		lockPath,
		(holder) =>
			new OrderError(
				`Orders of project ${project} are locked by ${holder} (${lockPath}). Retry in a moment.`,
				"conflict",
			),
		fn,
	);
}

/** How long a second `ttt order close` waits for the first one to finish. */
const CLOSE_WAIT_MS = 5 * 60_000;

/**
 * Run `fn` as the one `ttt order close` of order `id` on this machine: a
 * second run waits for the first, then finds its work done, so each ticket
 * gets one comment. The lock is held for the whole run, network included.
 */
export async function withCloseLock<T>(
	id: string,
	fn: () => Promise<T>,
): Promise<T> {
	const file = orderPath(id);
	await fs.mkdir(path.dirname(file), { recursive: true });
	const lockPath = file.replace(/\.toon$/, ".close.lock");
	return withProcessLock(
		lockPath,
		(holder) =>
			new OrderError(
				`Another 'ttt order close ${id}' is running (${lockPath}: ${holder}). Wait for it to finish; if none runs on this machine, remove the file.`,
				"conflict",
			),
		fn,
		{ waitMs: CLOSE_WAIT_MS },
	);
}

async function readOrderFile(id: string): Promise<WorkOrder | undefined> {
	let content: string;
	try {
		content = await fs.readFile(orderPath(id), "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
	let order: WorkOrder;
	try {
		order = validateOrder(decode(content, { strict: true }));
	} catch (error) {
		throw new OrderError(
			`${orderPath(id)}: ${error instanceof Error ? error.message : error}`,
		);
	}
	if (order.id !== id) {
		throw new OrderError(
			`${orderPath(id)} holds order ${order.id}, not ${id}; the file was moved or edited by hand.`,
		);
	}
	return order;
}

/**
 * Write atomically; call only while holding the project lock. `keepRev`
 * stores the copy without counting a revision.
 */
async function writeOrderFile(
	order: WorkOrder,
	options: { keepRev?: boolean } = {},
): Promise<WorkOrder> {
	// A migration's unfinished switch: the ids may not agree (A-F018)
	await refuseDuringMigration();
	// validateOrder also puts the fields in one fixed order and drops unset ones
	const next = validateOrder({
		...order,
		rev: options.keepRev ? order.rev : order.rev + 1,
	});
	const file = orderPath(next.id);
	const temp = `${file}.${process.pid}.tmp`;
	await fs.writeFile(temp, encode(next), "utf8");
	await fs.rename(temp, file);
	return next;
}

export async function loadOrder(id: string): Promise<WorkOrder> {
	const order = await readOrderFile(id);
	if (!order) {
		throw new OrderError(
			`Order ${id} not found in ${ordersDir()}. 'ttt order list --all' shows the orders on this machine; 'ttt order import <file>' brings one in.`,
			"not_found",
		);
	}
	return order;
}

/** A folder that does not exist holds no orders; one that cannot be read may. */
function noneIfAbsent(error: NodeJS.ErrnoException): [] {
	if (error.code === "ENOENT") return [];
	throw error;
}

// A name ttt could never have written, such as Finder's "a copy.toon" or
// "._a.toon", is no order; every other file must read
async function listProjects(): Promise<string[]> {
	const entries = await fs
		.readdir(ordersDir(), { withFileTypes: true })
		.catch(noneIfAbsent);
	return entries
		.filter((e) => e.isDirectory())
		.map((e) => e.name)
		.filter(isSegment)
		.sort();
}

async function listCodes(project: string): Promise<string[]> {
	const files = await fs
		.readdir(path.join(ordersDir(), project))
		.catch(noneIfAbsent);
	return files
		.filter((f) => f.endsWith(".toon"))
		.map((f) => f.slice(0, -".toon".length))
		.filter(isSegment)
		.sort();
}

/** Every order of one project, or of all projects, oldest code first. */
export async function listOrders(project?: string): Promise<WorkOrder[]> {
	if (project) assertSegment(project, "project");
	const projects = project ? [project] : await listProjects();
	const orders: WorkOrder[] = [];
	for (const name of projects) {
		for (const code of await listCodes(name)) {
			orders.push(await loadOrder(`${name}/${code}`));
		}
	}
	return orders;
}

/** The project's order that still takes tickets on this machine, if any. */
function findOpenOrder(orders: WorkOrder[]): WorkOrder | undefined {
	return orders.filter((o) => o.stage === "open" && !o.handed_off).at(-1);
}

/**
 * Lock, read, mutate, write. `mutate` throws an OrderError to refuse, or
 * returns false when it changed nothing; neither writes.
 */
export async function updateOrder(
	id: string,
	mutate: (order: WorkOrder) => unknown,
): Promise<WorkOrder> {
	const { project } = parseOrderId(id);
	return withProjectLock(project, async () => {
		const order = await loadOrder(id);
		if (mutate(order) === false) return order;
		return writeOrderFile(order);
	});
}

/**
 * Record on this copy what the order's writer reported from elsewhere, such
 * as a return notice. A handed-off copy takes it too and keeps its revision:
 * revisions count the writer's changes, and the writer's next export must
 * still import here. `mutate` returns false when it changed nothing.
 */
export async function annotateOrder(
	id: string,
	mutate: (order: WorkOrder) => boolean,
): Promise<WorkOrder> {
	const { project } = parseOrderId(id);
	return withProjectLock(project, async () => {
		const order = await loadOrder(id);
		if (!mutate(order)) return order;
		return writeOrderFile(order, { keepRev: Boolean(order.handed_off) });
	});
}

export interface OpenOrderOptions {
	project: string;
	/** Omit for the next `<date>-<letter>` code */
	code?: string;
	reviewer?: string;
}

/** Create an order. A project holds one open order at a time. */
export async function openOrder(
	options: OpenOrderOptions,
	stamp: Stamp,
): Promise<WorkOrder> {
	assertSegment(options.project, "project");
	return withProjectLock(options.project, async () => {
		const existing = await listOrders(options.project);
		const open = findOpenOrder(existing);
		if (open) {
			throw new OrderError(
				`Project ${options.project} already has an open order, ${open.id}. Seal it before opening the next one ('ttt order seal ${open.id} --gated-head <sha>').`,
			);
		}
		const code =
			options.code ??
			nextCode(
				existing.map((o) => parseOrderId(o.id).code),
				localDate(new Date(stamp.at)),
			);
		const id = `${options.project}/${code}`;
		if (existing.some((o) => o.id === id)) {
			throw new OrderError(`Order ${id} already exists.`, "conflict");
		}
		return writeOrderFile(newOrder(id, stamp, options.reviewer));
	});
}

/** Where `ttt claim --order <target>` would put its tickets. */
export interface ClaimTarget {
	/** `auto`, or an order id */
	order: string;
	/** Project for `auto`; an order id carries its own */
	project?: string;
}

function claimProject(target: ClaimTarget): string {
	if (target.order !== "auto") return parseOrderId(target.order).project;
	return target.project ?? defaultProject();
}

/**
 * A ticket rides one train at a time, per project. `exempt` names orders
 * whose hold does not count: the ones a carry takes the tickets out of.
 */
function assertTicketsFree(
	orders: WorkOrder[],
	targetId: string | undefined,
	ticketIds: string[],
	exempt: ReadonlySet<string> = new Set(),
): void {
	for (const other of orders) {
		if (other.id === targetId || other.stage === "closed") continue;
		if (exempt.has(other.id)) continue;
		const busy = other.tickets.filter(
			(t) => ticketIds.includes(t.id) && !hasLeft(t),
		);
		if (busy.length > 0) {
			throw new OrderError(
				`${busy.map((t) => t.id).join(", ")} already in order ${other.id}. Drop it there first ('ttt order drop ${other.id} <ticket> --reason ...').`,
				"conflict",
			);
		}
	}
}

/**
 * Before `review` adopts tickets into `orderId`: none of them may ride
 * another order of the same project. Orders of other projects do not count.
 */
export async function assertFreeForOrder(
	orderId: string,
	ticketIds: string[],
): Promise<void> {
	const { project } = parseOrderId(orderId);
	assertTicketsFree(await listOrders(project), orderId, ticketIds);
}

/**
 * Check, before any ticket is claimed, that the target can take these
 * tickets. Returns the order id, or null when `auto` will open a new order.
 */
export async function checkClaimTarget(
	target: ClaimTarget,
	ticketIds: string[],
): Promise<string | null> {
	const project = claimProject(target);
	if (target.order !== "auto" && target.project && target.project !== project) {
		throw new OrderError(
			`--project ${target.project} does not match order ${target.order}.`,
			"usage",
		);
	}
	const existing = await listOrders(project);
	let id: string | null;
	if (target.order === "auto") {
		id = findOpenOrder(existing)?.id ?? null;
	} else {
		assertAcceptsTickets(await loadOrder(target.order));
		id = target.order;
	}
	assertTicketsFree(existing, id ?? undefined, ticketIds);
	return id;
}

/** Add claimed tickets to the target order, opening one for `auto` if needed. */
export async function addClaimedTickets(
	target: ClaimTarget,
	ticketIds: string[],
	stamp: Stamp,
): Promise<{
	order: WorkOrder;
	added: string[];
	created: boolean;
	/** The record each added ticket had before, for withdrawClaimedTickets */
	priors: Map<string, OrderTicket | undefined>;
}> {
	const project = claimProject(target);
	return withProjectLock(project, async () => {
		const existing = await listOrders(project);
		let order: WorkOrder | undefined;
		if (target.order === "auto") {
			order = findOpenOrder(existing);
		} else {
			order = await loadOrder(target.order);
		}
		const created = !order;
		if (!order) {
			const code = nextCode(
				existing.map((o) => parseOrderId(o.id).code),
				localDate(new Date(stamp.at)),
			);
			order = newOrder(`${project}/${code}`, stamp);
		}

		assertTicketsFree(existing, order.id, ticketIds);
		const before = new Map(
			ticketIds.map((id) => {
				const ticket = order.tickets.find((t) => t.id === id);
				return [id, ticket ? structuredClone(ticket) : undefined];
			}),
		);
		const added = addTickets(order, ticketIds, stamp);
		const priors = new Map(added.map((id) => [id, before.get(id)]));
		if (!created && added.length === 0) {
			return { order, added, created, priors };
		}
		return { order: await writeOrderFile(order), added, created, priors };
	});
}

/** Take refused tickets back out of the order a claim put them in. */
export async function withdrawClaimedTickets(
	orderId: string,
	priors: Map<string, OrderTicket | undefined>,
	stamp: Stamp,
): Promise<string[]> {
	let withdrawn: string[] = [];
	await updateOrder(orderId, (o) => {
		withdrawn = withdrawTickets(o, priors, stamp);
		return withdrawn.length > 0;
	});
	return withdrawn;
}

/** The order `target` names now; null when `auto` would open a new one. */
export async function resolveTargetId(
	target: ClaimTarget,
): Promise<string | null> {
	const project = claimProject(target);
	if (target.order !== "auto" && target.project && target.project !== project) {
		throw new OrderError(
			`--project ${target.project} does not match order ${target.order}.`,
			"usage",
		);
	}
	if (target.order !== "auto") return target.order;
	return findOpenOrder(await listOrders(project))?.id ?? null;
}

/** The order `id` on this machine, or undefined when it is not here. */
export async function findOrder(id: string): Promise<WorkOrder | undefined> {
	return readOrderFile(id);
}

/**
 * The newest order of `project`, other than `exceptId`, that holds
 * `ticketId` in any state: where its history is.
 */
export async function findTicketSource(
	project: string,
	ticketId: string,
	exceptId: string | null,
): Promise<WorkOrder | undefined> {
	return (await listOrders(project))
		.filter((o) => o.id !== exceptId)
		.reverse()
		.find((o) => o.tickets.some((t) => t.id === ticketId));
}

/** A ticket's record in the order it is carried from. */
export interface CarriedTicket {
	sourceId: string;
	ticket: OrderTicket;
}

/**
 * Take tickets with their history into the target order, opening one for
 * `auto` if needed. Another open order of the project that holds one of them
 * refuses the carry; the source orders do not count.
 */
export async function carryTickets(
	target: ClaimTarget,
	carried: CarriedTicket[],
	stamp: Stamp,
): Promise<{ order: WorkOrder; carried: string[]; created: boolean }> {
	const project = claimProject(target);
	return withProjectLock(project, async () => {
		const existing = await listOrders(project);
		let order: WorkOrder | undefined;
		if (target.order === "auto") {
			order = findOpenOrder(existing);
		} else {
			order = await loadOrder(target.order);
		}
		const sourceIds = [...new Set(carried.map((c) => c.sourceId))];
		const created = !order;
		if (!order) {
			// A source that is not on this machine still owns its code
			const taken = [...existing.map((o) => o.id), ...sourceIds]
				.map(parseOrderId)
				.filter((id) => id.project === project)
				.map((id) => id.code);
			const code = nextCode(taken, localDate(new Date(stamp.at)));
			order = newOrder(`${project}/${code}`, stamp);
		}

		if (sourceIds.includes(order.id)) {
			const ids = carried
				.filter((c) => c.sourceId === order.id)
				.map((c) => c.ticket.id);
			throw new OrderError(
				`${ids.join(", ")} would be carried from ${order.id} into itself${target.order === "auto" ? " (it is the project's open order)" : ""}. ` +
					`To move a ticket to the next order, seal ${order.id} first, then carry with --to auto --from ${order.id}; or name its real source with --from <id>.`,
			);
		}
		assertTicketsFree(
			existing,
			order.id,
			carried.map((c) => c.ticket.id),
			new Set(sourceIds),
		);

		const changed: string[] = [];
		for (const sourceId of sourceIds) {
			changed.push(
				...adoptCarried(
					order,
					sourceId,
					carried.filter((c) => c.sourceId === sourceId).map((c) => c.ticket),
					stamp,
				),
			);
		}
		if (!created && changed.length === 0) {
			return { order, carried: changed, created };
		}
		return { order: await writeOrderFile(order), carried: changed, created };
	});
}

/**
 * Rename tickets in every order on this machine through `ids` (old id → new
 * id), when the source they live at changes. Each changed order logs
 * `<note>: <old> → <new>, ...`, and an order whose log already holds `note`
 * is skipped: a rerun must not rename an id twice when old and new ids
 * overlap (MP-3 → MP-5, MP-5 → MP-7). A handed-off copy keeps its revision,
 * as an annotation does. Returns the ids of the orders changed.
 */
export async function renameTickets(
	ids: ReadonlyMap<string, string>,
	note: string,
	stamp: Stamp,
): Promise<string[]> {
	const changed: string[] = [];
	for (const project of await listProjects()) {
		await withProjectLock(project, async () => {
			for (const order of await listOrders(project)) {
				if (!awaitsRename(order, ids, note)) continue;
				const renamed: string[] = [];
				for (const ticket of order.tickets) {
					const next = ids.get(ticket.id);
					if (!next || next === ticket.id) continue;
					renamed.push(`${ticket.id} → ${next}`);
					ticket.id = next;
				}
				order.log.push({
					at: stamp.at,
					by: stamp.by,
					event: `${note}: ${renamed.join(", ")}`,
				});
				await writeOrderFile(order, { keepRev: Boolean(order.handed_off) });
				changed.push(order.id);
			}
		});
	}
	return changed;
}

/**
 * The orders `renameTickets(ids, note)` has yet to rename: one names a
 * ticket `ids` moves and has no note of that rename. Reads only.
 */
export async function ordersAwaitingRename(
	ids: ReadonlyMap<string, string>,
	note: string,
): Promise<string[]> {
	const waiting: string[] = [];
	for (const project of await listProjects()) {
		for (const order of await listOrders(project)) {
			if (awaitsRename(order, ids, note)) waiting.push(order.id);
		}
	}
	return waiting;
}

function awaitsRename(
	order: WorkOrder,
	ids: ReadonlyMap<string, string>,
	note: string,
): boolean {
	if (order.log.some((e) => e.event.startsWith(`${note}:`))) return false;
	return order.tickets.some((t) => {
		const next = ids.get(t.id);
		return next !== undefined && next !== t.id;
	});
}

/** Store an imported copy; `adopt` decides against the local copy, if any. */
export async function saveImported(
	id: string,
	adopt: (local: WorkOrder | undefined) => WorkOrder,
): Promise<WorkOrder> {
	const { project } = parseOrderId(id);
	return withProjectLock(project, async () => {
		const local = await readOrderFile(id);
		const order = adopt(local);
		// Keep revisions moving forward on this machine
		return writeOrderFile({
			...order,
			rev: Math.max(order.rev, local?.rev ?? 0),
		});
	});
}
