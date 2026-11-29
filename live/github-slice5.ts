/**
 * Slice 5 (`ttt handoff`): a private sandbox repo with an In Progress label,
 * one issue, and a pushed branch with an open pull request. ttt claims the
 * issue, previews a handoff (nothing posts), posts it with the preview's
 * digest, reruns it (no second comment), then hands off with --release;
 * `ttt show --remote --toon` shows the blocks and no assignee. The sandbox
 * is deleted in a finally.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decode } from "@toon-format/toon";
import { check, fail, keyOf, loggingGuard, workspace } from "./harness.js";
import { api, createSandbox, deleteSandbox, OWNER } from "./sandbox.js";

const IN_PROGRESS = "status: in progress";
const BRANCH = "feat/live-5";

interface Issue {
	labels: { name: string }[];
	assignees: { login: string }[];
}

function git(cwd: string, ...args: string[]): string {
	const run = spawnSync("git", args, {
		cwd,
		stdio: ["ignore", "pipe", "pipe"],
	});
	if (run.status !== 0) {
		fail(
			`git ${args[0]} failed: ${Buffer.from(run.stderr ?? []).toString("utf8")}`,
		);
	}
	return Buffer.from(run.stdout ?? [])
		.toString("utf8")
		.trim();
}

function comments(repo: string): string[] {
	return (
		api("GET", `repos/${repo}/issues/1/comments?per_page=100`) as {
			body: string;
		}[]
	).map((c) => c.body);
}

export function sliceFive(): void {
	const scratch = mkdtempSync(path.join(tmpdir(), "ttt-live-"));
	const repo = createSandbox("5");
	console.log(`Sandbox: ${repo}`);
	try {
		api("POST", `repos/${repo}/labels`, { name: IN_PROGRESS, color: "fbca04" });
		api("POST", `repos/${repo}/issues`, { title: "Handoff issue" });
		const guard = loggingGuard(scratch, "gh");
		const ws = workspace(scratch, guard, { git: true });

		// The work branch, pushed, from the sandbox's main, with an open PR
		git(ws.dir, "remote", "add", "origin", `https://github.com/${repo}.git`);
		git(ws.dir, "config", "credential.helper", "!gh auth git-credential");
		git(ws.dir, "fetch", "--quiet", "origin", "main");
		git(ws.dir, "checkout", "--quiet", "-b", BRANCH, "origin/main");
		writeFileSync(path.join(ws.dir, "work.txt"), "work\n");
		git(ws.dir, "add", "work.txt");
		git(ws.dir, "commit", "--quiet", "-m", "live handoff work");
		git(ws.dir, "push", "--quiet", "origin", BRANCH);
		const head = git(ws.dir, "rev-parse", "HEAD");
		const pr = api("POST", `repos/${repo}/pulls`, {
			title: "Live handoff PR",
			head: BRANCH,
			base: "main",
		}) as { number: number };

		let run = ws.ttt(
			"init",
			"--source",
			"github",
			"--repo",
			repo,
			"--in-progress-label",
			IN_PROGRESS,
			"-y",
		);
		check(run.status === 0, "ttt init with the in-progress label", run);
		run = ws.ttt("sync");
		check(run.status === 0, "ttt sync", run);
		run = ws.ttt("claim", "1");
		check(run.status === 0, "ttt claim 1", run);

		const key = keyOf(repo);
		const args = (next: string, ...extra: string[]) => [
			"handoff",
			`${key}-1`,
			"--branch",
			BRANCH,
			"--head",
			head,
			"--next",
			next,
			"--tests",
			`bun test @ ${head} = pass`,
			"--pr",
			String(pr.number),
			...extra,
		];
		const preview = (next: string, ...extra: string[]) => {
			const shown = ws.ttt(...args(next, ...extra), "--dry-run", "--toon");
			check(shown.status === 0, `handoff --dry-run --toon (${next})`, shown);
			const doc = decode(shown.stdout) as {
				digest: string;
				at: string;
				comment: { body: string }[];
			};
			return { digest: doc.digest, at: doc.at, body: doc.comment[0].body };
		};

		const first = preview("Review the PR");
		check(comments(repo).length === 0, "the preview posted nothing");
		const post = [
			...args("Review the PR"),
			"--digest",
			first.digest,
			"--at",
			first.at,
		];
		run = ws.ttt(...post);
		check(run.status === 0, "handoff posts with the preview's digest", run);
		check(
			comments(repo).join() === first.body,
			"the posted comment is the previewed body",
		);
		run = ws.ttt(...post);
		check(
			run.status === 0 && comments(repo).length === 1,
			"a rerun posts no second comment",
			run,
		);

		const last = preview("Pick up on machine B", "--release");
		run = ws.ttt(
			...args("Pick up on machine B", "--release"),
			"--digest",
			last.digest,
			"--at",
			last.at,
		);
		check(run.status === 0, "handoff --release", run);
		const issue = api("GET", `repos/${repo}/issues/1`) as Issue;
		check(
			issue.assignees.length === 0 &&
				!issue.labels.some((l) => l.name === IN_PROGRESS),
			`after --release ${OWNER} and the label are off the issue`,
		);

		run = ws.ttt("show", "1", "--remote", "--toon");
		check(run.status === 0, "ttt show 1 --remote --toon", run);
		const doc = decode(run.stdout) as {
			ticket: { assignees: string[] };
			handoffs: { next: string; head: string; released?: boolean }[];
		};
		check(
			doc.ticket.assignees.length === 0 &&
				doc.handoffs.length === 2 &&
				doc.handoffs[0].next === "Pick up on machine B" &&
				doc.handoffs[0].released === true &&
				doc.handoffs[0].head === head,
			"show --toon lists both handoffs, newest first, and no assignee",
			run,
		);
	} finally {
		deleteSandbox(repo);
		console.log(`Deleted ${repo}`);
		rmSync(scratch, { recursive: true, force: true });
	}
}
