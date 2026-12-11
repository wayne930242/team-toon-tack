/**
 * `ttt migrate --to-store`: move a ttt 3 board from `.ttt/local` into the
 * work store, one record per issue (work-store spec §8).
 *
 * New store: the prefix is the board's key (or `L` when that key is a
 * remote key of the workspace, the board's ids then kept as aliases), and
 * each record keeps its id as its alias. A store sb's pool made first keeps
 * its prefix; each board id becomes a former alias of a newly minted one.
 * Then `.ttt/local` is renamed `.ttt/local.migrated`.
 *
 * Runs under the old board's lock and, for the store's part, under the
 * store lock (`exclusive`, the sync store). Each record names the board id
 * it came from (`ext.ttt.from`), so a rerun after a failure creates only
 * the rest, and a store whose every record came from this board, under its
 * key, is still this board's new store: its remaining ids are kept too.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
	type NewRecord,
	openStore,
	type Store,
	type StoreInfo,
	type WorkRecord,
} from "@weihung1017/work-store";
import { withFileLock } from "../file-lock.js";
import { legacyBoardDir, readLegacyBoard } from "./legacy.js";
import { type BoardStore, boardStore } from "./store.js";
import {
	type LocalBoard,
	LocalBoardError,
	type LocalIssue,
	type LocalStatusType,
} from "./types.js";
import { STATE_OF_TYPE, tierOf } from "./view.js";

export interface MigrateToStoreRequest {
	baseDir: string;
	/** The workspace's configured user: the holder of a started issue no one is named on */
	user: string;
	/** The workspace's remote ticket keys: a board key equal to one becomes `L` */
	remoteKeys?: string[];
	log?: (line: string) => void;
}

export interface MigrateToStoreSummary {
	/** The board ids migrated by this run, in number order */
	migrated: string[];
	/** Board ids an earlier run already migrated */
	skipped: string[];
	/** Board id → the record's alias (equal unless the store had a prefix) */
	aliases: Record<string, string>;
	prefix: string;
	next: number;
	newStore: boolean;
	store: string;
	movedTo: string;
}

const B32 = "abcdefghijklmnopqrstuvwxyz234567";
const mintUid = () =>
	`p_${[...randomBytes(10)].map((b) => B32[b % 32]).join("")}`;

/** When a completed or canceled issue ended: its own stamp, else the last change. */
function endedOf(issue: LocalIssue, type: LocalStatusType): string {
	const own = type === "completed" ? issue.completed_at : issue.canceled_at;
	return (
		own ??
		issue.completed_at ??
		issue.canceled_at ??
		issue.updated_at ??
		issue.created_at
	);
}

/** One issue as a new record (spec §8's table). */
export function recordOf(
	issue: LocalIssue,
	type: LocalStatusType,
	uids: ReadonlyMap<string, string>,
	user: string,
	aliases: string[],
): NewRecord {
	const state = STATE_OF_TYPE[type];
	const uidOf = (id: string) => uids.get(id);
	const waits = issue.relations
		.filter((r) => r.type === "blocked_by")
		.map((r) => uidOf(r.issue))
		.filter((u): u is string => !!u)
		.map((u) => `item:${u}`);
	const related = issue.relations
		.filter((r) => r.type === "related")
		.map((r) => uidOf(r.issue))
		.filter((u): u is string => !!u);
	const local: NewRecord["local"] = {
		state,
		title: issue.title,
		...(issue.description ? { body: issue.description } : {}),
		...(issue.estimate !== undefined ? { points: issue.estimate } : {}),
		priority: tierOf(issue.priority),
		...(waits.length ? { waits } : {}),
		notes: issue.comments.map((c) => ({
			id: c.id,
			at: c.created_at,
			text: c.body,
			by: {
				...(c.user_id ? { user: c.user_id } : {}),
				...(c.user ? { name: c.user } : {}),
				...(c.unconfigured ? { unconfigured: true } : {}),
			},
		})),
		log: [
			{
				at: new Date().toISOString(),
				what: `migrated from .ttt/local ${issue.identifier}`,
				by: "ttt",
			},
		],
	};
	if (state === "claimed") {
		local.holder = {
			kind: "user",
			user: issue.assignee ?? issue.creator ?? user,
		};
	} else if (state === "done" || state === "dropped") {
		local.ended = endedOf(issue, type);
	} else if (issue.assignee) {
		local.for = { user: issue.assignee };
	}
	const parent = issue.parent ? uidOf(issue.parent) : undefined;
	const ttt: Record<string, unknown> = {
		from: issue.identifier,
		status: issue.state,
		labels: [...issue.labels],
		priority: issue.priority,
		...((state === "done" || state === "dropped") && issue.assignee
			? { assignee: issue.assignee }
			: {}),
		...(related.length ? { related } : {}),
		...(parent ? { parent } : {}),
		...(issue.cycle ? { cycle: issue.cycle } : {}),
		...(issue.started_at ? { started_at: issue.started_at } : {}),
	};
	return {
		uid: uids.get(issue.identifier),
		aliases,
		created: issue.created_at,
		updated: issue.updated_at,
		...(issue.creator ? { by: { user: issue.creator } } : {}),
		local,
		ext: { ttt },
	};
}

const fromOf = (r: WorkRecord) =>
	(r.ext?.ttt as Record<string, unknown> | undefined)?.from;

export async function migrateToStore(
	request: MigrateToStoreRequest,
): Promise<MigrateToStoreSummary> {
	const { baseDir } = request;
	const dir = legacyBoardDir(baseDir);
	try {
		await fs.access(path.join(dir, "board.toon"));
	} catch {
		throw new LocalBoardError(
			`No ttt 3 local board in ${dir}: nothing to migrate.`,
		);
	}
	return withFileLock(
		path.join(dir, ".lock"),
		(holder) =>
			new LocalBoardError(
				`The ttt 3 board is locked by ${holder} (${path.join(dir, ".lock")}). Retry once that command ends.`,
			),
		() => migrateLocked(request, boardStore(baseDir)),
	);
}

/** How long the migration waits for the store lock (the sync store does not wait by default). */
const STORE_WAIT_MS = 10_000;

async function migrateLocked(
	request: MigrateToStoreRequest,
	bs: BoardStore,
): Promise<MigrateToStoreSummary> {
	const log = request.log ?? (() => {});
	const { board, issues } = await readLegacyBoard(request.baseDir);
	const typeOf = (issue: LocalIssue): LocalStatusType => {
		const status = board.statuses.find((s) => s.name === issue.state);
		if (!status) {
			throw new LocalBoardError(
				`${issue.identifier} is in status "${issue.state}", which the board does not list; fix board.toon and rerun.`,
			);
		}
		return status.type;
	};
	issues.forEach(typeOf);

	const store = openStore(bs.dir, { waitMs: STORE_WAIT_MS });
	const run = store.exclusive(() =>
		migrateRecords(store, bs.root(), board, issues, typeOf, request, log),
	);
	const movedTo = `${legacyBoardDir(request.baseDir)}.migrated`;
	await fs.rename(legacyBoardDir(request.baseDir), movedTo);
	// The lock this run holds moved with the folder; it guards nothing now
	await fs.rm(path.join(movedTo, ".lock"), { force: true });
	const after = await bs.info();
	return {
		...run,
		prefix: after?.prefix ?? run.prefix,
		next: after?.next ?? run.next,
		store: bs.dir,
		movedTo,
	};
}

/** The counter minted another number than the board id: create no record. */
class CounterMoved extends Error {}

/** The store's part, under the store lock: records, counter, board definition. */
function migrateRecords(
	store: Store,
	root: string,
	board: LocalBoard,
	issues: LocalIssue[],
	typeOf: (issue: LocalIssue) => LocalStatusType,
	request: MigrateToStoreRequest,
	log: (line: string) => void,
): Omit<MigrateToStoreSummary, "store" | "movedTo"> {
	const before = store.info();
	const existing = before ? store.list({ archived: true }).records : [];
	const key = board.team.key;
	const keyIsRemote = (request.remoteKeys ?? []).some(
		(k) => k.toUpperCase() === key.toUpperCase(),
	);
	const prefix = keyIsRemote ? "L" : key;
	// A new store takes the board's key; one sb's pool made first keeps its
	// own prefix (spec §8). A store an earlier run of this migration began
	// (every record from this board, the prefix its key) is still new, and
	// so is one that never minted a record (its counter at 1)
	const ids = new Set(issues.map((i) => i.identifier));
	const earlierRun =
		before !== undefined &&
		before.prefix === prefix &&
		existing.every((r) => {
			const from = fromOf(r);
			return typeof from === "string" && ids.has(from);
		});
	const empty =
		before !== undefined && before.next === 1 && existing.length === 0;
	const newStore = before === undefined || earlierRun || empty;
	let info: StoreInfo = store.init({
		root,
		...(before === undefined ? { prefix, next: 1 } : {}),
		...(request.remoteKeys ? { remoteKeys: request.remoteKeys } : {}),
	});
	if (empty && info.prefix !== prefix) info = store.setPrefix(prefix);
	const keepIds = newStore && !keyIsRemote;

	const done = new Map<string, WorkRecord>();
	for (const r of existing) {
		const from = fromOf(r);
		if (typeof from === "string") done.set(from, r);
	}
	const uids = new Map<string, string>();
	for (const issue of issues) {
		uids.set(issue.identifier, done.get(issue.identifier)?.uid ?? mintUid());
	}

	const migrated: string[] = [];
	const skipped: string[] = [];
	const aliases: Record<string, string> = {};
	for (const issue of issues) {
		const prior = done.get(issue.identifier);
		if (prior) {
			skipped.push(issue.identifier);
			aliases[issue.identifier] = prior.alias;
			continue;
		}
		const input = (former: string[]) =>
			recordOf(issue, typeOf(issue), uids, request.user, former);
		let record: WorkRecord | undefined;
		// Mint at the issue's own number while the counter has not passed
		// it: the counter only grows, so a gap (a removed issue) is skipped
		// over, never reused. The store lock does not stop another process's
		// create, so the record is linked only if the counter minted this
		// number; else it is minted anew and keeps the id as a former alias
		if (keepIds && info.next <= issue.number) {
			if (info.next < issue.number) {
				info = store.init({ root, next: issue.number });
			}
			try {
				record = store.create("ttt", input([]), {
					before: () => {
						if (store.info()?.next !== issue.number + 1)
							throw new CounterMoved();
					},
				});
			} catch (error) {
				if (!(error instanceof CounterMoved)) throw error;
				// The rest is minted past every board id (below)
				log(
					`  ${issue.identifier}: the store's counter moved meanwhile; it gets a new id and keeps ${issue.identifier} as a former one`,
				);
			}
		}
		if (!record) {
			// A minted id never equals a board id a later issue keeps as its
			// former alias: the counter starts past the board's (spec §8's
			// next = max(next, next_number), applied before the first mint)
			if (info.next < board.next_number) {
				info = store.init({ root, next: board.next_number });
			}
			record = store.create("ttt", input([issue.identifier]));
		}
		info = { ...info, next: Number(record.alias.split("-")[1]) + 1 };
		migrated.push(issue.identifier);
		aliases[issue.identifier] = record.alias;
		log(`  ${issue.identifier} → ${record.alias} (${record.uid})`);
	}
	info = store.init({ root, next: board.next_number });

	// The board's definition, unless a board is there already
	info = store.updateExt("ttt", (old) =>
		old?.board
			? old
			: {
					...(old ?? {}),
					board: {
						name: board.team.name,
						statuses: board.statuses,
						labels: board.labels,
						...(board.current_cycle
							? { current_cycle: board.current_cycle }
							: {}),
					},
				},
	);
	return {
		migrated,
		skipped,
		aliases,
		prefix: info.prefix,
		next: info.next,
		newStore,
	};
}
