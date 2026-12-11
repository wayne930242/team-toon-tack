/**
 * Test fixture: a temp project whose `.ttt` uses the local source. It shares
 * the shape of `LinearWorkspace`, so `runCli` drives it, and it comes with an
 * empty fake Linear (see `linear-mock.ts`) that `ttt migrate` can target.
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decode } from "@toon-format/toon";
import {
	openStore,
	type Store,
	type WorkRecord,
} from "@weihung1017/work-store";
import { boardFromInfo } from "../lib/local/store.js";
import type { LocalBoard, LocalIssue } from "../lib/local/types.js";
import { issueViews } from "../lib/local/view.js";
import { storeDir } from "../lib/personal-paths.js";
import {
	type CliResult,
	type LinearWorkspace,
	runCli,
} from "./linear-workspace.js";

export interface LocalWorkspace extends LinearWorkspace {
	/** The project directory that holds `.ttt` (cwd of every run) */
	project: string;
}

/** An empty project: no `.ttt` yet. Init it with `initLocal`. */
export function makeLocalProject(): LocalWorkspace {
	const project = mkdtempSync(path.join(tmpdir(), "ttt-local-test-"));
	const dir = path.join(project, ".ttt");
	mkdirSync(dir);
	const statePath = path.join(project, "mock-linear.json");
	const logPath = path.join(project, "requests.jsonl");
	writeFileSync(statePath, JSON.stringify({ issues: {} }));
	writeFileSync(logPath, "");
	return { project, dir, statePath, logPath };
}

/** Run a CLI script in the project, without any Linear key. */
export function runLocal(
	workspace: LocalWorkspace,
	script: string,
	args: string[],
	env: Record<string, string> = {},
): Promise<CliResult> {
	return runCli(
		workspace,
		script,
		args,
		{ LINEAR_API_KEY: "", ...env },
		undefined,
		workspace.project,
	);
}

/** A project initialised as `ttt init --source local --team MP -y`. */
export async function makeLocalWorkspace(
	initArgs: string[] = [],
): Promise<LocalWorkspace> {
	const workspace = makeLocalProject();
	const result = await runLocal(workspace, "init.ts", [
		"--source",
		"local",
		"--team",
		"MP",
		"--user",
		"Alice",
		"-y",
		...initArgs,
	]);
	if (result.exitCode !== 0) {
		throw new Error(`init failed: ${result.stdout}\n${result.stderr}`);
	}
	return workspace;
}

export function readToonFile<T = Record<string, unknown>>(file: string): T {
	return decode(readFileSync(file, "utf8"), { strict: false }) as T;
}

/** The work store of a workspace, opened synchronously for a test's checks. */
export function workStore(workspace: Pick<LocalWorkspace, "dir">): Store {
	return openStore(storeDir(workspace.dir));
}

/** The board and its issues as ttt shows them, read straight from the store. */
export function readLocalBoard(workspace: Pick<LocalWorkspace, "dir">): {
	board: LocalBoard;
	issues: LocalIssue[];
} {
	const store = workStore(workspace);
	const board = boardFromInfo(store.info());
	if (!board) throw new Error(`no local board in ${storeDir(workspace.dir)}`);
	return {
		board,
		issues: issueViews(board, store.list({ archived: true }).records),
	};
}

/** One issue of the board, by identifier, as ttt shows it. */
export function readLocalIssue<T = LocalIssue>(
	workspace: Pick<LocalWorkspace, "dir">,
	identifier: string,
): T {
	const issue = readLocalBoard(workspace).issues.find(
		(i) => i.identifier === identifier,
	);
	if (!issue) throw new Error(`${identifier} is not on the board`);
	return issue as T;
}

/** The record behind an identifier. */
export function readRecord(
	workspace: Pick<LocalWorkspace, "dir">,
	identifier: string,
): WorkRecord {
	const r = workStore(workspace).get(identifier, { archived: true });
	if (!r) throw new Error(`${identifier} is not in the store`);
	return r;
}

/** The board as the old board.toon showed it: team, next number, statuses, labels. */
export function readBoardFile<T = LocalBoard>(
	workspace: Pick<LocalWorkspace, "dir">,
): T {
	return readLocalBoard(workspace).board as T;
}
