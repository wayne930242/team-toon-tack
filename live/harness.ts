/**
 * What the GitHub live checks share: ttt run in a scratch workspace, checks
 * that print as they pass and throw with the run's output when they fail,
 * and a gh guard on PATH that lets only GET requests through.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(root, "bin", "cli.ts");

export interface Run {
	status: number | null;
	stdout: string;
	stderr: string;
}

export function fail(message: string): never {
	throw new Error(message);
}

export function check(condition: boolean, what: string, run?: Run): void {
	if (!condition) {
		const detail = run
			? `\n--- exit ${run.status}\n--- stdout\n${run.stdout}\n--- stderr\n${run.stderr}`
			: "";
		fail(`✗ ${what}${detail}`);
	}
	console.log(`✓ ${what}`);
}

/**
 * A gh that lets only GET requests through to the real one, and logs every
 * call ttt makes.
 */
export function readOnlyGuard(dir: string): { bin: string; log: string } {
	const real = spawnSync("which", ["gh"], { encoding: "utf8" }).stdout.trim();
	if (!real) fail("gh is not on PATH");
	const bin = path.join(dir, "guard-bin");
	const log = path.join(dir, "gh-calls.log");
	spawnSync("mkdir", ["-p", bin]);
	writeFileSync(log, "");
	const script = `#!/bin/sh
echo "$*" >> "${log}"
case " $* " in
  *" -X GET "*) exec "${real}" "$@" ;;
esac
echo "live guard: only GET requests may reach GitHub (got: $*)" >&2
exit 97
`;
	writeFileSync(path.join(bin, "gh"), script);
	chmodSync(path.join(bin, "gh"), 0o755);
	return { bin, log };
}

/**
 * A workspace directory inside `scratch` (removed with it in the caller's
 * finally) and a way to run ttt in it.
 */
export function workspace(scratch: string, guard: { bin: string }) {
	const dir = mkdtempSync(path.join(scratch, "ws-"));
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined && !/^(TOON_DIR|LINEAR_|TRELLO_|MOCK_)/.test(key)) {
			env[key] = value;
		}
	}
	env.PATH = `${guard.bin}${path.delimiter}${process.env.PATH ?? ""}`;
	const ttt = (...args: string[]): Run => {
		const run = spawnSync("bun", [cli, ...args], {
			cwd: dir,
			env,
			encoding: "utf8",
			timeout: 180_000,
		});
		return { status: run.status, stdout: run.stdout, stderr: run.stderr };
	};
	return { dir, ttt };
}
