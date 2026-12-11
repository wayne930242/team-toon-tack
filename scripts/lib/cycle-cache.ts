/**
 * cycle.toon, the cache of the tickets this machine tracks: its reader, and
 * the one way commands write it. A cached ticket holds three groups of
 * fields, each with its own owner (docs/specs/2026-11-29-sync-merge.md (a)),
 * and every command writes through `writeTickets`, which sets only the
 * fields of the groups that command owns, on the copy the file holds under
 * its lock. A command never puts back the copy it read at start, so a field
 * another command wrote meanwhile stays.
 *
 * Imports nothing from utils.ts at run time, so utils.ts can re-export it.
 */
import fs from "node:fs/promises";
// decode uses { strict: false } because encode() produces inline arrays
// that strict mode rejects (RangeError: Expected 0 inline array items).
import { decode, encode } from "@toon-format/toon";
import type { Config, CycleData, Task } from "../utils.js";
import { writeFileAtomic } from "./atomic-file.js";
import { withFileLock } from "./file-lock.js";
import { type ErrorCode, TttError } from "./machine/index.js";
import { refuseDuringMigration } from "./migration-marker.js";
import { getPaths } from "./paths.js";
import { planeCacheTarget, planeCacheView } from "./plane/scope.js";

async function readCacheConfig(
	configPath: string,
): Promise<Config | undefined> {
	try {
		return decode(await fs.readFile(configPath, "utf8"), {
			strict: false,
		}) as unknown as Config;
	} catch {
		// No usable settings: no Plane row has a verified destination.
		return undefined;
	}
}

export async function loadCycleData(): Promise<CycleData | null> {
	const { cyclePath, configPath } = getPaths();
	try {
		await fs.access(cyclePath);
	} catch {
		return null;
	}
	try {
		const fileContent = await fs.readFile(cyclePath, "utf-8");
		const data = decode(fileContent, { strict: false }) as unknown as CycleData;
		// A malformed tasks field stays as read, so writers refuse it instead of
		// treating the cache as missing and overwriting it.
		if (!Array.isArray(data.tasks)) return data;
		const config = await readCacheConfig(configPath);
		return { ...data, tasks: planeCacheView(data.tasks, config) };
	} catch (error) {
		console.error(
			`Warning: Failed to decode ${cyclePath}: ${error instanceof Error ? error.message : error}`,
		);
		return null;
	}
}

export async function saveCycleData(data: CycleData): Promise<void> {
	await writeFileAtomic(getPaths().cyclePath, encode(data));
}

/**
 * Read cycle.toon, change it, write it back, under `cycle.toon.lock`.
 * `change` gets the file as it is then (null when there is none) and
 * returns what to write, or null to write nothing. Returns what was
 * written, else the data `change` saw. The write is atomic. Commands write
 * tickets through `writeTickets`, which calls this.
 */
export async function updateCycleData(
	change: (current: CycleData | null) => CycleData | null | undefined,
	expectedCacheTarget?: string,
): Promise<CycleData | null> {
	const { cyclePath, configPath } = getPaths();
	const assertTarget = async () => {
		if (
			expectedCacheTarget !== undefined &&
			planeCacheTarget(await readCacheConfig(configPath)) !==
				expectedCacheTarget
		)
			throw new TttError(
				"conflict",
				"Cache target changed during this command. No ticket cache was written.",
			);
	};
	return withFileLock(
		`${cyclePath}.lock`,
		(holder) =>
			new Error(
				`${cyclePath} is locked by ${holder}. Wait for that command to finish; if none runs, remove ${cyclePath}.lock.`,
			),
		async () => {
			// A migration's unfinished switch: the ids may not agree (A-F018)
			await refuseDuringMigration();
			await assertTarget();
			const current = await loadCycleData();
			const next = change(current);
			if (!next) return current;
			await assertTarget();
			if (
				next.tasks.some((task) => task.sourceBinding) &&
				planeCacheView(next.tasks, await readCacheConfig(getPaths().configPath))
					.length !== next.tasks.length
			)
				throw new TttError(
					"conflict",
					"Cache target changed during this command. No ticket cache was written.",
				);
			await saveCycleData(next);
			return next;
		},
	);
}

/**
 * The groups a cached ticket's fields fall in: `source`, the source's state
 * as last read; `intent`, this machine's local status and its review
 * record; `local`, what only this machine has.
 */
export type FieldGroup = "source" | "intent" | "local";

/**
 * The group of every field of a cached ticket. A field added to Task
 * without a group fails the build here.
 */
export const FIELD_GROUP = {
	id: "source",
	linearId: "source",
	sourceId: "source",
	sourceType: "source",
	title: "source",
	status: "source",
	assignee: "source",
	assignees: "source",
	ref: "source",
	sourceBinding: "source",
	priority: "source",
	points: "source",
	labels: "source",
	description: "source",
	parentIssueId: "source",
	url: "source",
	attachments: "source",
	comments: "source",
	relations: "source",
	subIssues: "source",
	localStatus: "intent",
	reviewPushedAt: "intent",
	estimate: "local",
	branch: "local",
} as const satisfies Record<keyof Task, FieldGroup>;

/**
 * Each command that writes cached tickets, and the groups it owns: a
 * command writes the source's state it read or wrote, the local status it
 * moved, or the local fields it keeps, and nothing else.
 */
export const WRITERS = {
	/** ttt sync: what it read, the pull, the reviews its push recorded */
	sync: ["source", "intent"],
	/** ttt claim: the status it read or wrote at the source, and the claim */
	claim: ["source", "intent"],
	/** ttt done: the completion, and done's read-back */
	done: ["source", "intent"],
	/** ttt order review, rework, return, close */
	order: ["source", "intent"],
	/** ttt status --set */
	status: ["source", "intent"],
	/** ttt estimate */
	estimate: ["local"],
	/** ttt assign, edit, create: what they wrote at the source */
	edit: ["source"],
	/** ttt migrate: the ids the tickets have in Linear */
	migrate: ["source"],
	/** ttt cancel: removes the ticket */
	cancel: [],
	/**
	 * upsertTaskInCycleData, public since v3.17.0: replaces a whole ticket,
	 * keeping the local fields cycle.toon holds
	 */
	api: ["source", "intent", "local"],
} as const satisfies Record<string, readonly FieldGroup[]>;

export type Writer = keyof typeof WRITERS;

/** The fields of the groups in `G`. */
export type FieldsOf<G extends FieldGroup> = {
	[K in keyof Task]-?: (typeof FIELD_GROUP)[K] extends G ? K : never;
}[keyof Task];

/** The fields `W` may write. */
export type WritableBy<W extends Writer> = Partial<
	Pick<Task, FieldsOf<(typeof WRITERS)[W][number]>>
>;

/** One ticket's write: fields set on the copy cycle.toon holds. */
export interface TicketWrite<W extends Writer = Writer> {
	/**
	 * The id cycle.toon holds the ticket under before this write, whatever
	 * the write's other tickets rename
	 */
	id: string;
	/** Fields to set, of groups the writer owns; undefined removes one */
	fields: WritableBy<W>;
	/**
	 * A ticket cycle.toon lacks is added as this copy (a read from the
	 * source, or the command's own copy of a ticket removed meanwhile), with
	 * `fields` on it; without one, the write skips the ticket
	 */
	add?: Task;
}

/** What one command writes to cycle.toon. */
export interface CacheWrite<W extends Writer = Writer> {
	tickets?: TicketWrite<W>[];
	/**
	 * Ids of tickets to drop, as cycle.toon holds them before this write:
	 * every row under the id goes
	 */
	remove?: string[];
	/**
	 * The cycle cycle.toon holds after the write (a sync, a migration). With
	 * one, a missing cycle.toon is created; without, nothing is written to it
	 */
	cycle?: { cycleId: string; cycleName: string };
	/** The ids in the order cycle.toon lists them after the write; others follow */
	sortedIds?: string[];
}

/** Every field of `groups` on `task`, an absent one as undefined. */
export function fieldsOf<G extends FieldGroup>(
	task: Task,
	groups: readonly G[],
): Partial<Pick<Task, FieldsOf<G>>> {
	const fields: Record<string, unknown> = {};
	const record = task as unknown as Record<string, unknown>;
	for (const [field, group] of Object.entries(FIELD_GROUP)) {
		if ((groups as readonly FieldGroup[]).includes(group)) {
			fields[field] = record[field];
		}
	}
	return fields as Partial<Pick<Task, FieldsOf<G>>>;
}

/**
 * `fields` set on a copy of `task`. A field set to undefined or null is
 * removed, so the write never stores it as null.
 */
function withFields(task: Task, fields: Partial<Task>): Task {
	const next = { ...task, ...fields } as Record<string, unknown>;
	for (const [field, value] of Object.entries(fields)) {
		if (value === undefined || value === null) delete next[field];
	}
	return next as unknown as Task;
}

/**
 * Throws when `writer` names a field of a group it does not own, or
 * renames a ticket: only migrate gives a ticket a new id.
 */
function checkOwned(writer: Writer, write: TicketWrite): void {
	const renamed = write.fields.id;
	if (renamed !== undefined && renamed !== write.id && writer !== "migrate") {
		throw new Error(`${writer} may not rename ${write.id} to ${renamed}.`);
	}
	const owned: readonly FieldGroup[] = WRITERS[writer];
	for (const field of Object.keys(write.fields)) {
		const group: FieldGroup | undefined =
			FIELD_GROUP[field as keyof typeof FIELD_GROUP];
		if (!group || !owned.includes(group)) {
			throw new Error(
				`${writer} may not write ${field} of ${write.id}: ${group ? `the ${group} fields are not its own` : "it is not a field of a ticket"}.`,
			);
		}
	}
}

/**
 * Write cached tickets: `change` gets a copy of cycle.toon as it is under
 * its lock (null when there is none) and returns what `writer` writes, or
 * null to write nothing. Each ticket write sets only its fields, of groups
 * the writer owns, on the copy the file holds; every other field stays as
 * the file has it. Every write names its ticket by the id cycle.toon holds
 * before the write, so a rename (migrate) is never taken for another
 * ticket's write (A-F016); a rename onto an id another ticket keeps throws,
 * and nothing is written. Returns what was written, else the data `change`
 * saw.
 */
export async function writeTickets<W extends Writer>(
	writer: W,
	change: (current: CycleData | null) => CacheWrite<W> | null | undefined,
	expectedCacheTarget?: string,
): Promise<CycleData | null> {
	return updateCycleData((current) => {
		const write = change(current && structuredClone(current));
		if (!write || (!current && !write.cycle)) return null;
		const before = current?.tasks ?? [];
		// Each id's row before any write (the first, as findIndex would)
		const rows = new Map<string, number>();
		before.forEach((t, index) => {
			if (!rows.has(t.id)) rows.set(t.id, index);
		});
		let tasks = [...before];
		const touched = new Set<number>();
		for (const ticket of write.tickets ?? []) {
			checkOwned(writer, ticket);
			let index = rows.get(ticket.id);
			if (index === undefined) {
				if (!ticket.add) continue;
				index = tasks.length;
				rows.set(ticket.id, index);
				tasks.push(ticket.add);
			} else if (tasks[index].sourceBinding !== ticket.add?.sourceBinding) {
				// A command mutating a previously seen issue may not write to another
				// row under the same display ID. A fresh pull can replace that row,
				// but then it must not inherit the other issue’s local fields.
				if (writer !== "sync" || !ticket.add?.sourceBinding)
					throw new TttError(
						"conflict",
						`Cached identity changed for ${ticket.id}. No ticket cache was written.`,
					);
				tasks[index] = ticket.add;
			}
			tasks[index] = withFields(tasks[index], ticket.fields);
			touched.add(index);
		}
		checkRenames(tasks, before, touched);
		// Every row under a removed id, as cycle.toon held it before the
		// write or as the write added it (F012)
		const dropped = new Set(write.remove);
		tasks = tasks.filter((task, index) => {
			const id = index < before.length ? before[index].id : task.id;
			return !dropped.has(id);
		});
		if (write.sortedIds) {
			const rank = new Map(write.sortedIds.map((id, index) => [id, index]));
			const last = write.sortedIds.length;
			tasks = tasks
				.map((task, index) => ({ task, index }))
				.sort(
					(a, b) =>
						(rank.get(a.task.id) ?? last) - (rank.get(b.task.id) ?? last) ||
						a.index - b.index,
				)
				.map(({ task }) => task);
		}
		return {
			...current,
			cycleId: write.cycle?.cycleId ?? current?.cycleId ?? "",
			cycleName: write.cycle?.cycleName ?? current?.cycleName ?? "",
			updatedAt: new Date().toISOString(),
			tasks,
		};
	}, expectedCacheTarget);
}

/** A write would leave two tickets in cycle.toon under one id. */
export class TicketIdTakenError extends Error {
	readonly errorCode: ErrorCode = "conflict";
	constructor(message: string) {
		super(message);
		this.name = "TicketIdTakenError";
	}
}

/**
 * Throws when a ticket this write renamed or added holds an id another
 * ticket in cycle.toon holds after it: two tickets under one id would mix
 * their fields on every later write.
 */
function checkRenames(
	tasks: readonly Task[],
	before: readonly Task[],
	touched: ReadonlySet<number>,
): void {
	for (const index of touched) {
		const { id } = tasks[index];
		if (before[index]?.id === id) continue;
		if (tasks.some((t, other) => other !== index && t.id === id)) {
			const was = before[index]?.id;
			throw new TicketIdTakenError(
				`${was ?? id} would take the id ${id}, which another ticket in cycle.toon holds. Nothing was written.`,
			);
		}
	}
}

/**
 * A ticket `ttt edit` or `ttt create` read back from the source after
 * writing it there: its source fields on the copy cycle.toon holds, so the
 * local status and the local fields stay; or, when cycle.toon lacks it,
 * the whole copy. Writes nothing without a cycle.toon.
 */
export async function recordSourceRead(task: Task): Promise<void> {
	await writeTickets("edit", (current) => {
		if (!current) return null;
		const held = current.tasks.some((t) => t.id === task.id);
		return {
			tickets: [
				{
					id: task.id,
					fields: held ? fieldsOf(task, ["source"]) : {},
					add: task,
				},
			],
		};
	});
}
