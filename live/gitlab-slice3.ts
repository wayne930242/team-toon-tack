/**
 * Slice 3 (GitLab plain issues): a private sandbox project with the three
 * status labels seeded, one incident, and one merge request. ttt inits
 * (reading whether issues keep several assignees from the plan), syncs,
 * reads an issue, and refuses the merge request and the incident. Then it
 * creates, claims, re-claims (no write), comments, moves to in review,
 * closes with `done -m` twice (one completion comment), cancels (the
 * canceled label, closed), and refuses to reopen a canceled issue. A
 * workspace without mapped labels refuses claim, `status --set
 * in-progress`, and cancel, naming the config key, writing nothing. A
 * workspace whose user is no member has its claim refused before any write.
 * No ttt run creates a label. The sandbox is deleted in a finally.
 *
 * One token is one login: two members claiming at once (G1's contest, G3
 * on a single-assignee plan) and "a claim keeps the other assignees" are
 * checked on the mock only.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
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
/** A GitLab username that is no member of the sandbox */
const OUTSIDER = "gitlab-bot";

interface GlIssue {
	iid: number;
	state: string;
	labels: string[];
	assignees: { username: string }[];
}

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

export async function gitlabSliceThree(): Promise<void> {
	const login = owner();
	const scratch = mkdtempSync(path.join(tmpdir(), "ttt-live-"));
	const sandbox = createSandbox("3");
	const project = sandbox.path;
	const base = `projects/${sandbox.id}`;
	console.log(`Sandbox: ${project} on ${GITLAB_HOST}`);
	const issueOf = (iid: number) =>
		api("GET", `${base}/issues/${iid}`) as GlIssue;
	const loginsOf = (issue: GlIssue) => issue.assignees.map((a) => a.username);
	const notesOf = (iid: number) =>
		(
			api("GET", `${base}/issues/${iid}/notes?per_page=100`) as {
				body: string;
				system: boolean;
			}[]
		)
			.filter((n) => !n.system)
			.map((n) => n.body);
	const projectLabels = () =>
		(api("GET", `${base}/labels?per_page=100`) as { name: string }[])
			.map((l) => l.name)
			.sort();
	const newIssue = (title: string, issueType = "issue") =>
		(
			api("POST", `${base}/issues`, { title, issue_type: issueType }) as {
				iid: number;
			}
		).iid;
	try {
		for (const [name, color] of [
			[IN_PROGRESS, "#fbca04"],
			[IN_REVIEW, "#0e8a16"],
			[CANCELED, "#cccccc"],
		]) {
			api("POST", `${base}/labels`, { name, color });
		}
		const labelsBefore = projectLabels();
		const seeded = newIssue("Live seeded");
		const incident = newIssue("Live incident", "incident");
		api("POST", `${base}/repository/commits`, {
			branch: "live",
			start_branch: "main",
			commit_message: "live check change",
			actions: [{ action: "create", file_path: "live.txt", content: "live" }],
		});
		const mr = (
			api("POST", `${base}/merge_requests`, {
				source_branch: "live",
				target_branch: "main",
				title: "Live merge request",
			}) as { iid: number }
		).iid;

		const guard = loggingGuard(scratch, "glab");
		const key = keyOf(project);
		const mapped = [
			"--in-progress-label",
			IN_PROGRESS,
			"--in-review-label",
			IN_REVIEW,
			"--canceled-label",
			CANCELED,
		];
		const init = ["init", "--source", "gitlab", "--host", GITLAB_HOST];

		const a = workspace(scratch, guard, { git: true });
		let run = a.ttt(...init, "--project", project, ...mapped, "-y");
		check(run.status === 0, "workspace A: ttt init with three labels", run);
		const plan = /Assignees per issue: (\S+)/.exec(run.stdout)?.[1];
		console.log(`  init read assignees per issue: ${plan ?? "?"}`);
		run = a.ttt("sync");
		check(run.status === 0, "workspace A: ttt sync", run);
		run = a.ttt("show", String(seeded), "--remote", "--export");
		check(
			run.status === 0 && run.stdout.includes(`${key}-${seeded}`),
			`ttt show ${seeded} --remote reads the issue by IID`,
			run,
		);
		const mrUrl = `https://${GITLAB_HOST}/${project}/-/merge_requests/${mr}`;
		for (const args of [
			["sync", `!${mr}`],
			["show", mrUrl, "--remote"],
		]) {
			run = a.ttt(...args);
			check(
				run.status === 1 && run.stderr.includes("is a merge request"),
				`ttt ${args[0]} of the merge request is refused`,
				run,
			);
		}
		run = a.ttt("sync", String(incident));
		check(
			run.status === 1 && run.stderr.includes("is an incident"),
			"ttt sync of the incident is refused",
			run,
		);

		run = a.ttt("create", "-t", "Live write one", "-a", login);
		check(run.status === 0, "ttt create -t ... -a <login>", run);
		const one = createdNumber(run.stdout);
		check(
			loginsOf(issueOf(one)).join() === login,
			`#${one} is assigned to ${login}`,
		);
		run = a.ttt("claim", String(one));
		let issue = issueOf(one);
		check(
			run.status === 0 &&
				issue.labels.includes(IN_PROGRESS) &&
				loginsOf(issue).join() === login,
			`ttt claim ${one}: the label and ${login} on the issue`,
			run,
		);
		let mark = lineCount(guard.log);
		run = a.ttt("claim", `${key}-${one}`);
		check(
			run.status === 0 && writes(callsSince(guard.log, mark)).length === 0,
			"a re-claim exits 0 and writes nothing",
			run,
		);
		run = a.ttt("comment", String(one), "-m", "Live comment from ttt");
		check(
			run.status === 0 && notesOf(one).includes("Live comment from ttt"),
			"ttt comment posts the note",
			run,
		);
		run = a.ttt("status", `${key}-${one}`, "--set", "in-review");
		issue = issueOf(one);
		check(
			run.status === 0 &&
				issue.labels.includes(IN_REVIEW) &&
				!issue.labels.includes(IN_PROGRESS),
			"ttt status --set in-review swaps the labels",
			run,
		);
		const done = ["done", String(one), "-m", "Live done", "--from-remote"];
		run = a.ttt(...done);
		const completions = () =>
			notesOf(one).filter((c) => c.includes("Live done")).length;
		issue = issueOf(one);
		check(
			run.status === 0 &&
				issue.state === "closed" &&
				!issue.labels.includes(CANCELED) &&
				completions() === 1,
			"ttt done -m closes it with one completion comment",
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
		issue = issueOf(two);
		check(
			run.status === 0 &&
				issue.state === "closed" &&
				issue.labels.includes(CANCELED),
			"ttt cancel closes it with the canceled label",
			run,
		);
		run = a.ttt("done", String(two), "-m", "x", "--from-remote");
		check(
			run.status === 1 &&
				run.stderr.includes("closed as canceled") &&
				issueOf(two).state === "closed",
			"ttt done refuses to reopen a canceled issue",
			run,
		);

		const c = workspace(scratch, guard);
		run = c.ttt(...init, "--project", project, "-y");
		check(run.status === 0, "workspace C: ttt init with no label mapped", run);
		check(c.ttt("sync").status === 0, "workspace C: ttt sync");
		mark = lineCount(guard.log);
		for (const [args, configKey] of [
			[["claim", String(seeded)], "source.gitlab.labels.in_progress"],
			[
				["status", String(seeded), "--set", "in-progress"],
				"source.gitlab.labels.in_progress",
			],
			[["cancel", String(seeded), "--yes"], "source.gitlab.labels.canceled"],
		] as [string[], string][]) {
			run = c.ttt(...args);
			check(
				run.status === 1 && run.stderr.includes(configKey),
				`without labels, 'ttt ${args.join(" ")}' refuses naming ${configKey}`,
				run,
			);
		}
		check(
			writes(callsSince(guard.log, mark)).length === 0,
			"the refusals wrote nothing",
		);

		const b = workspace(scratch, guard);
		run = b.ttt(
			...init,
			"--project",
			project,
			...mapped,
			"--user",
			OUTSIDER,
			"-y",
		);
		check(run.status === 0, `workspace B: ttt init as ${OUTSIDER}`, run);
		check(b.ttt("sync").status === 0, "workspace B: ttt sync");
		mark = lineCount(guard.log);
		run = b.ttt("claim", String(seeded));
		check(
			run.status === 1 &&
				run.stderr.includes(`${OUTSIDER} cannot be assigned`) &&
				writes(callsSince(guard.log, mark)).length === 0,
			`a claim for ${OUTSIDER}, no member, is refused before any write`,
			run,
		);

		check(
			projectLabels().join() === labelsBefore.join(),
			`no ttt run created a label (${labelsBefore.length} labels, as seeded)`,
		);
	} finally {
		deleteSandbox(sandbox, login);
		console.log(`Deleted ${project}`);
		rmSync(scratch, { recursive: true, force: true });
	}
}
