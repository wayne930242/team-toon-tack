/**
 * Live check of the GitHub source against real GitHub, through the gh
 * logged in on this machine.
 *
 *   bun live/github.live.ts --slice 1
 *
 * Slice 1 (read-only): a private sandbox repo with 3 issues and 1 pull
 * request; `ttt init --source github`, `ttt sync`, `ttt show 2 --remote`,
 * `ttt sync <pr>` refused, a write refused; the sandbox is deleted in a
 * finally. Then Skald, read-only: init, sync, `ttt show 5 --remote`. Every
 * gh call ttt makes passes a guard on PATH that lets only `-X GET` through,
 * so nothing is written to the sandbox by ttt, or to Skald at all.
 */
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	api,
	createSandbox,
	deleteSandbox,
	liveRepos,
	OWNER,
} from "./sandbox.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const cli = path.join(root, "bin", "cli.ts");
const SKALD = "wayne930242/skald";
const IN_PROGRESS = "status: in progress";

interface Run {
	status: number | null;
	stdout: string;
	stderr: string;
}

function fail(message: string): never {
	throw new Error(message);
}

function check(condition: boolean, what: string, run?: Run): void {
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
function readOnlyGuard(dir: string): { bin: string; log: string } {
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
function workspace(scratch: string, guard: { bin: string }) {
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

interface Seeded {
	issues: number[];
	pull: number;
}

/** Labels, 3 issues (one with a comment), and 1 pull request. */
function seed(repo: string): Seeded {
	api("POST", `repos/${repo}/labels`, { name: IN_PROGRESS, color: "fbca04" });
	const issue = (title: string, extra: Record<string, unknown> = {}) =>
		(
			api("POST", `repos/${repo}/issues`, { title, ...extra }) as {
				number: number;
			}
		).number;
	const one = issue("Live one", { assignees: [OWNER] });
	const two = issue("Live two", {
		assignees: [OWNER],
		labels: [IN_PROGRESS],
		body: "The second live issue",
	});
	const three = issue("Live three");
	api("POST", `repos/${repo}/issues/${two}/comments`, {
		body: "live comment on two",
	});
	const info = api("GET", `repos/${repo}`) as { default_branch: string };
	const base = api(
		"GET",
		`repos/${repo}/git/ref/heads/${info.default_branch}`,
	) as { object: { sha: string } };
	api("POST", `repos/${repo}/git/refs`, {
		ref: "refs/heads/live-pr",
		sha: base.object.sha,
	});
	api("PUT", `repos/${repo}/contents/live.txt`, {
		message: "live pr",
		content: Buffer.from("live\n").toString("base64"),
		branch: "live-pr",
	});
	const pull = (
		api("POST", `repos/${repo}/pulls`, {
			title: "Live pull request",
			head: "live-pr",
			base: info.default_branch,
		}) as { number: number }
	).number;
	return { issues: [one, two, three], pull };
}

function sliceOne(): void {
	const scratch = mkdtempSync(path.join(tmpdir(), "ttt-live-"));
	const guard = readOnlyGuard(scratch);
	const repo = createSandbox("1");
	console.log(`Sandbox: ${repo}`);
	try {
		const { issues, pull } = seed(repo);
		check(
			issues.length === 3 && pull > 0,
			`seeded issues ${issues.join(", ")} and PR #${pull}`,
		);
		const { ttt } = workspace(scratch, guard);
		const key = repo
			.split("/")[1]
			.toUpperCase()
			.replace(/[^A-Z0-9]/g, "");

		let run = ttt(
			"init",
			"--source",
			"github",
			"--repo",
			repo,
			"--in-progress-label",
			IN_PROGRESS,
			"-y",
		);
		check(run.status === 0, "ttt init --source github", run);

		run = ttt("sync");
		check(
			run.status === 0 && run.stdout.includes(`Synced 2 issues from ${repo}`),
			"ttt sync takes the 2 open issues assigned to the login",
			run,
		);

		run = ttt("show", "2", "--remote", "--export");
		check(
			run.status === 0 &&
				run.stdout.includes(`## ${key}-2: Live two`) &&
				run.stdout.includes("live comment on two") &&
				run.stdout.includes(IN_PROGRESS),
			"ttt show 2 --remote reads the issue, its status label, and its comment",
			run,
		);

		run = ttt("sync", String(pull));
		check(
			run.status === 1 && run.stderr.includes("is a pull request"),
			`ttt sync ${pull} (the pull request) is refused`,
			run,
		);

		run = ttt("comment", "1", "-m", "must not post");
		check(
			run.status === 1 &&
				run.stderr.includes("GitHub writes arrive in the next release"),
			"ttt comment is refused (read-only preview)",
			run,
		);

		const calls = readFileSync(guard.log, "utf8").trim().split("\n");
		check(
			calls.length > 0 && calls.every((line) => line.includes("-X GET")),
			`ttt made ${calls.length} gh calls, all GET`,
		);
	} finally {
		deleteSandbox(repo);
		console.log(`Deleted ${repo}`);
		rmSync(scratch, { recursive: true, force: true });
	}
}

function skaldReadOnly(): void {
	const scratch = mkdtempSync(path.join(tmpdir(), "ttt-live-skald-"));
	const guard = readOnlyGuard(scratch);
	try {
		const { ttt } = workspace(scratch, guard);
		let run = ttt("init", "--source", "github", "--repo", SKALD, "-y");
		check(run.status === 0, `ttt init --source github --repo ${SKALD}`, run);
		run = ttt("sync");
		check(
			run.status === 0 && run.stdout.includes(`from ${SKALD}`),
			"ttt sync on Skald",
			run,
		);
		run = ttt("show", "5", "--remote", "--export");
		check(
			run.status === 0 && run.stdout.includes("## SKALD-5:"),
			"ttt show 5 --remote on Skald",
			run,
		);
		const calls = readFileSync(guard.log, "utf8").trim().split("\n");
		check(
			calls.every((line) => line.includes("-X GET")),
			`Skald: ${calls.length} gh calls, all GET (nothing written)`,
		);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

function main(): void {
	const at = process.argv.indexOf("--slice");
	const slice = at >= 0 ? process.argv[at + 1] : undefined;
	if (slice !== "1") {
		fail(
			"Usage: bun live/github.live.ts --slice 1 (later slices arrive with their code)",
		);
	}
	sliceOne();
	skaldReadOnly();
	const left = liveRepos();
	check(left.length === 0, `no ttt-live- repo remains (${left.length})`);
	console.log("\nLive check slice 1 passed.");
}

try {
	main();
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
}
