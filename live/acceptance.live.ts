/**
 * The acceptance scenario of pi-team-work and ttt, against real GitHub.
 *
 *   bun live/acceptance.live.ts
 *
 * A private sandbox repo with mapped status labels and two issues. Machine
 * A (its own HOME, a fresh clone, `ttt init --source github -y`) runs pi in
 * tmux with pi-team-work: start 1, commit and push a branch, run a test,
 * hand off with release; then the same for 2 without release. The harness
 * answers each handoff confirm with tmux send-keys. Machine B (a new HOME,
 * a fresh clone with no .ttt, pi without sb or a session file, the same
 * GitHub login) inits its own workspace, picks up 1 (A's next step, the
 * reviewed head still origin/<branch>), starts and closes it, closes it
 * again, and starts 2, a re-claim that writes nothing. GitHub's events and
 * comments are checked through `gh api`. The sandbox is deleted in a
 * finally, and the run ends by checking that no ttt-live- repo remains.
 *
 * Needs: gh logged in, tmux, pi with credentials for ACC_PI_MODEL (default
 * openai/gpt-6-luna), pi-team-work at PI_TEAM_WORK_DIR (default
 * ~/projects/pi-team-work).
 */
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	realpathSync,
	rmSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { check, fail, keyOf, type Run } from "./harness.js";
import {
	killTmux,
	type Machine,
	machine,
	PACKAGE_DIR,
	PI_MODEL,
	type PiSession,
	runPi,
	type ToolRecord,
} from "./pi-tmux.js";
import { api, createSandbox, deleteSandbox, liveRepos } from "./sandbox.js";

const IN_PROGRESS = "status: in progress";
const IN_REVIEW = "status: in review";
const NEXT_1 = "Finish ticket 1 on machine B and close it";
const NEXT_2 = "Keep working on ticket 2 from machine B";
const DONE_MESSAGE = "Acceptance scenario: finished on machine B";
const HANDOFF_FENCE = "```toon ttt-handoff";
const COMPLETION_MARKER = "**Commit:**";

interface Issue {
	state: string;
	state_reason: string | null;
	labels: { name: string }[];
	assignees: { login: string }[];
}

interface IssueEvent {
	event: string;
	assignee?: { login: string };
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

const issue = (repo: string, n: number) =>
	api("GET", `repos/${repo}/issues/${n}`) as Issue;
const events = (repo: string, n: number) =>
	(
		api("GET", `repos/${repo}/issues/${n}/events?per_page=100`) as IssueEvent[]
	).filter((e) => e.event === "assigned" || e.event === "unassigned");
const comments = (repo: string, n: number) =>
	(
		api("GET", `repos/${repo}/issues/${n}/comments?per_page=100`) as {
			body: string;
		}[]
	).map((c) => c.body);
const branchHead = (repo: string, branch: string) =>
	(
		api("GET", `repos/${repo}/branches/${encodeURIComponent(branch)}`) as {
			commit: { sha: string };
		}
	).commit.sha;

/** pi's session folder for a cwd: none may exist, since every session ran with --no-session. */
function sessionFolder(cwd: string): string {
	return path.join(
		homedir(),
		".pi",
		"agent",
		"sessions",
		`--${cwd.replace(/^\//, "").replace(/\//g, "-")}--`,
	);
}

function only(session: PiSession, action: string, n: number): ToolRecord[] {
	return session
		.calls(action)
		.filter((c) => String(c.args.ticket).replace(/^.*\D/, "") === String(n));
}

/** The calls' results, for a failed check to print. */
function told(calls: ToolRecord[]): Run {
	return {
		status: null,
		stdout: calls
			.map(
				(c) =>
					`[${c.args.action} ${c.args.ticket}${c.isError ? ", refused" : ""}]\n${c.text}`,
			)
			.join("\n\n"),
		stderr: "",
	};
}

function describe(session: PiSession): string {
	return session.tools
		.map(
			(t) =>
				`  ${t.tool}${t.tool === "team_work" ? ` ${t.args.action} ${t.args.ticket}` : ""}${t.isError ? " (refused)" : ""}`,
		)
		.join("\n");
}

function initWorkspace(m: Machine, repo: string): void {
	check(
		!existsSync(path.join(m.dir, ".ttt")),
		`machine ${m.name}: no .ttt in the fresh clone`,
	);
	const init = m.ttt(
		"init",
		"--source",
		"github",
		"-y",
		"--in-progress-label",
		IN_PROGRESS,
		"--in-review-label",
		IN_REVIEW,
	);
	check(
		init.status === 0,
		`machine ${m.name}: ttt init --source github -y`,
		init,
	);
	const caps = m.ttt("capabilities", "--toon");
	check(
		caps.status === 0 && caps.stdout.includes(repo),
		`machine ${m.name}: the workspace took ${repo} from the clone's remote`,
		caps,
	);
	// init prints "Next steps: 1. Run sync"; claim needs the synced cycle
	const sync = m.ttt("sync");
	check(sync.status === 0, `machine ${m.name}: ttt sync`, sync);
}

function promptA(key: string): string {
	const steps = (n: number, next: string, release: boolean) => `
- Call team_work with action "start" and ticket "${n}".
- With bash, in this folder: \`git checkout -b feat/acc-${n} origin/main\`, then \`printf 'acceptance ${n}\\n' > acc-${n}.txt\`, \`git add acc-${n}.txt\`, \`git commit -m "feat: acceptance work for ticket ${n}"\`, and \`git push -u origin feat/acc-${n}\`.
- With bash: run the test \`test -f acc-${n}.txt\` (it must exit 0), then \`git rev-parse HEAD\`; call that sha HEAD.
- Call team_work with action "handoff", ticket "${n}", branch "feat/acc-${n}", head HEAD, reviewedHead HEAD, review "P0/P1=0", tests [{"command": "test -f acc-${n}.txt", "sha": HEAD, "result": "pass"}], next "${next}"${release ? ", release true" : " (no release argument)"}.`;
	return `You are on machine A, in a clone of a GitHub repository whose tickets are ${key}-<number>; this folder is a ttt workspace. Do exactly these steps, in order, one tool call at a time. Do nothing else: no other ticket, no close, no gh or ttt commands of your own.
${steps(1, NEXT_1, true)}
${steps(2, NEXT_2, false)}

If a team_work call is refused, do not retry it: stop and quote what it said. When every step is done, reply with one line: done.`;
}

function promptB(): string {
	return `You are on machine B, in a fresh clone of a GitHub repository; this folder is a ttt workspace. Another machine handed ticket 1 over to you. Do exactly these steps, in order, one tool call at a time. Do nothing else: no handoff, no gh or ttt commands of your own.

- Call team_work with action "pickup" and ticket "1".
- Call team_work with action "start" and ticket "1".
- With bash: \`git fetch origin\` and \`git checkout <the branch the pickup named>\`.
- Call team_work with action "close", ticket "1", message "${DONE_MESSAGE}".
- Call team_work with action "close", ticket "1", message "${DONE_MESSAGE}" a second time (this checks that a rerun posts nothing new; a refusal here is fine).
- Call team_work with action "start" and ticket "2".

If a team_work call other than the second close is refused, do not retry it: stop and quote what it said. When every step is done, reply with one line: done.`;
}

async function scenario(): Promise<void> {
	const scratch = realpathSync(
		mkdtempSync(path.join(tmpdir(), "ttt-live-acc-")),
	);
	const repo = createSandbox("acc");
	console.log(
		`Sandbox: ${repo}\npi-team-work: ${PACKAGE_DIR}\nModel: ${PI_MODEL}`,
	);
	try {
		// 1. The sandbox: mapped labels, the issues, machine A
		for (const [name, color] of [
			[IN_PROGRESS, "fbca04"],
			[IN_REVIEW, "0e8a16"],
		]) {
			api("POST", `repos/${repo}/labels`, { name, color });
		}
		api("POST", `repos/${repo}/issues`, {
			title: "Acceptance: hand off with release",
		});
		api("POST", `repos/${repo}/issues`, {
			title: "Acceptance: same login, no release",
		});
		const me = (api("GET", "user") as { login: string }).login;
		const token = ghToken();
		const a = machine(scratch, "a", repo, token);
		initWorkspace(a, repo);
		const key = keyOf(repo);

		// 2. Machine A: start, push, test, hand off (1 with release, 2 without)
		console.log("\nMachine A");
		const sa = await runPi(a, "a", promptA(key), () => true);
		console.log(describe(sa));
		check(sa.session?.home === a.home, "A's pi ran with A's HOME");
		check(
			sa.session?.sbVariables.length === 0,
			"A's pi saw no sb or herdr variable",
		);
		for (const n of [1, 2]) {
			const starts = only(sa, "start", n);
			check(
				starts.length === 1 &&
					!starts[0].isError &&
					/^Claimed /.test(starts[0].text),
				`A: team_work start ${n} claimed`,
				told(starts),
			);
			const handoffs = only(sa, "handoff", n).filter((h) => !h.isError);
			check(
				handoffs.length === 1 && handoffs[0].details?.posted === true,
				`A: team_work handoff ${n} posted after the confirm`,
				told(only(sa, "handoff", n)),
			);
			const head = branchHead(repo, `feat/acc-${n}`);
			check(
				handoffs[0].args.head === head &&
					handoffs[0].args.reviewedHead === head,
				`A: handoff ${n}'s head and reviewed head are origin/feat/acc-${n} (${head.slice(0, 12)})`,
			);
			check(
				(handoffs[0].args.release === true) === (n === 1),
				`A: handoff ${n} ${n === 1 ? "released" : "kept"} the claim`,
			);
		}
		check(
			sa.confirms.length === 2 &&
				sa.confirms.every(
					(c) => c.answer && /^Post this handoff to /.test(c.title),
				),
			"A: the harness confirmed exactly the two handoffs in the TUI",
		);
		check(
			sa.confirms[0].pane.includes(NEXT_1) &&
				sa.confirms[0].pane.includes("releases your claim"),
			"A: the first confirm showed the next step and the release note",
		);
		const one = issue(repo, 1);
		check(
			one.assignees.length === 0 &&
				!one.labels.some((l) => l.name === IN_PROGRESS),
			"after A's release, issue 1 has no assignee and no in-progress label",
		);
		const two = issue(repo, 2);
		check(
			two.assignees.some((u) => u.login === me) &&
				two.labels.some((l) => l.name === IN_PROGRESS),
			`issue 2 stays ${me}'s and in progress`,
		);

		// 3. Machine B: a new HOME and a fresh clone, its own workspace
		console.log("\nMachine B");
		const b = machine(scratch, "b", repo, token);
		check(
			readdirSync(b.home, { recursive: true }).every(
				(entry) => !String(entry).split(path.sep).includes(".ttt"),
			),
			"B's HOME holds no .ttt before init",
		);
		initWorkspace(b, repo);

		// 4. B: pickup, start, close, close again, start the same-login ticket
		const sb = await runPi(b, "b", promptB(), () => false);
		console.log(describe(sb));
		check(sb.session?.home === b.home, "B's pi ran with B's HOME");
		check(
			sb.session?.sbVariables.length === 0,
			"B's pi saw no sb or herdr variable",
		);
		check(sb.confirms.length === 0, "B opened no confirm");
		for (const cwd of [a.dir, b.dir]) {
			check(!existsSync(sessionFolder(cwd)), `pi kept no session for ${cwd}`);
		}
		const head1 = branchHead(repo, "feat/acc-1");
		const pickups = only(sb, "pickup", 1);
		check(
			pickups.length === 1 &&
				!pickups[0].isError &&
				pickups[0].text.includes(`Next step: ${NEXT_1}`),
			"B: pickup reports A's next step",
			told(pickups),
		);
		const standing = pickups[0].details?.reviewedHead as
			| { kind: string; sha: string }
			| undefined;
		check(
			standing?.kind === "current" &&
				standing.sha === head1 &&
				pickups[0].text.includes(
					`The reviewed head ${head1.slice(0, 12)} is still origin/feat/acc-1.`,
				),
			"B: pickup says the reviewed head is still origin/feat/acc-1",
			told(pickups),
		);
		check(
			b.ghWrites(pickups[0].ghBefore, pickups[0].ghAfter).length === 0,
			"B: pickup wrote nothing to GitHub",
		);
		const startB = only(sb, "start", 1);
		check(
			startB.length === 1 &&
				!startB[0].isError &&
				/^Claimed /.test(startB[0].text) &&
				!/contested/i.test(startB[0].text),
			"B: team_work start 1 claimed, not contested",
			told(startB),
		);
		const closes = only(sb, "close", 1);
		check(
			closes.length === 2 &&
				!closes[0].isError &&
				closes[0].details?.via === "done",
			"B: team_work close 1 closed it standalone (ttt done -m), and ran twice",
			told(closes),
		);
		console.log(
			`  the rerun of close said: ${closes[1].text.split("\n").slice(0, 2).join(" | ")}`,
		);
		const reclaim = only(sb, "start", 2);
		check(
			reclaim.length === 1 &&
				!reclaim[0].isError &&
				/^Claimed /.test(reclaim[0].text),
			"B: team_work start 2 claimed A's ticket under the same login",
			told(reclaim),
		);
		const reclaimWrites = b.ghWrites(reclaim[0].ghBefore, reclaim[0].ghAfter);
		check(
			reclaimWrites.length === 0,
			`B: the re-claim wrote nothing to GitHub (${reclaimWrites.join("; ")})`,
		);

		// 5. GitHub: events, comments, the closed issue
		const ev1 = events(repo, 1);
		check(
			ev1.map((e) => `${e.event}:${e.assignee?.login}`).join(" ") ===
				`assigned:${me} unassigned:${me} assigned:${me}`,
			`issue 1: one assigned event per claim (A, then B after A's release): ${ev1.map((e) => e.event).join(", ")}`,
		);
		const ev2 = events(repo, 2);
		check(
			ev2.length === 1 && ev2[0].event === "assigned",
			`issue 2: only A's assigned event, none from B's re-claim (${ev2.map((e) => e.event).join(", ")})`,
		);
		const c1 = comments(repo, 1);
		const handoffs1 = c1.filter((c) => c.includes(HANDOFF_FENCE));
		check(
			handoffs1.length === 1,
			`issue 1: one handoff comment (${handoffs1.length})`,
		);
		const completions = c1.filter(
			(c) => !c.includes(HANDOFF_FENCE) && c.includes(COMPLETION_MARKER),
		);
		check(
			completions.length === 1 && completions[0].includes(DONE_MESSAGE),
			`issue 1: one completion comment after the rerun of close (${completions.length})`,
		);
		check(
			comments(repo, 2).filter((c) => c.includes(HANDOFF_FENCE)).length === 1,
			"issue 2: one handoff comment",
		);
		const closed = issue(repo, 1);
		check(
			closed.state === "closed" && closed.state_reason === "completed",
			`issue 1 is closed as completed (${closed.state}, ${closed.state_reason})`,
		);
	} finally {
		killTmux();
		deleteSandbox(repo);
		console.log(`Deleted ${repo}`);
		rmSync(scratch, { recursive: true, force: true });
	}
}

try {
	await scenario();
	const left = liveRepos();
	check(left.length === 0, `no ttt-live- repo remains (${left.length})`);
	console.log("\nAcceptance scenario passed.");
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
}
