/**
 * What the GitHub live checks share: ttt run in a scratch workspace, checks
 * that print as they pass and throw with the run's output when they fail,
 * and gh or glab wrappers on PATH that log every call ttt makes (one lets
 * only GET requests through to gh).
 */
import { spawn, spawnSync } from "node:child_process";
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

/** A platform CLI (gh, glab) that passes every call through to the real one, logging it. */
export function loggingGuard(
	dir: string,
	cli: "gh" | "glab",
): { bin: string; log: string } {
	const real = spawnSync("which", [cli], { encoding: "utf8" }).stdout.trim();
	if (!real) fail(`${cli} is not on PATH`);
	const bin = path.join(dir, `log-bin-${cli}`);
	const log = path.join(dir, `${cli}-writes.log`);
	spawnSync("mkdir", ["-p", bin]);
	writeFileSync(log, "");
	writeFileSync(
		path.join(bin, cli),
		`#!/bin/sh\necho "$*" >> "${log}"\nexec "${real}" "$@"\n`,
	);
	chmodSync(path.join(bin, cli), 0o755);
	return { bin, log };
}

/**
 * A workspace directory inside `scratch` (removed with it in the caller's
 * finally) and a way to run ttt in it, waiting (`ttt`) or alongside another
 * run (`tttAsync`). `git` makes the directory a repo with one commit, for
 * `ttt done -m`'s commit comment.
 */
export function workspace(
	scratch: string,
	guard: { bin: string },
	options: {
		git?: boolean;
		/** Extra variables for the child only (a token passes this way) */
		env?: Record<string, string>;
		/** stdin is /dev/null, as an unattended run has */
		noStdin?: boolean;
		/** A live probe loaded before the CLI, and the synchronous run budget. */
		preload?: string;
		timeout?: number;
	} = {},
) {
	const dir = mkdtempSync(path.join(scratch, "ws-"));
	if (options.git) {
		const git = (...args: string[]) =>
			spawnSync("git", args, { cwd: dir, encoding: "utf8" });
		git("init", "-q");
		git("config", "user.email", "ttt-live@example.com");
		git("config", "user.name", "ttt live");
		writeFileSync(path.join(dir, "live.txt"), "live\n");
		git("add", "live.txt");
		git("commit", "-q", "-m", "live check commit");
	}
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined && !/^(TOON_DIR|LINEAR_|TRELLO_|MOCK_)/.test(key)) {
			env[key] = value;
		}
	}
	env.PATH = `${guard.bin}${path.delimiter}${process.env.PATH ?? ""}`;
	Object.assign(env, options.env);
	const cliArgs = options.preload ? ["--preload", options.preload, cli] : [cli];
	const ttt = (...args: string[]): Run => {
		const run = spawnSync("bun", [...cliArgs, ...args], {
			cwd: dir,
			env,
			encoding: "utf8",
			timeout: options.timeout ?? 180_000,
			...(options.noStdin
				? { stdio: ["ignore", "pipe", "pipe"] as const }
				: {}),
		});
		return { status: run.status, stdout: run.stdout, stderr: run.stderr };
	};
	const tttAsync = (...args: string[]): Promise<Run> =>
		new Promise((resolve) => {
			const child = spawn("bun", [...cliArgs, ...args], { cwd: dir, env });
			// Bytes, decoded once at the end (a split multibyte character stays whole)
			const out: Buffer[] = [];
			const err: Buffer[] = [];
			child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
			child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
			child.on("close", (status) =>
				resolve({
					status,
					stdout: Buffer.concat(out).toString("utf8"),
					stderr: Buffer.concat(err).toString("utf8"),
				}),
			);
		});
	return { dir, ttt, tttAsync };
}

/** The repo key ttt derives from a repo name (defaultForgeKey). */
export function keyOf(repo: string): string {
	return (repo.split("/").pop() ?? repo)
		.toUpperCase()
		.replace(/[^A-Z0-9]/g, "");
}
