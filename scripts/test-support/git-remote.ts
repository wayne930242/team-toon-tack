/**
 * Test fixture: a checkout with a bare `origin`, for the handoff checks.
 * Branch `feat/x` holds commits `first` and `pushed` at origin; `local` is
 * one more commit on the checkout only, and `other` is a commit on another
 * branch, pushed, that is no ancestor of `feat/x`.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export interface GitRemote {
	checkout: string;
	branch: string;
	first: string;
	pushed: string;
	local: string;
	other: string;
}

function git(cwd: string, ...args: string[]): string {
	const run = spawnSync("git", args, {
		cwd,
		stdio: ["ignore", "pipe", "pipe"],
		env: {
			...process.env,
			GIT_AUTHOR_NAME: "t",
			GIT_AUTHOR_EMAIL: "t@example.com",
			GIT_COMMITTER_NAME: "t",
			GIT_COMMITTER_EMAIL: "t@example.com",
		},
	});
	if (run.status !== 0) {
		throw new Error(
			`git ${args.join(" ")}: ${(run.stderr as Buffer).toString("utf8")}`,
		);
	}
	return (run.stdout as Buffer).toString("utf8").trim();
}

function commit(cwd: string, name: string): string {
	writeFileSync(path.join(cwd, `${name}.txt`), name);
	git(cwd, "add", `${name}.txt`);
	git(cwd, "commit", "--quiet", "--no-gpg-sign", "-m", name);
	return git(cwd, "rev-parse", "HEAD");
}

export function makeGitRemote(): GitRemote {
	const root = mkdtempSync(path.join(tmpdir(), "ttt-handoff-git-"));
	const bare = path.join(root, "origin.git");
	const checkout = path.join(root, "work");
	git(root, "init", "--quiet", "--bare", bare);
	git(root, "init", "--quiet", "-b", "main", checkout);
	git(checkout, "remote", "add", "origin", bare);
	const branch = "feat/x";
	const base = commit(checkout, "base");
	git(checkout, "push", "--quiet", "origin", "main");
	git(checkout, "checkout", "--quiet", "-b", "other");
	const other = commit(checkout, "other");
	git(checkout, "push", "--quiet", "origin", "other");
	git(checkout, "checkout", "--quiet", "-b", branch, base);
	const first = commit(checkout, "first");
	const pushed = commit(checkout, "pushed");
	git(checkout, "push", "--quiet", "origin", branch);
	const local = commit(checkout, "local");
	return { checkout, branch, first, pushed, local, other };
}
