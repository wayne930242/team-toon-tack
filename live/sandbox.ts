/**
 * Throwaway GitHub repos for the live checks: private, named
 * wayne930242/ttt-live-<slice>-<yyyymmddHHMM>, seeded with gh (the harness
 * may create labels; ttt never does), and deleted in a finally. The delete
 * refuses any name outside the ttt-live- prefix.
 *
 *   bun live/sandbox.ts --sweep   # delete ttt-live-* repos older than a day
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const OWNER = "wayne930242";
const PREFIX = `${OWNER}/ttt-live-`;

export interface GhResult {
	status: number | null;
	stdout: string;
	stderr: string;
}

/** Run gh; `input` goes to stdin. Never prints a token: gh holds it. */
export function gh(args: string[], input?: string): GhResult {
	const run = spawnSync("gh", args, { input, encoding: "utf8" });
	return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

/** gh, failing loudly on a non-zero exit. */
export function ghOk(args: string[], input?: string): string {
	const run = gh(args, input);
	if (run.status !== 0) {
		throw new Error(`gh ${args.join(" ")} failed: ${run.stderr.trim()}`);
	}
	return run.stdout;
}

/** `gh api` with a JSON body; the decoded answer. */
export function api(method: string, path: string, body?: unknown): unknown {
	const args = ["api", "-X", method, path];
	if (body !== undefined) args.push("--input", "-");
	const out = ghOk(args, body === undefined ? undefined : JSON.stringify(body));
	return out.trim() ? JSON.parse(out) : null;
}

function stamp(date = new Date()): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}${pad(date.getHours())}${pad(date.getMinutes())}`;
}

/** A new private sandbox repo for `slice`, with a README on main. */
export function createSandbox(slice: string): string {
	const full = `${PREFIX}${slice}-${stamp()}`;
	ghOk([
		"repo",
		"create",
		full,
		"--private",
		"--add-readme",
		"--description",
		"ttt live check sandbox; deleted when the check ends",
	]);
	return full;
}

/** Delete a sandbox; any repo outside the ttt-live- prefix is refused. */
export function deleteSandbox(full: string): void {
	if (!full.startsWith(PREFIX) || full.slice(PREFIX.length).includes("/")) {
		throw new Error(`Refusing to delete ${full}: not a ${PREFIX}* sandbox.`);
	}
	ghOk(["repo", "delete", full, "--yes"]);
}

/** Names of the owner's ttt-live-* repos still on GitHub. */
export function liveRepos(): { name: string; createdAt: string }[] {
	const out = ghOk([
		"repo",
		"list",
		OWNER,
		"--limit",
		"1000",
		"--json",
		"name,createdAt",
	]);
	return (JSON.parse(out) as { name: string; createdAt: string }[]).filter(
		(repo) => repo.name.startsWith("ttt-live-"),
	);
}

/** Delete ttt-live-* repos older than one day. */
export function sweep(): string[] {
	const cutoff = Date.now() - 24 * 60 * 60 * 1000;
	const old = liveRepos().filter((r) => Date.parse(r.createdAt) < cutoff);
	for (const repo of old) deleteSandbox(`${OWNER}/${repo.name}`);
	return old.map((r) => r.name);
}

const isMain =
	!!process.argv[1] &&
	path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain && process.argv.includes("--sweep")) {
	const deleted = sweep();
	console.log(
		deleted.length > 0
			? `Deleted: ${deleted.join(", ")}`
			: "No ttt-live-* repo older than a day.",
	);
}
