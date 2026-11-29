/**
 * Slice 4 (headless init, the machine interface): a private sandbox repo
 * with an In Progress label and one issue. In a temp HOME and a git clone
 * dir whose origin is the sandbox, with stdin at /dev/null and a gh on PATH
 * that refuses every call, `ttt init --source github -y --auth token
 * --token-env GH_TOKEN` takes the repo from the remote and reads GitHub
 * with the token only; then `ttt sync`, `ttt show 1 --remote --toon`, and
 * `ttt capabilities --toon`. The token is passed through the child's
 * environment only and must appear in no output and no .ttt file. The
 * sandbox is deleted in a finally.
 */
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decode } from "@toon-format/toon";
import { check, fail, keyOf, type Run, workspace } from "./harness.js";
import { api, createSandbox, deleteSandbox } from "./sandbox.js";

const IN_PROGRESS = "status: in progress";

/** A gh that refuses and logs every call: token mode must not reach it. */
function refusingGh(dir: string): { bin: string; log: string } {
	const bin = path.join(dir, "refuse-bin");
	const log = path.join(dir, "gh-calls.log");
	mkdirSync(bin, { recursive: true });
	writeFileSync(log, "");
	writeFileSync(
		path.join(bin, "gh"),
		`#!/bin/sh\necho "$*" >> "${log}"\necho "live guard: token mode must not run gh" >&2\nexit 98\n`,
	);
	chmodSync(path.join(bin, "gh"), 0o755);
	return { bin, log };
}

function ghToken(): string {
	const run = spawnSync("gh", ["auth", "token"], {
		stdio: ["ignore", "pipe", "ignore"],
	});
	const token = Buffer.from(run.stdout ?? [])
		.toString("utf8")
		.trim();
	if (run.status !== 0 || !token) fail("gh auth token gave no token");
	return token;
}

/** Every file under `dir`, concatenated. */
function filesUnder(dir: string): string {
	return readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) =>
			readFileSync(path.join(entry.parentPath, entry.name), "utf8"),
		)
		.join("\n");
}

export function sliceFour(): void {
	const scratch = mkdtempSync(path.join(tmpdir(), "ttt-live-"));
	const repo = createSandbox("4");
	console.log(`Sandbox: ${repo}`);
	try {
		api("POST", `repos/${repo}/labels`, { name: IN_PROGRESS, color: "fbca04" });
		api("POST", `repos/${repo}/issues`, {
			title: "Headless issue",
			body: "Read with a token.",
		});
		api("POST", `repos/${repo}/issues/1/comments`, {
			body: "A comment with: a colon\nand a second line",
		});
		const token = ghToken();
		const home = path.join(scratch, "home");
		mkdirSync(home);
		const guard = refusingGh(scratch);
		const ws = workspace(scratch, guard, {
			git: true,
			noStdin: true,
			env: { HOME: home, GH_TOKEN: token },
		});
		spawnSync("git", [
			"-C",
			ws.dir,
			"remote",
			"add",
			"origin",
			`https://github.com/${repo}.git`,
		]);
		const secretFree = (run: Run, what: string) =>
			check(
				!run.stdout.includes(token) && !run.stderr.includes(token),
				`${what} shows no token`,
			);

		const init = ws.ttt(
			"init",
			"--source",
			"github",
			"-y",
			"--auth",
			"token",
			"--token-env",
			"GH_TOKEN",
			"--in-progress-label",
			IN_PROGRESS,
		);
		check(init.status === 0, "headless init with --auth token exits 0", init);
		secretFree(init, "init");
		const config = readFileSync(
			path.join(ws.dir, ".ttt", "config.toon"),
			"utf8",
		);
		check(
			config.includes(`repo: ${repo}`),
			"init took the repo from the git remote",
		);
		const local = readFileSync(path.join(ws.dir, ".ttt", "local.toon"), "utf8");
		check(
			local.includes("auth: token") && local.includes("token_env: GH_TOKEN"),
			"local.toon names auth token and the variable",
		);

		const sync = ws.ttt("sync");
		check(sync.status === 0, "ttt sync through the token exits 0", sync);
		secretFree(sync, "sync");

		const key = keyOf(repo);
		const show = ws.ttt("show", "1", "--remote", "--toon");
		check(show.status === 0, "ttt show 1 --remote --toon exits 0", show);
		secretFree(show, "show");
		const doc = decode(show.stdout) as {
			ticket: Record<string, unknown>;
			comments: { body: string }[];
		};
		check(doc.ticket.id === `${key}-1`, `the document is ${key}-1`, show);
		check(
			doc.ticket.state === "open" && doc.ticket.status === "Open",
			"it is open",
			show,
		);
		check(
			doc.comments.length === 1 &&
				doc.comments[0].body === "A comment with: a colon\nand a second line",
			"its comment decodes exactly",
			show,
		);

		const caps = ws.ttt("capabilities", "--toon");
		check(caps.status === 0, "ttt capabilities --toon exits 0", caps);
		const report = decode(caps.stdout) as {
			workspace: { auth: string; capabilities: { claims: boolean } };
		};
		check(
			report.workspace.auth === "token" && report.workspace.capabilities.claims,
			"capabilities: auth token, claims on",
			caps,
		);

		check(readFileSync(guard.log, "utf8") === "", "token mode never ran gh");
		check(
			!filesUnder(path.join(ws.dir, ".ttt")).includes(token),
			"no .ttt file holds the token",
		);
	} finally {
		deleteSandbox(repo);
		console.log(`Deleted ${repo}`);
		rmSync(scratch, { recursive: true, force: true });
	}
}
