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
 * Runs under the old board's lock. Each record names the board id it came
 * from (`ext.ttt.from`), so a rerun after a failure creates only the rest.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { NewRecord, WorkRecord } from "@weihung1017/work-store";
import { withFileLock } from "../file-lock.js";
import { legacyBoardDir, readLegacyBoard } from "./legacy.js";
import { type BoardStore, boardStore } from "./store.js";
import {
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
		updated_at: issue.updated_at,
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

	const before = await bs.info();
	const existing = before
		? (await bs.store.list({ archived: true })).records
		: [];
	// A new store takes the board's key; one sb's pool made first keeps its
	// own prefix (spec §8)
	const newStore = before === undefined;
	const key = board.team.key;
	const keyIsRemote = (request.remoteKeys ?? []).some(
		(k) => k.toUpperCase() === key.toUpperCase(),
	);
	const prefix = keyIsRemote ? "L" : key;
	let info = await bs.store.init({
		root: bs.root(),
		...(newStore ? { prefix, next: 1 } : {}),
		...(request.remoteKeys ? { remoteKeys: request.remoteKeys } : {}),
	});
	// Each record minted at its own number: possible while the counter has
	// not passed the board's lowest number
	const lowest = issues[0]?.number ?? board.next_number;
	const keepIds = newStore && !keyIsRemote && info.next <= lowest;
	if (!keepIds) {
		info = await bs.store.init({ root: bs.root(), next: board.next_number });
	}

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
		// Mint at the issue's own number: the counter only grows, so a gap
		// (a removed issue) is skipped over, never reused
		if (keepIds && info.next < issue.number) {
			info = await bs.store.init({ root: bs.root(), next: issue.number });
		}
		const record = await bs.store.create(
			"ttt",
			recordOf(
				issue,
				typeOf(issue),
				uids,
				request.user,
				keepIds ? [] : [issue.identifier],
			),
		);
		if (keepIds && record.alias !== issue.identifier) {
			throw new LocalBoardError(
				`${issue.identifier} was stored as ${record.alias}: the store's counter moved meanwhile. Its record keeps ${issue.identifier} in ext.ttt.from; rerun to migrate the rest.`,
			);
		}
		info = { ...info, next: Number(record.alias.split("-")[1]) + 1 };
		migrated.push(issue.identifier);
		aliases[issue.identifier] = record.alias;
		log(`  ${issue.identifier} → ${record.alias} (${record.uid})`);
	}
	info = await bs.store.init({ root: bs.root(), next: board.next_number });

	// The board's definition, unless a board is there already
	const ttt = (info.ext.ttt as Record<string, unknown> | undefined) ?? {};
	if (!ttt.board) {
		await bs.setBoardDef({
			name: board.team.name,
			statuses: board.statuses,
			labels: board.labels,
			...(board.current_cycle ? { current_cycle: board.current_cycle } : {}),
		});
	}
	const movedTo = `${legacyBoardDir(request.baseDir)}.migrated`;
	await fs.rename(legacyBoardDir(request.baseDir), movedTo);
	// The lock this run holds moved with the folder; it guards nothing now
	await fs.rm(path.join(movedTo, ".lock"), { force: true });
	const after = await bs.info();
	return {
		migrated,
		skipped,
		aliases,
		prefix: after?.prefix ?? info.prefix,
		next: after?.next ?? info.next,
		newStore,
		store: bs.dir,
		movedTo,
	};
}
