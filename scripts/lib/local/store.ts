/**
 * The local board on the work store (`@weihung1017/work-store`): one record
 * per issue in `<configHome>/projects/<key>/work/`, shared with sb's pool
 * and every worktree of the project. The board's definition (team name,
 * statuses, labels, cycle) is `store.json.ext.ttt.board`; the team key is
 * the store's alias prefix and its counter the next number.
 *
 * Reads are here; every write goes through the store's ops (moves.ts).
 */
import path from "node:path";
import {
	type AsyncStore,
	openStoreAsync,
	projectRoot,
	resolveBare,
	type StoreInfo,
	type WorkRecord,
} from "@weihung1017/work-store";
import { refuseDuringMigration } from "../migration-marker.js";
import { getPaths } from "../paths.js";
import { storeDir } from "../personal-paths.js";
import { hasLegacyBoard, legacyBoardDir } from "./legacy.js";
import {
	LOCAL_STATUS_TYPES,
	type LocalBoard,
	type LocalBoardDef,
	LocalBoardError,
	type LocalIssue,
} from "./types.js";
import { issueViews, type StatusPrefs } from "./view.js";

/** The command that moves a ttt 3 board into the store. */
export const MIGRATE_COMMAND = "ttt migrate --to-store";

/** Linear's default workflow, the board of local records beside a remote source. */
export const DEFAULT_BOARD_DEF: LocalBoardDef = {
	name: "Local",
	statuses: [
		{ id: "backlog", name: "Backlog", type: "backlog" },
		{ id: "todo", name: "Todo", type: "unstarted" },
		{ id: "in-progress", name: "In Progress", type: "started" },
		{ id: "in-review", name: "In Review", type: "started" },
		{ id: "done", name: "Done", type: "completed" },
		{ id: "canceled", name: "Canceled", type: "canceled" },
	],
	labels: [],
};

export interface BoardStoreOptions {
	/**
	 * The local board beside a remote source: the store's records with the
	 * board it defines, else Linear's default workflow. A ttt 3 `.ttt/local`
	 * left behind there (one migrated to Linear) is not refused.
	 */
	beside?: boolean;
}

/** One workspace's local board in the work store. */
export class BoardStore {
	readonly store: AsyncStore;
	readonly dir: string;
	constructor(
		readonly baseDir: string,
		readonly options: BoardStoreOptions = {},
	) {
		this.dir = storeDir(baseDir);
		this.store = openStoreAsync(this.dir);
	}

	/** The project the store is keyed by: the main checkout, or the folder. */
	root(): string {
		const ws =
			path.basename(this.baseDir) === ".ttt"
				? path.dirname(this.baseDir)
				: this.baseDir;
		return projectRoot(ws).root;
	}

	/** ttt 3's `.ttt/local` board is refused until it is migrated. */
	async refuseUnmigrated(): Promise<void> {
		if (this.options.beside) return;
		if (await hasLegacyBoard(this.baseDir)) {
			throw new LocalBoardError(
				`${legacyBoardDir(this.baseDir)} holds a ttt 3 local board, which ttt 4 keeps in the work store (${this.dir}). Run '${MIGRATE_COMMAND}' to move it; nothing was changed.`,
			);
		}
	}

	async info(): Promise<StoreInfo | undefined> {
		return this.store.info();
	}

	/** Whether the store holds a board definition (after refusing a ttt 3 board). */
	async exists(): Promise<boolean> {
		await this.refuseUnmigrated();
		return boardDefOf(await this.info()) !== undefined;
	}

	async board(): Promise<LocalBoard> {
		await this.refuseUnmigrated();
		const info = await this.info();
		const def =
			boardDefOf(info) ?? (this.options.beside ? DEFAULT_BOARD_DEF : undefined);
		if (!info || !def) {
			throw new LocalBoardError(
				`No local board in the work store (${this.dir}). Run 'ttt init --source local' first.`,
			);
		}
		return boardOf(info, def);
	}

	/** Every record, archived ones included; unreadable ones are reported on stderr. */
	async records(): Promise<WorkRecord[]> {
		const { records, bad } = await this.store.list({ archived: true });
		for (const b of bad) {
			console.error(`⚠ work store: ${b.file} is skipped (${b.reason})`);
		}
		return records;
	}

	async issues(prefs?: StatusPrefs): Promise<LocalIssue[]> {
		const board = await this.board();
		return issueViews(board, await this.records(), prefs);
	}

	/**
	 * The record a typed id names: its alias in any case, a former alias,
	 * `local:<alias>`, a bare number (`<PREFIX>-n` without a remote), or
	 * the uid. A remote ticket id names no record here.
	 */
	async find(
		input: string,
		records?: WorkRecord[],
	): Promise<WorkRecord | undefined> {
		await this.refuseUnmigrated();
		const info = await this.info();
		if (!info) return undefined;
		const all = records ?? (await this.records());
		const ref = resolveBare(input, info, aliasIndex(all));
		const uid =
			ref.kind === "item"
				? ref.uid
				: ref.kind === "local"
					? ref.uid
					: undefined;
		return uid ? all.find((r) => r.uid === uid) : undefined;
	}

	async issue(
		input: string,
		prefs?: StatusPrefs,
	): Promise<LocalIssue | undefined> {
		const board = await this.board();
		const records = await this.records();
		const r = await this.find(input, records);
		if (!r) return undefined;
		return issueViews(board, records, prefs).find((i) => i.uid === r.uid);
	}

	/** Write the board definition, keeping the rest of `ext.ttt`. */
	async setBoardDef(def: LocalBoardDef): Promise<void> {
		await refuseDuringMigration(this.baseDir);
		// Under the store lock: a concurrent write of another ext.ttt key stays
		await this.store.updateExt("ttt", (old) => ({
			...(old ?? {}),
			board: def,
		}));
	}
}

/** Alias and former alias → uid, as `resolveBare` takes it. */
export function aliasIndex(
	records: readonly WorkRecord[],
): Map<string, string> {
	const index = new Map<string, string>();
	for (const r of records) for (const a of r.aliases) index.set(a, r.uid);
	for (const r of records) index.set(r.alias, r.uid);
	return index;
}

function boardDefOf(info: StoreInfo | undefined): LocalBoardDef | undefined {
	const ttt = info?.ext.ttt as Record<string, unknown> | undefined;
	const def = ttt?.board as LocalBoardDef | undefined;
	if (!def || typeof def !== "object") return undefined;
	if (
		!Array.isArray(def.statuses) ||
		def.statuses.length === 0 ||
		!def.statuses.every((s) => LOCAL_STATUS_TYPES.includes(s.type))
	) {
		throw new LocalBoardError(
			"store.json ext.ttt.board has no valid statuses; edit it or run 'ttt init --source local' again.",
		);
	}
	return def;
}

/** The board a store's info holds, or undefined before `ttt init --source local`. */
export function boardFromInfo(
	info: StoreInfo | undefined,
): LocalBoard | undefined {
	const def = boardDefOf(info);
	return info && def ? boardOf(info, def) : undefined;
}

function boardOf(info: StoreInfo, def: LocalBoardDef): LocalBoard {
	return {
		version: 1,
		team: { key: info.prefix, name: def.name || info.prefix },
		next_number: info.next,
		statuses: def.statuses.map((s) => ({ ...s })),
		labels: (def.labels ?? []).map((l) => ({ ...l })),
		...(def.current_cycle ? { current_cycle: { ...def.current_cycle } } : {}),
	};
}

/** The board store of the workspace the command runs in. */
export function boardStore(
	baseDir = getPaths().baseDir,
	options: BoardStoreOptions = {},
): BoardStore {
	return new BoardStore(baseDir, options);
}

export async function boardExists(): Promise<boolean> {
	return boardStore().exists();
}

export async function readBoard(): Promise<LocalBoard> {
	return boardStore().board();
}

export async function listIssues(prefs?: StatusPrefs): Promise<LocalIssue[]> {
	return boardStore().issues(prefs);
}

export async function readIssue(
	identifier: string,
	prefs?: StatusPrefs,
): Promise<LocalIssue | undefined> {
	return boardStore().issue(identifier, prefs);
}

/**
 * Write a new board into the store, or keep the one already there. A store
 * sb's pool made first keeps its prefix once it has minted a record (its
 * counter past 1); one that never did takes the board's key. Returns the board in effect and whether this
 * call created it.
 */
export async function initBoard(
	board: LocalBoard,
	bs = boardStore(),
): Promise<{ board: LocalBoard; created: boolean }> {
	await bs.refuseUnmigrated();
	await refuseDuringMigration(bs.baseDir);
	const before = await bs.info();
	if (before && boardDefOf(before)) {
		return { board: await bs.board(), created: false };
	}
	// A store whose counter moved has minted records, offered ones (which
	// ttt does not list) included: it keeps its prefix
	if (before && before.prefix !== board.team.key && before.next > 1) {
		throw new LocalBoardError(
			`The work store (${bs.dir}) already numbers its records ${before.prefix}-<n>; re-run with --team ${before.prefix}.`,
		);
	}
	const info = await bs.store.init({
		root: bs.root(),
		prefix: board.team.key,
		next: board.next_number,
	});
	if (info.prefix !== board.team.key) {
		await bs.store.setPrefix(board.team.key);
	}
	await bs.setBoardDef({
		name: board.team.name,
		statuses: board.statuses,
		labels: board.labels,
		...(board.current_cycle ? { current_cycle: board.current_cycle } : {}),
	});
	return { board: await bs.board(), created: true };
}
