/**
 * Every value a handoff carries is checked before the preview: the head is
 * origin/<branch> after a fetch, the reviewed head and each test's commit
 * are that head or its ancestors, the PR is open on the branch, and the
 * order is a local order holding the ticket. A value that fails is refused,
 * never posted as "reported". Git runs in `cwd`, the checkout of the branch.
 */
import { spawnSync } from "node:child_process";
import { gitChildEnv } from "../git-env.js";
import type { ErrorCode } from "../machine/index.js";
import type { HandoffTest } from "./block.js";

export class HandoffRefusal extends Error {
	/** What the refusal means in the exit-code table (lib/machine) */
	constructor(
		message: string,
		readonly errorCode: ErrorCode = "refused",
	) {
		super(message);
		this.name = "HandoffRefusal";
	}
}

interface GitRun {
	ok: boolean;
	out: string;
	err: string;
}

function git(args: string[], cwd: string): GitRun {
	const run = spawnSync("git", args, {
		cwd,
		env: gitChildEnv(),
		stdio: ["ignore", "pipe", "pipe"],
	});
	// spawnSync without an encoding keeps the bytes; each stream is decoded once
	const decode = (bytes: Buffer | null) =>
		bytes ? bytes.toString("utf8").trim() : "";
	return {
		ok: run.status === 0,
		out: decode(run.stdout as Buffer | null),
		err: decode(run.stderr as Buffer | null),
	};
}

/** The full sha of a commit the checkout has, or a refusal naming `what`. */
function commitOf(rev: string, what: string, cwd: string): string {
	if (!/^[0-9a-f]{4,64}$/i.test(rev)) {
		throw new HandoffRefusal(`${what} ${rev} is not a commit sha.`);
	}
	const run = git(["rev-parse", "--verify", "--quiet", `${rev}^{commit}`], cwd);
	if (!run.ok || !run.out) {
		throw new HandoffRefusal(
			`${what} ${rev} is not a commit in this checkout; fetch it or give the sha the branch holds.`,
		);
	}
	return run.out;
}

/**
 * origin/<branch> after `git fetch origin <branch>`; refused unless it is
 * `head` (a short sha matches its full one).
 */
export function verifyHead(branch: string, head: string, cwd: string): string {
	if (!branch || branch.startsWith("-") || /\s|\.\./.test(branch)) {
		throw new HandoffRefusal(`--branch ${branch} is not a branch name.`);
	}
	const fetched = git(
		[
			"fetch",
			"--quiet",
			"origin",
			`+refs/heads/${branch}:refs/remotes/origin/${branch}`,
		],
		cwd,
	);
	if (!fetched.ok) {
		throw new HandoffRefusal(
			`cannot fetch ${branch} from origin (${fetched.err.split("\n")[0] || "git fetch failed"}): push the branch first.`,
		);
	}
	const tip = git(
		["rev-parse", "--verify", `refs/remotes/origin/${branch}`],
		cwd,
	);
	if (!tip.ok || !tip.out) {
		throw new HandoffRefusal(`origin has no branch ${branch}.`, "not_found");
	}
	const given = commitOf(head, "--head", cwd);
	if (given !== tip.out) {
		throw new HandoffRefusal(
			`--head ${head} is not origin/${branch}, which is ${tip.out.slice(0, 12)}: push your commits, or hand off the head origin holds.`,
			"conflict",
		);
	}
	return tip.out;
}

/** The full sha of `rev`, refused unless it is `head` or an ancestor of it. */
export function verifyAncestor(
	rev: string,
	head: string,
	what: string,
	cwd: string,
): string {
	const sha = commitOf(rev, what, cwd);
	if (sha === head) return sha;
	if (!git(["merge-base", "--is-ancestor", sha, head], cwd).ok) {
		throw new HandoffRefusal(
			`${what} ${rev} is not on the branch: it is not ${head.slice(0, 12)} or an ancestor of it.`,
		);
	}
	return sha;
}

/** Each `--tests` value, its commit checked against `head`. */
export function verifyTests(
	tests: { command: string; sha: string; result: string }[],
	head: string,
	cwd: string,
): HandoffTest[] {
	return tests.map((t) => {
		if (t.result !== "pass" && t.result !== "fail") {
			throw new HandoffRefusal(
				`--tests "${t.command}" has result ${t.result}; give pass or fail.`,
			);
		}
		return {
			command: t.command,
			sha: verifyAncestor(t.sha, head, `--tests "${t.command}" @`, cwd),
			result: t.result,
		};
	});
}

/** A pull or merge request as the forge has it now. */
export interface PullRequestRead {
	open: boolean;
	branch: string;
	/** Its head branch is in the configured repo, not a fork */
	sameRepo: boolean;
	/** When supplied, the current full head reported by the provider. */
	headSha?: string;
}

/** Refused unless PR `number` is open with `branch` as its head branch. */
export function verifyPullRequest(
	number: number,
	branch: string,
	pr: PullRequestRead | null,
	head?: string,
): number {
	if (!pr)
		throw new HandoffRefusal(
			`--pr ${number} is not a pull request here.`,
			"not_found",
		);
	if (!pr.open) throw new HandoffRefusal(`--pr ${number} is not open.`);
	if (!pr.sameRepo) {
		throw new HandoffRefusal(
			`--pr ${number} comes from another repository (a fork): its ${pr.branch} is not this repo's branch.`,
		);
	}
	if (pr.branch !== branch) {
		throw new HandoffRefusal(
			`--pr ${number} is the pull request of ${pr.branch}, not ${branch}.`,
		);
	}
	if (pr.headSha !== undefined && pr.headSha !== head) {
		throw new HandoffRefusal(
			`--pr ${number} does not hold the verified origin head.`,
			"conflict",
		);
	}
	return number;
}

/** What verifyOrder needs of a local order. */
export interface OrderRead {
	id: string;
	tickets: { id: string; state: string }[];
}

/** Refused unless `order` exists here and holds `ticket` (not dropped). */
export function verifyOrder(
	id: string,
	ticket: string,
	order: OrderRead | null,
): string {
	if (!order) {
		throw new HandoffRefusal(
			`--order ${id} is not a work order on this machine ('ttt order list --all').`,
		);
	}
	const held = order.tickets.find((t) => t.id === ticket);
	if (!held || held.state === "dropped") {
		throw new HandoffRefusal(`--order ${id} does not hold ${ticket}.`);
	}
	return order.id;
}
