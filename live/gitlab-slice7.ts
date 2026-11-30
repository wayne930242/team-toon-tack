/**
 * Slice 7 on GitLab (work orders on merge requests): a private sandbox
 * project with the status labels, one issue, and an open merge request
 * whose description has text of its own. Workspace A (the coordinator)
 * claims the issue into an order and hands it off into the MR description;
 * workspace B (the integrator) imports it from there, reviews, seals,
 * merges the MR, and closes the order. The issue ends closed with one
 * order comment; A's later export to the MR and A's `ttt done` are
 * refused. The sandbox is deleted in a finally.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	api,
	createSandbox,
	deleteSandbox,
	GITLAB_HOST,
	owner,
} from "./gitlab-sandbox.js";
import { check, fail, keyOf, loggingGuard, workspace } from "./harness.js";

const IN_PROGRESS = "status: in progress";
const IN_REVIEW = "status: in review";
const CANCELED = "status: canceled";
const BRANCH = "live-7";
const DESCRIPTION = "## Live train\n\nThis text stays as it is.\n";
const START = "<!-- ttt-order:start -->";
const END = "<!-- ttt-order:end -->";

function today(): string {
	const now = new Date();
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** GitLab checks mergeability in the background: retry the merge a while. */
async function merge(base: string, iid: number): Promise<string> {
	for (let attempt = 0; attempt < 30; attempt++) {
		try {
			const mr = api("PUT", `${base}/merge_requests/${iid}/merge`, {}) as {
				merge_commit_sha?: string | null;
				state?: string;
			};
			if (mr.state === "merged" && mr.merge_commit_sha) {
				return mr.merge_commit_sha;
			}
		} catch {
			// Not mergeable yet (405/406/422): wait and try again
		}
		await new Promise((resolve) => setTimeout(resolve, 2000));
	}
	fail(`merge request !${iid} did not merge within a minute`);
}

export async function gitlabSliceSeven(): Promise<void> {
	const login = owner();
	const scratch = mkdtempSync(path.join(tmpdir(), "ttt-live-"));
	const sandbox = createSandbox("7");
	const project = sandbox.path;
	const base = `projects/${sandbox.id}`;
	console.log(`Sandbox: ${project} on ${GITLAB_HOST}`);
	const description = (iid: number) =>
		(
			api("GET", `${base}/merge_requests/${iid}`) as {
				description: string | null;
			}
		).description ?? "";
	try {
		for (const [name, color] of [
			[IN_PROGRESS, "#fbca04"],
			[IN_REVIEW, "#0e8a16"],
			[CANCELED, "#cccccc"],
		]) {
			api("POST", `${base}/labels`, { name, color });
		}
		api("POST", `${base}/issues`, { title: "Train ticket" });
		api("POST", `${base}/repository/commits`, {
			branch: BRANCH,
			start_branch: "main",
			commit_message: "live train change",
			actions: [{ action: "create", file_path: "live7.txt", content: "live" }],
		});
		const mr = (
			api("POST", `${base}/merge_requests`, {
				source_branch: BRANCH,
				target_branch: "main",
				title: "Live train",
				description: DESCRIPTION,
			}) as { iid: number }
		).iid;

		const guard = loggingGuard(scratch, "glab");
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
			"gitlab",
			"--host",
			GITLAB_HOST,
			"--project",
			project,
			"--in-progress-label",
			IN_PROGRESS,
			"--in-review-label",
			IN_REVIEW,
			"--canceled-label",
			CANCELED,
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
		const ticket = `${keyOf(project)}-1`;
		const order = `live/${today()}-a`;

		let run = a.ttt("claim", "1", "--order", "auto", "--project", "live");
		check(run.status === 0, `A: ttt claim 1 --order auto (${order})`, run);
		run = a.ttt("order", "export", order, "--handoff", "--to-pr", `!${mr}`);
		check(run.status === 0, `A: order export --handoff --to-pr !${mr}`, run);
		const handedOff = description(mr);
		check(
			handedOff.startsWith(DESCRIPTION.trimEnd()) &&
				handedOff.includes(START) &&
				handedOff.includes(END) &&
				handedOff.includes(`id: ${order}`),
			"the MR description keeps its text and holds the order between the markers",
		);

		run = b.ttt("order", "import", "--from-pr", `!${mr}`);
		check(
			run.status === 0 && run.stdout.includes("integ@b) are now its writer"),
			`B: order import --from-pr !${mr}`,
			run,
		);
		run = b.ttt("order", "review", order, ticket);
		check(run.status === 0, `B: order review ${ticket}`, run);
		const head = (
			api(
				"GET",
				`${base}/repository/branches/${encodeURIComponent(BRANCH)}`,
			) as { commit: { id: string } }
		).commit.id;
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

		const merged = await merge(base, mr);
		check(true, `merge request !${mr} merged (${merged.slice(0, 12)})`);
		run = b.ttt("order", "close", order, "--merged", merged);
		check(run.status === 0, "B: order close --merged", run);
		const issue = api("GET", `${base}/issues/1`) as { state: string };
		const notes = (
			api("GET", `${base}/issues/1/notes?per_page=100`) as {
				body: string;
				system: boolean;
			}[]
		).filter((n) => !n.system);
		check(
			issue.state === "closed" &&
				notes.length === 1 &&
				notes[0].body.includes(order),
			"the issue is closed with one order comment",
		);

		const before = description(mr);
		run = a.ttt("order", "export", order, "--to-pr", `!${mr}`);
		check(
			run.status === 1 && run.stderr.includes("handed off"),
			"A: export --to-pr from the handed-off copy is refused",
			run,
		);
		check(description(mr) === before, "the MR description is unchanged");
		run = a.ttt("done", ticket, "-m", "closing from the coordinator");
		check(
			run.status === 1 && run.stderr.includes(`work order ${order} holds`),
			"A: ttt done on the order's ticket is refused",
			run,
		);
	} finally {
		deleteSandbox(sandbox, login);
		console.log(`Deleted ${project}`);
		rmSync(scratch, { recursive: true, force: true });
	}
}
