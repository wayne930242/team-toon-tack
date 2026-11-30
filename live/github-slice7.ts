/**
 * Slice 7 (work orders on pull requests): a private sandbox repo with the
 * two status labels, one issue, and an open pull request whose description
 * has text of its own. Workspace A (the coordinator) claims the issue into
 * an order and hands it off into the PR description; workspace B (the
 * integrator) imports it from there, reviews, seals, merges the PR with
 * `gh pr merge`, and closes the order. The issue ends closed with one order
 * comment; A's later export to the PR and A's `ttt done` are refused. The
 * sandbox is deleted in a finally.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { check, keyOf, loggingGuard, workspace } from "./harness.js";
import { api, createSandbox, deleteSandbox, ghOk } from "./sandbox.js";

const IN_PROGRESS = "status: in progress";
const IN_REVIEW = "status: in review";
const BRANCH = "live-7";
const DESCRIPTION = "## Live train\n\nThis text stays as it is.\n";
const START = "<!-- ttt-order:start -->";
const END = "<!-- ttt-order:end -->";

interface GhIssue {
	state: string;
	state_reason: string | null;
}

function today(): string {
	const now = new Date();
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function sliceSeven(): void {
	const scratch = mkdtempSync(path.join(tmpdir(), "ttt-live-"));
	const repo = createSandbox("7");
	console.log(`Sandbox: ${repo}`);
	const body = (n: number) =>
		(api("GET", `repos/${repo}/pulls/${n}`) as { body: string | null }).body ??
		"";
	try {
		api("POST", `repos/${repo}/labels`, { name: IN_PROGRESS, color: "fbca04" });
		api("POST", `repos/${repo}/labels`, { name: IN_REVIEW, color: "0e8a16" });
		api("POST", `repos/${repo}/issues`, { title: "Train ticket" });
		const main = api("GET", `repos/${repo}/git/ref/heads/main`) as {
			object: { sha: string };
		};
		api("POST", `repos/${repo}/git/refs`, {
			ref: `refs/heads/${BRANCH}`,
			sha: main.object.sha,
		});
		api("PUT", `repos/${repo}/contents/live7.txt`, {
			message: "live train change",
			content: Buffer.from("live\n").toString("base64"),
			branch: BRANCH,
		});
		const pr = (
			api("POST", `repos/${repo}/pulls`, {
				title: "Live train",
				head: BRANCH,
				base: "main",
				body: DESCRIPTION,
			}) as { number: number }
		).number;

		const guard = loggingGuard(scratch, "gh");
		const a = workspace(scratch, guard, {
			git: true,
			env: { TTT_ACTOR: "coord@a" },
		});
		const b = workspace(scratch, guard, {
			git: true,
			env: { TTT_ACTOR: "integ@b" },
		});
		const init = [
			"init",
			"--source",
			"github",
			"--repo",
			repo,
			"--in-progress-label",
			IN_PROGRESS,
			"--in-review-label",
			IN_REVIEW,
			"-y",
		];
		for (const [name, ws] of [
			["A", a],
			["B", b],
		] as const) {
			let run = ws.ttt(...init);
			check(run.status === 0, `${name}: ttt init`, run);
			run = ws.ttt("sync");
			check(run.status === 0, `${name}: ttt sync`, run);
		}
		const key = keyOf(repo);
		const ticket = `${key}-1`;
		const order = `live/${today()}-a`;

		let run = a.ttt("claim", "1", "--order", "auto", "--project", "live");
		check(run.status === 0, `A: ttt claim 1 --order auto (${order})`, run);
		run = a.ttt("order", "export", order, "--handoff", "--to-pr", String(pr));
		check(run.status === 0, `A: order export --handoff --to-pr ${pr}`, run);
		const handedOff = body(pr);
		check(
			handedOff.startsWith(DESCRIPTION) &&
				handedOff.includes(START) &&
				handedOff.includes(END) &&
				handedOff.includes(`id: ${order}`),
			"the PR description keeps its text and holds the order between the markers",
		);

		run = b.ttt("order", "import", "--from-pr", `#${pr}`);
		check(
			run.status === 0 && run.stdout.includes("integ@b) are now its writer"),
			`B: order import --from-pr #${pr}`,
			run,
		);
		run = b.ttt("order", "review", order, ticket);
		check(run.status === 0, `B: order review ${ticket}`, run);
		const head = ghOk([
			"api",
			`repos/${repo}/git/ref/heads/${BRANCH}`,
			"-q",
			".object.sha",
		]).trim();
		run = b.ttt(
			"order",
			"set",
			order,
			ticket,
			"--head",
			head,
			"--review",
			"P0/P1=0",
		);
		check(run.status === 0, "B: order set --head --review", run);
		run = b.ttt("order", "seal", order, "--gated-head", head);
		check(run.status === 0, "B: order seal", run);
		run = b.ttt("order", "export", order, "--to-pr", String(pr));
		check(
			run.status === 0 && body(pr).includes("stage: sealed"),
			"B: order export --to-pr keeps the PR's block current",
			run,
		);

		ghOk(["pr", "merge", String(pr), "-R", repo, "--merge"]);
		const merged = (
			api("GET", `repos/${repo}/pulls/${pr}`) as {
				merge_commit_sha: string;
				merged: boolean;
			}
		).merge_commit_sha;
		check(!!merged, `gh pr merge ${pr} (${merged.slice(0, 12)})`);
		run = b.ttt("order", "close", order, "--merged", merged);
		check(run.status === 0, "B: order close --merged", run);
		const issue = api("GET", `repos/${repo}/issues/1`) as GhIssue;
		const comments = api(
			"GET",
			`repos/${repo}/issues/1/comments?per_page=100`,
		) as { body: string }[];
		check(
			issue.state === "closed" &&
				issue.state_reason === "completed" &&
				comments.length === 1 &&
				comments[0].body.includes(order),
			"the issue is closed as completed with one order comment",
		);

		const before = body(pr);
		run = a.ttt("order", "export", order, "--to-pr", String(pr));
		check(
			run.status === 1 && run.stderr.includes("handed off"),
			"A: export --to-pr from the handed-off copy is refused",
			run,
		);
		check(body(pr) === before, "the PR description is unchanged");
		run = a.ttt("done", ticket, "-m", "closing from the coordinator");
		check(
			run.status === 1 && run.stderr.includes(`work order ${order} holds`),
			"A: ttt done on the order's ticket is refused",
			run,
		);
	} finally {
		deleteSandbox(repo);
		console.log(`Deleted ${repo}`);
		rmSync(scratch, { recursive: true, force: true });
	}
}
