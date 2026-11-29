/**
 * Slice 2 (writes): a private sandbox repo with the two status labels
 * mapped. ttt creates, claims, re-claims (no write: the issue's events show
 * one `labeled` and one `assigned`), comments, moves to in review, closes
 * with `done -m` twice (one completion comment), cancels (not planned), and
 * refuses to reopen a canceled issue. A workspace without mapped labels
 * refuses claim and `status --set in-progress`, naming the config key, and
 * no ttt run creates a label. A workspace whose user GitHub cannot assign
 * has its claim taken back (G2). Then 20 rounds of two claims at once on a
 * fresh issue, from the owner's workspace and that one: never two winners.
 * The sandbox is deleted in a finally.
 *
 * One account cannot assign a second real login, so two assignable
 * claimers (G1's contest) and "a claim keeps the other assignees" are
 * checked on the mock only.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { check, fail, keyOf, loggingGuard, workspace } from "./harness.js";
import { api, createSandbox, deleteSandbox, OWNER } from "./sandbox.js";

const IN_PROGRESS = "status: in progress";
const IN_REVIEW = "status: in review";
/** A real GitHub login that is no collaborator of the sandbox */
const OUTSIDER = "octocat";
const ROUNDS = 20;

interface GhIssue {
	number: number;
	state: string;
	state_reason: string | null;
	labels: { name: string }[];
	assignees: { login: string }[];
}

const issueOf = (repo: string, n: number) =>
	api("GET", `repos/${repo}/issues/${n}`) as GhIssue;
const labelsOf = (issue: GhIssue) => issue.labels.map((l) => l.name);
const loginsOf = (issue: GhIssue) => issue.assignees.map((a) => a.login);
const repoLabels = (repo: string) =>
	(api("GET", `repos/${repo}/labels?per_page=100`) as { name: string }[])
		.map((l) => l.name)
		.sort();
const commentsOf = (repo: string, n: number) =>
	(
		api("GET", `repos/${repo}/issues/${n}/comments?per_page=100`) as {
			body: string;
		}[]
	).map((c) => c.body);
const newIssue = (repo: string, title: string) =>
	(api("POST", `repos/${repo}/issues`, { title }) as { number: number }).number;

/** The gh calls logged since `from` lines, and whether any wrote. */
function callsSince(log: string, from: number): string[] {
	return readFileSync(log, "utf8").split("\n").filter(Boolean).slice(from);
}
const lineCount = (log: string) => callsSince(log, 0).length;
const writes = (calls: string[]) =>
	calls.filter((line) => / -X (POST|PATCH|PUT|DELETE) /.test(` ${line} `));

function createdNumber(stdout: string): number {
	const match = /Created [A-Z0-9]+-(\d+)/.exec(stdout);
	if (!match) fail(`no issue number in: ${stdout}`);
	return Number(match[1]);
}

export async function sliceTwo(): Promise<void> {
	const scratch = mkdtempSync(path.join(tmpdir(), "ttt-live-"));
	const repo = createSandbox("2");
	console.log(`Sandbox: ${repo}`);
	try {
		api("POST", `repos/${repo}/labels`, { name: IN_PROGRESS, color: "fbca04" });
		api("POST", `repos/${repo}/labels`, { name: IN_REVIEW, color: "0e8a16" });
		const labelsBefore = repoLabels(repo);
		const guard = loggingGuard(scratch, "gh");
		const key = keyOf(repo);
		const mapped = [
			"--in-progress-label",
			IN_PROGRESS,
			"--in-review-label",
			IN_REVIEW,
		];

		const a = workspace(scratch, guard, { git: true });
		let run = a.ttt(
			"init",
			"--source",
			"github",
			"--repo",
			repo,
			...mapped,
			"-y",
		);
		check(
			run.status === 0,
			"workspace A: ttt init with both labels mapped",
			run,
		);
		run = a.ttt("sync");
		check(run.status === 0, "workspace A: ttt sync", run);

		run = a.ttt(
			"create",
			"-t",
			"Live write one",
			"-d",
			"Created by ttt",
			"-a",
			OWNER,
		);
		check(run.status === 0, "ttt create -t ... -a <login>", run);
		const one = createdNumber(run.stdout);
		let issue = issueOf(repo, one);
		check(
			loginsOf(issue).join() === OWNER && issue.state === "open",
			`#${one} is open and assigned to ${OWNER}, as 'gh issue create -a' leaves it`,
		);

		run = a.ttt("claim", String(one));
		issue = issueOf(repo, one);
		check(
			run.status === 0 &&
				labelsOf(issue).includes(IN_PROGRESS) &&
				loginsOf(issue).join() === OWNER,
			`ttt claim ${one}: the label and ${OWNER} on the issue`,
			run,
		);

		let mark = lineCount(guard.log);
		run = a.ttt("claim", `${key}-${one}`);
		check(
			run.status === 0 && writes(callsSince(guard.log, mark)).length === 0,
			"a re-claim exits 0 and writes nothing",
			run,
		);
		const events = api(
			"GET",
			`repos/${repo}/issues/${one}/events?per_page=100`,
		) as { event: string; label?: { name: string } }[];
		const labeled = events.filter(
			(e) => e.event === "labeled" && e.label?.name === IN_PROGRESS,
		).length;
		const assigned = events.filter((e) => e.event === "assigned").length;
		check(
			labeled === 1 && assigned === 1,
			`the issue's events: ${labeled} labeled, ${assigned} assigned`,
		);

		run = a.ttt("comment", String(one), "-m", "Live comment from ttt");
		check(
			run.status === 0 &&
				commentsOf(repo, one).includes("Live comment from ttt"),
			"ttt comment posts the comment",
			run,
		);

		run = a.ttt("status", `${key}-${one}`, "--set", "in-review");
		issue = issueOf(repo, one);
		check(
			run.status === 0 &&
				labelsOf(issue).includes(IN_REVIEW) &&
				!labelsOf(issue).includes(IN_PROGRESS),
			"ttt status --set in-review swaps the labels",
			run,
		);

		const done = ["done", String(one), "-m", "Live done", "--from-remote"];
		run = a.ttt(...done);
		issue = issueOf(repo, one);
		const completions = () =>
			commentsOf(repo, one).filter((c) => c.includes("Live done")).length;
		check(
			run.status === 0 &&
				issue.state === "closed" &&
				issue.state_reason === "completed" &&
				completions() === 1,
			"ttt done -m closes it as completed with one completion comment",
			run,
		);
		run = a.ttt(...done);
		check(
			run.status === 0 && completions() === 1,
			"a rerun of ttt done -m posts no second comment",
			run,
		);

		run = a.ttt("create", "-t", "Live write two");
		check(run.status === 0, "ttt create a second issue", run);
		const two = createdNumber(run.stdout);
		run = a.ttt("cancel", String(two), "--yes");
		issue = issueOf(repo, two);
		check(
			run.status === 0 &&
				issue.state === "closed" &&
				issue.state_reason === "not_planned",
			"ttt cancel closes it as not planned",
			run,
		);
		run = a.ttt("done", String(two), "-m", "x", "--from-remote");
		check(
			run.status === 1 &&
				run.stderr.includes("closed as not planned") &&
				issueOf(repo, two).state_reason === "not_planned",
			"ttt done refuses to reopen an issue closed as not planned",
			run,
		);

		const three = newIssue(repo, "Live three");
		const c = workspace(scratch, guard);
		run = c.ttt("init", "--source", "github", "--repo", repo, "-y");
		check(run.status === 0, "workspace C: ttt init with no label mapped", run);
		check(c.ttt("sync").status === 0, "workspace C: ttt sync");
		mark = lineCount(guard.log);
		for (const args of [
			["claim", String(three)],
			["status", String(three), "--set", "in-progress"],
		]) {
			run = c.ttt(...args);
			check(
				run.status === 1 &&
					run.stderr.includes("source.github.labels.in_progress"),
				`without labels, 'ttt ${args.join(" ")}' refuses naming source.github.labels.in_progress`,
				run,
			);
		}
		check(
			writes(callsSince(guard.log, mark)).length === 0,
			"the refusals wrote nothing",
		);

		const b = workspace(scratch, guard);
		run = b.ttt(
			"init",
			"--source",
			"github",
			"--repo",
			repo,
			...mapped,
			"--user",
			OUTSIDER,
			"-y",
		);
		check(run.status === 0, `workspace B: ttt init as ${OUTSIDER}`, run);
		check(b.ttt("sync").status === 0, "workspace B: ttt sync");
		const four = newIssue(repo, "Live four");
		run = b.ttt("claim", String(four));
		issue = issueOf(repo, four);
		check(
			run.status === 1 &&
				labelsOf(issue).length === 0 &&
				loginsOf(issue).length === 0,
			`GitHub does not assign ${OUTSIDER} (${run.stderr.includes(`did not keep ${OUTSIDER}`) ? "dropped silently" : "refused"}); the claim takes its label back and exits 1 (G2)`,
			run,
		);

		const tally = { ownerWon: 0, bothRefused: 0, labelLost: 0 };
		for (let round = 1; round <= ROUNDS; round++) {
			// GitHub limits content writes per minute: space the rounds out
			if (round > 1) await new Promise((r) => setTimeout(r, 3000));
			const n = newIssue(repo, `Live race ${round}`);
			const [ra, rb] = await Promise.all([
				a.tttAsync("claim", String(n)),
				b.tttAsync("claim", String(n)),
			]);
			const after = issueOf(repo, n);
			check(
				!(ra.status === 0 && rb.status === 0),
				`round ${round}: A exit ${ra.status}, B exit ${rb.status} (never two winners)`,
				ra.status === 0 ? rb : ra,
			);
			if (ra.status === 0) {
				tally.ownerWon++;
				check(
					loginsOf(after).join() === OWNER,
					`round ${round}: the winner is the one assigned`,
				);
				if (!labelsOf(after).includes(IN_PROGRESS)) tally.labelLost++;
			} else {
				tally.bothRefused++;
			}
		}
		console.log(
			`  ${ROUNDS} rounds: ${tally.ownerWon} one winner, ${tally.bothRefused} two refusals, ${tally.labelLost} winners left without the label`,
		);
		check(
			tally.labelLost === 0,
			"no winner lost its label to the other's undo",
		);

		check(
			repoLabels(repo).join() === labelsBefore.join(),
			`no ttt run created a label (${labelsBefore.length} labels, as seeded)`,
		);
	} finally {
		deleteSandbox(repo);
		console.log(`Deleted ${repo}`);
		rmSync(scratch, { recursive: true, force: true });
	}
}
