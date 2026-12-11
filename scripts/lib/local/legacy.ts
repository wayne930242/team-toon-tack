/**
 * The ttt 3 local board under `.ttt/local/` (board.toon and one TOON file
 * per issue), read only: `ttt migrate --to-store` moves it into the work
 * store, and ttt 4 refuses to run against it until then.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { decode } from "@toon-format/toon";
import {
	LOCAL_RELATION_TYPES,
	LOCAL_STATUS_TYPES,
	type LocalBoard,
	LocalBoardError,
	type LocalComment,
	type LocalIssue,
	type LocalLabelDef,
	type LocalRelation,
	type LocalStatusDef,
} from "./types.js";

/** The folder ttt 3 kept the board in. */
export function legacyBoardDir(baseDir: string): string {
	return path.join(baseDir, "local");
}

/** Whether `.ttt/local` still holds a ttt 3 board. */
export async function hasLegacyBoard(baseDir: string): Promise<boolean> {
	try {
		await fs.access(path.join(legacyBoardDir(baseDir), "board.toon"));
		return true;
	} catch {
		return false;
	}
}

/** Drop undefined fields: TOON would write them as null. */
function compact<T extends object>(value: T): T {
	return Object.fromEntries(
		Object.entries(value).filter(([, v]) => v !== undefined),
	) as T;
}

async function readToon(file: string): Promise<unknown | undefined> {
	let content: string;
	try {
		content = await fs.readFile(file, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
	try {
		return decode(content, { strict: false });
	} catch (error) {
		throw new LocalBoardError(
			`${file}: ${error instanceof Error ? error.message : error}`,
		);
	}
}

function fail(file: string, message: string): never {
	throw new LocalBoardError(`${file}: ${message}`);
}

function asString(file: string, value: unknown, field: string): string {
	if (typeof value !== "string" || value === "") {
		fail(file, `${field} must be a non-empty string`);
	}
	return value;
}

function optString(value: unknown): string | undefined {
	return typeof value === "string" && value !== "" ? value : undefined;
}

function list(value: unknown): Record<string, unknown>[] {
	return Array.isArray(value) ? (value as Record<string, unknown>[]) : [];
}

/** Check a decoded board and put its fields in one order. */
export function validateBoard(raw: unknown, file = "board.toon"): LocalBoard {
	if (!raw || typeof raw !== "object") fail(file, "not a board");
	const r = raw as Record<string, unknown>;
	const team = (r.team ?? {}) as Record<string, unknown>;
	const nextNumber = Number(r.next_number);
	if (!Number.isInteger(nextNumber) || nextNumber < 1) {
		fail(file, "next_number must be a positive integer");
	}
	const statuses: LocalStatusDef[] = list(r.statuses).map((s) => {
		const type = s.type as LocalStatusDef["type"];
		if (!LOCAL_STATUS_TYPES.includes(type)) {
			fail(
				file,
				`status "${String(s.name)}" has type "${String(s.type)}"; use one of ${LOCAL_STATUS_TYPES.join(", ")}`,
			);
		}
		return {
			id: asString(file, s.id, "status id"),
			name: asString(file, s.name, "status name"),
			type,
		};
	});
	if (statuses.length === 0) fail(file, "the board has no statuses");
	const labels: LocalLabelDef[] = list(r.labels).map((l) =>
		compact({
			id: asString(file, l.id, "label id"),
			name: asString(file, l.name, "label name"),
			color: optString(l.color),
		}),
	);
	const cycle = r.current_cycle as Record<string, unknown> | undefined;
	return compact({
		version: 1 as const,
		team: {
			key: asString(file, team.key, "team.key"),
			name: asString(file, team.name, "team.name"),
		},
		next_number: nextNumber,
		statuses,
		labels,
		current_cycle:
			cycle && typeof cycle === "object"
				? compact({
						id: asString(file, cycle.id, "current_cycle.id"),
						name: asString(file, cycle.name, "current_cycle.name"),
						start_date: optString(cycle.start_date),
						end_date: optString(cycle.end_date),
					})
				: undefined,
	});
}

/** Check a decoded issue and put its fields in one order. */
export function validateIssue(raw: unknown, file = "issue"): LocalIssue {
	if (!raw || typeof raw !== "object") fail(file, "not an issue");
	const r = raw as Record<string, unknown>;
	const number = Number(r.number);
	if (!Number.isInteger(number) || number < 1) {
		fail(file, "number must be a positive integer");
	}
	const priority = Number(r.priority ?? 0);
	if (!Number.isInteger(priority) || priority < 0 || priority > 4) {
		fail(file, "priority must be 0-4");
	}
	const relations: LocalRelation[] = list(r.relations).map((rel) => {
		const type = rel.type as LocalRelation["type"];
		if (!LOCAL_RELATION_TYPES.includes(type)) {
			fail(file, `relation type "${String(rel.type)}" is unknown`);
		}
		return { type, issue: asString(file, rel.issue, "relation issue") };
	});
	const comments: LocalComment[] = list(r.comments).map((c) =>
		compact({
			id: asString(file, c.id, "comment id"),
			body: typeof c.body === "string" ? c.body : String(c.body ?? ""),
			user: optString(c.user),
			user_id: optString(c.user_id),
			...(c.unconfigured === true ? { unconfigured: true } : {}),
			created_at: asString(file, c.created_at, "comment created_at"),
		}),
	);
	const estimate =
		r.estimate === undefined || r.estimate === null
			? undefined
			: Number(r.estimate);
	if (estimate !== undefined && Number.isNaN(estimate)) {
		fail(file, "estimate must be a number");
	}
	return compact({
		identifier: asString(file, r.identifier, "identifier"),
		number,
		title: asString(file, r.title, "title"),
		description: optString(r.description),
		state: asString(file, r.state, "state"),
		priority,
		labels: Array.isArray(r.labels) ? r.labels.map(String) : [],
		assignee: optString(r.assignee),
		estimate,
		parent: optString(r.parent),
		relations,
		comments,
		cycle: optString(r.cycle),
		creator: optString(r.creator),
		created_at: asString(file, r.created_at, "created_at"),
		updated_at: asString(file, r.updated_at, "updated_at"),
		started_at: optString(r.started_at),
		completed_at: optString(r.completed_at),
		canceled_at: optString(r.canceled_at),
	});
}

/** The ttt 3 board and its issues, lowest number first. */
export async function readLegacyBoard(
	baseDir: string,
): Promise<{ board: LocalBoard; issues: LocalIssue[] }> {
	const dir = legacyBoardDir(baseDir);
	const boardFile = path.join(dir, "board.toon");
	const raw = await readToon(boardFile);
	if (raw === undefined) {
		throw new LocalBoardError(`No ttt 3 local board at ${boardFile}.`);
	}
	const board = validateBoard(raw, boardFile);
	const issuesDir = path.join(dir, "issues");
	const files = (await fs.readdir(issuesDir).catch(() => [] as string[]))
		.filter((f) => f.endsWith(".toon"))
		.sort();
	const issues: LocalIssue[] = [];
	for (const name of files) {
		const file = path.join(issuesDir, name);
		const issue = validateIssue(await readToon(file), file);
		if (issue.identifier !== name.slice(0, -".toon".length)) {
			throw new LocalBoardError(
				`${file}: holds ${issue.identifier}; the file was renamed by hand`,
			);
		}
		issues.push(issue);
	}
	issues.sort((a, b) => a.number - b.number);
	return { board, issues };
}
