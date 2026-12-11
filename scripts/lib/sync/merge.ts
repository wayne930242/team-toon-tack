/**
 * What a sync does with the tickets it read: merge them into cycle.toon as
 * it is when the sync writes, and save. The source adapters only read; every
 * decision about a cached ticket's local fields is made here, from the cache
 * as the sync read it (base), the cache at the write (local), and the read.
 */
import {
	type CycleData,
	getPrioritySortIndex,
	type LocalConfig,
	type StatusTransitions,
	type Task,
} from "../../utils.js";
import { readUrlPolicy } from "../adapters/plane/policy.js";
import {
	isPlaneTask,
	projectPlaneTask,
	type UrlPolicy,
} from "../adapters/plane/urls.js";
import { fieldsOf, WRITERS, writeTickets } from "../cycle-cache.js";
import {
	applyLocalStatus,
	carryLocalStatus,
	type LocalStatus,
} from "../local-status.js";
import { mapRemoteToLocalStatus } from "../status-helpers.js";
import {
	awaitsPush,
	hasLocalIntent,
	reviewPushed,
	updateTarget,
} from "./push.js";

/** What `ttt sync` was asked to do. */
export interface SyncOptions {
	shouldUpdate: boolean;
	syncAll: boolean;
	singleIssueId?: string;
	outputPath: string;
}

/** Local work: a ticket this machine holds in progress or in review. */
export function isLocalWork(task: Task): boolean {
	return task.localStatus === "in-progress" || task.localStatus === "in-review";
}

/** Sort tasks in place by the configured priority order. */
export function sortByPriority(
	tasks: Task[],
	priorityOrder?: string[],
): Task[] {
	return tasks.sort((a, b) => {
		const pa = getPrioritySortIndex(a.priority, priorityOrder);
		const pb = getPrioritySortIndex(b.priority, priorityOrder);
		return pa - pb;
	});
}

/**
 * One ticket as the sync read it from the source. `task` holds the source's
 * fields only; its `localStatus` is the one a ticket new to the cache gets.
 * `closed` is the source's own word that the ticket is finished (a Linear
 * state of type completed or canceled, Trello's done list).
 */
export interface SourceRead {
	task: Task;
	closed: boolean;
	/**
	 * A display filter (exclude_labels) hides the ticket: the merge keeps it
	 * only while it carries local intent and is open at the source
	 */
	hidden?: boolean;
}

/** What the merge needs to know about the workspace. */
export interface MergeContext {
	/** status_source: remote writes the source at once, local waits for --update */
	mode: "remote" | "local";
	transitions: StatusTransitions;
	localConfig: LocalConfig;
}

/** The local status and its intent: one unit, decided together. */
const STATUS_UNIT = ["localStatus", "status", "reviewPushedAt"] as const;
/** Fields the source never has: always the cache's. */
const LOCAL_ONLY = ["estimate", "branch"] as const;

/** A value as cycle.toon stores it: keys sorted, undefined and null dropped. */
function canonical(value: unknown): string {
	return JSON.stringify(value, (_key, v: unknown) => {
		if (v === null) return undefined;
		if (typeof v !== "object" || Array.isArray(v)) return v;
		return Object.fromEntries(
			Object.entries(v as Record<string, unknown>).sort(([a], [b]) =>
				a.localeCompare(b),
			),
		);
	});
}

/** True when two values are the same once stored in cycle.toon. */
export function sameStored(a: unknown, b: unknown): boolean {
	return canonical(a) === canonical(b);
}

/**
 * True when no command changed `local`'s status unit since the sync read
 * it as `base`: false for a ticket the sync did not hold.
 */
function unitKept(local: Task, base: Task | undefined): boolean {
	if (!base) return false;
	const l = local as unknown as Fields;
	const b = base as unknown as Fields;
	return STATUS_UNIT.every((key) => sameStored(l[key], b[key]));
}

type Fields = Record<string, unknown>;

/**
 * The local status a read of the source leaves on a ticket whose local
 * status no command changed while the sync ran. Local intent stays until
 * the source shows it applied or the ticket closed; a local status without
 * intent stays while the source has not moved from the status the cache saw.
 */
export function pullLocalStatus(
	local: Task,
	read: SourceRead,
	ctx: MergeContext,
): LocalStatus {
	const remoteStatus = read.task.status;
	const sourceSays =
		read.closed && isPlaneTask(read.task)
			? "completed"
			: mapRemoteToLocalStatus(remoteStatus, ctx.transitions, ctx.localConfig);
	if (ctx.mode === "remote" || read.closed) return sourceSays;
	if (hasLocalIntent(local, ctx.transitions, ctx.localConfig)) {
		const applied =
			updateTarget(
				{ ...local, status: remoteStatus },
				ctx.transitions,
				ctx.localConfig,
			) === undefined;
		return applied ? sourceSays : local.localStatus;
	}
	return remoteStatus === local.status ? local.localStatus : sourceSays;
}

/**
 * One fetched ticket after the sync, by a three-way merge of the cache as
 * the sync read it (`base`), the cache at the write (`local`), and the read.
 * Each field follows its owner (docs/specs/2026-11-29-sync-merge.md):
 * local-only fields come from `local`; a source field from `local` when
 * another command changed it during the sync, else from the read; the
 * local status unit from `local` when another command changed any of it,
 * else from the pull. `undefined`: another command removed the ticket
 * during the sync, and it stays removed. `reviewPushedAt` is this sync's
 * push of the ticket's review, if it pushed one.
 */
export function mergeTicket(
	base: Task | undefined,
	local: Task | undefined,
	read: SourceRead,
	ctx: MergeContext,
	reviewPushedAt?: string,
	policy?: UrlPolicy,
): Task | undefined {
	if (!local) return base ? undefined : read.task;
	const l = local as unknown as Fields;
	const r = read.task as unknown as Fields;
	const projected =
		base && isPlaneTask(local) ? (policy ?? readUrlPolicy()) : undefined;
	const compareLocal = (projected
		? projectPlaneTask(local, projected)
		: local) as unknown as Fields;
	const compareBase = (
		projected && base ? projectPlaneTask(base, projected) : base
	) as Fields | undefined;
	const changed = (key: string) =>
		!compareBase || !sameStored(compareLocal[key], compareBase[key]);
	const unit: readonly string[] = STATUS_UNIT;
	const localOnly: readonly string[] = LOCAL_ONLY;

	const fields: Fields = {};
	for (const key of new Set([...Object.keys(l), ...Object.keys(r)])) {
		if (unit.includes(key)) continue;
		fields[key] = localOnly.includes(key) || changed(key) ? l[key] : r[key];
	}
	const next = fields as unknown as Task;
	// The pull below is a transition from the local status the cache holds
	carryLocalStatus(next, local);
	if (!unitKept(local, base)) {
		// Newer than this sync's read of the source: the next sync reads it
		next.status = local.status;
		next.reviewPushedAt = local.reviewPushedAt;
		applyLocalStatus(next, "pull", local.localStatus);
	} else {
		next.status = read.task.status;
		next.reviewPushedAt = reviewPushedAt ?? local.reviewPushedAt;
		applyLocalStatus(next, "pull", pullLocalStatus(local, read, ctx));
	}
	if (!reviewPushed(next)) delete next.reviewPushedAt;
	for (const key of Object.keys(fields)) {
		if (fields[key] === undefined || fields[key] === null) delete fields[key];
	}
	return next;
}

/** A hidden read is merged when its cached copy awaits a push and it is open. */
function keepsHidden(
	local: Task | undefined,
	read: SourceRead,
	input: MergeSyncInput,
): boolean {
	const { transitions, localConfig } = input.ctx;
	return (
		local !== undefined &&
		!read.closed &&
		awaitsPush(local, transitions, localConfig, input.pushed?.failed)
	);
}

export interface MergeSyncInput {
	/** cycle.toon as the sync read it before it pushed and fetched */
	base: CycleData | null;
	/** cycle.toon as it is at the write, under its lock */
	local: CycleData | null;
	/** The tickets the sync read */
	reads: SourceRead[];
	/** Tickets whose lookup failed: they stay as cycle.toon holds them */
	keepAsIs?: ReadonlySet<string>;
	/** A single-ticket sync: the id it was given */
	singleIssueId?: string;
	/**
	 * The push this sync ran first: its reviews are recorded on the
	 * tickets; a ticket it failed still waits for a push
	 */
	pushed?: { reviewed: string[]; failed?: string[]; at: string };
	ctx: MergeContext;
	priorityOrder?: string[];
}

/**
 * The tickets cycle.toon holds after a sync. A full sync keeps the tickets
 * it read, and of the others those another command added or changed, in
 * any field, after the sync read cycle.toon (its filter ran before that
 * change, so it says nothing about them). A single-ticket sync replaces
 * that one ticket and keeps the others; the ticket is matched by the id
 * the source returned, not the one typed, so a Trello card synced by its
 * full id replaces the copy cached under its shortLink. The tickets are
 * sorted by priority, stably: a full sync lists the read ones first, a
 * single-ticket sync the ones it kept, so tickets of one priority keep
 * their order (F010).
 */
export function mergeSync(input: MergeSyncInput): Task[] {
	const base = new Map(input.base?.tasks.map((t) => [t.id, t]));
	const local = new Map(input.local?.tasks.map((t) => [t.id, t]));
	const reviewed = new Set(input.pushed?.reviewed);
	const synced: Task[] = [];
	const kept: Task[] = [];
	const read = new Set<string>();
	const policy = input.local?.tasks.some(isPlaneTask)
		? readUrlPolicy()
		: undefined;
	for (const r of input.reads) {
		const id = r.task.id;
		// A display filter never drops a ticket whose local change still
		// waits for a push while it is open at the source (A-F006); any
		// other hidden ticket is one the sync did not fetch
		if (r.hidden && !keepsHidden(local.get(id), r, input)) continue;
		read.add(id);
		// A review this sync pushed is on record, so a later send-back shows
		const merged = mergeTicket(
			base.get(id),
			local.get(id),
			r,
			input.ctx,
			reviewed.has(id) ? input.pushed?.at : undefined,
			policy,
		);
		if (merged) synced.push(merged);
	}
	for (const copy of input.local?.tasks ?? []) {
		if (read.has(copy.id)) continue;
		const started = base.get(copy.id);
		const keep = input.singleIssueId
			? copy.id !== input.singleIssueId
			: // Added or changed after the sync's filter ran, in any field
				input.keepAsIs?.has(copy.id) ||
				!started ||
				!sameStored(
					policy ? projectPlaneTask(copy, policy) : copy,
					policy ? projectPlaneTask(started, policy) : started,
				);
		if (!keep) continue;
		// A review this sync pushed is on record though the sync could not
		// read the ticket again, unless its local status changed meanwhile
		// (F009)
		const at = input.pushed?.at;
		kept.push(
			at && reviewed.has(copy.id) && unitKept(copy, started)
				? { ...copy, reviewPushedAt: at }
				: copy,
		);
	}
	const tasks = input.singleIssueId
		? [...kept, ...synced]
		: [...synced, ...kept];
	return sortByPriority(tasks, input.priorityOrder);
}

/**
 * A sync that fails after its push still records the reviews the push
 * moved, on the tickets whose status unit no command changed since the
 * sync read cycle.toon (F009). Nothing else is written. A record that
 * cannot be written is reported, not thrown: the sync's own error follows.
 */
export async function recordPushedReviews(
	base: CycleData | null,
	pushed: { reviewed: string[]; at: string } | undefined,
): Promise<void> {
	if (!pushed || pushed.reviewed.length === 0) return;
	const started = new Map(base?.tasks.map((t) => [t.id, t]));
	const reviewed = new Set(pushed.reviewed);
	try {
		await writeTickets("sync", (current) => {
			const tickets = (current?.tasks ?? [])
				.filter((t) => reviewed.has(t.id) && unitKept(t, started.get(t.id)))
				.map((t) => ({ id: t.id, fields: { reviewPushedAt: pushed.at } }));
			return tickets.length > 0 ? { tickets } : null;
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.error(
			`Warning: the reviews pushed (${pushed.reviewed.join(", ")}) are not on record: ${message}`,
		);
	}
}

/**
 * Write the synced tickets under one cycle (see mergeSync). The sync owns
 * the source's fields and the local status unit: the local-only fields
 * stay as cycle.toon holds them at the write, whatever the merge returned.
 */
export async function saveSynced(
	cycle: { cycleId: string; cycleName: string },
	input: Omit<MergeSyncInput, "local">,
): Promise<void> {
	await writeTickets("sync", (current) => {
		const merged = mergeSync({ ...input, local: current });
		const held = new Map(current?.tasks.map((t) => [t.id, t]));
		const after = new Set(merged.map((t) => t.id));
		return {
			cycle,
			// A ticket kept as cycle.toon holds it is not written again
			tickets: merged
				.filter((t) => held.get(t.id) !== t)
				.map((t) => ({
					id: t.id,
					fields: fieldsOf(t, WRITERS.sync),
					add: t,
				})),
			remove: [...held.keys()].filter((id) => !after.has(id)),
			sortedIds: merged.map((t) => t.id),
		};
	});
}
