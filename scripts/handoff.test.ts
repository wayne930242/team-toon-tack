/**
 * `ttt handoff` through the fake gh, in a checkout with a bare origin:
 * preview, then post with the preview's digest; the marker dedupe; the
 * release; and `show --remote --toon` listing the handoffs.
 */
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { decode } from "@toon-format/toon";
import { handoffBody } from "./lib/handoff/block.js";
import { type ErrorCode, EXIT_CODES } from "./lib/machine/index.js";
import { storeDir } from "./lib/personal-paths.js";
import { makeGitRemote } from "./test-support/git-remote.js";
import {
	editForge,
	makeGitHubWorkspace,
	readForge,
} from "./test-support/github-workspace.js";
import { makeGitLabWorkspace } from "./test-support/gitlab-workspace.js";
import { runCli } from "./test-support/linear-workspace.js";
import {
	makeLocalWorkspace,
	readRecord,
	runLocal,
} from "./test-support/local-workspace.js";
import { fixtureLocal } from "./test-support/personal-home.js";

const repo = makeGitRemote();
const LABEL = "status: in progress";

function workspace() {
	return makeGitHubWorkspace(
		{
			"3": { labels: [LABEL], assignees: ["wayne930242"] },
			"7": { pull: true, head: repo.branch },
			"8": { pull: true, head: repo.branch, state: "closed" },
			"9": { pull: true, head: repo.branch, fork: true },
		},
		{ labels: { in_progress: LABEL } },
	);
}

type Ws = ReturnType<typeof workspace>;

const base = (extra: string[] = []) => [
	"SKALD-3",
	"--branch",
	repo.branch,
	"--head",
	repo.pushed,
	"--next",
	"Merge after the review",
	...extra,
];

function run(ws: Ws, args: string[]) {
	return runCli(ws, "handoff.ts", args, {}, undefined, repo.checkout);
}

async function preview(ws: Ws, extra: string[] = []) {
	const shown = await run(ws, [...base(extra), "--dry-run", "--toon"]);
	expect(shown.exitCode, shown.stderr).toBe(0);
	const doc = decode(shown.stdout) as {
		digest: string;
		at: string;
		comment: { body: string }[];
	};
	return { digest: doc.digest, at: doc.at, body: doc.comment[0].body };
}

const comments = (ws: Ws) => {
	const list = readForge(ws).issues["3"].comments;
	return Array.isArray(list) ? list : [];
};

test("a preview posts nothing; the post with its digest posts that body once", async () => {
	const ws = workspace();
	const extra = [
		"--tests",
		`bun test @ ${repo.first} = pass`,
		"--reviewed-head",
		repo.pushed,
		"--review",
		"P0/P1=0",
		"--pr",
		"7",
		"--blocker",
		"CI is slow",
	];
	const shown = await preview(ws, extra);
	expect(comments(ws)).toEqual([]);
	expect(shown.body).toContain(`head: ${repo.pushed}`);
	expect(shown.body).toContain("pr: 7");

	const post = [...base(extra), "--digest", shown.digest, "--at", shown.at];
	const posted = await run(ws, post);
	expect(posted.exitCode, posted.stderr).toBe(0);
	expect(comments(ws)).toEqual([shown.body]);

	const again = await run(ws, post);
	expect(again.exitCode, again.stderr).toBe(0);
	expect(again.stderr).toContain("posted already");
	expect(comments(ws)).toEqual([shown.body]);
});

test("handoff signs the bounded risk at exactly the posted head", async () => {
	const ws = workspace();
	const risk = `medium @ ${repo.pushed} | scope: 調整共用表單 | signals: rated medium by check; two callers`;
	const shown = await preview(ws, ["--risk", risk]);
	expect(shown.body).toContain(risk);
	const post = await run(ws, [
		...base(["--risk", risk]),
		"--digest",
		shown.digest,
		"--at",
		shown.at,
	]);
	expect(post.exitCode, post.stderr).toBe(0);
	expect(comments(ws)).toEqual([shown.body]);
	for (const bad of [
		risk.replace(repo.pushed, repo.first),
		risk.replace(repo.pushed, "abc"),
		risk.replace("medium @", "low @"),
		risk.replace("調整共用表單", ""),
		risk.replace("調整共用表單", "字".repeat(161)),
		risk.replace("two callers", "x".repeat(81)),
		risk.replace("two callers", " "),
		risk.replace("two callers", "a; b; c; d; e; f"),
		`${risk}\nnext`,
		risk.replace("; ", ";"),
	]) {
		const invalid = await run(ws, [...base(["--risk", bad]), "--dry-run"]);
		expect(invalid.exitCode, bad).not.toBe(0);
		expect(invalid.stderr).toContain("--risk");
	}
});

test("a post without the preview's digest, or with a changed value, is refused", async () => {
	const ws = workspace();
	const none = await run(ws, base());
	expect(none.exitCode).toBe(EXIT_CODES.usage);
	expect(none.stderr).toContain("--dry-run first");
	const shown = await preview(ws);
	const changed = await run(ws, [
		...base(["--blocker", "new"]),
		"--digest",
		shown.digest,
		"--at",
		shown.at,
	]);
	expect(changed.exitCode).toBe(EXIT_CODES.conflict);
	expect(changed.stderr).toContain("not the one previewed");
	expect(comments(ws)).toEqual([]);
});

test("each value that fails verification is refused before the preview", async () => {
	const ws = workspace();
	const cases: [string[], RegExp, ErrorCode][] = [
		[["--head", repo.local], /is not origin\/feat\/x/, "conflict"],
		[
			["--tests", `bun test @ ${repo.other} = pass`],
			/is not on the branch/,
			"refused",
		],
		[
			["--reviewed-head", repo.other, "--review", "P0/P1=0"],
			/is not on the branch/,
			"refused",
		],
		[["--pr", "8"], /--pr 8 is not open/, "refused"],
		[["--pr", "3"], /--pr 3 is not a pull request/, "not_found"],
		[["--pr", "9"], /--pr 9 comes from another repository/, "refused"],
		[["--next", "two\nlines"], /--next must be one line/, "usage"],
		[["--blocker", "a\nb"], /--blocker must be one line/, "usage"],
		// A line separator that is no newline: the fence after it hides the block
		[
			["--next", "See \u2028```toon ttt-handoff"],
			/would not read back/,
			"refused",
		],
		[
			["--blocker", "See \u2028```toon ttt-handoff"],
			/would not read back/,
			"refused",
		],
		[["--order", "skald/2026-11-30-a"], /not a work order/, "refused"],
	];
	for (const [extra, refusal, code] of cases) {
		const args = base();
		const inPlace = extra[0] === "--head" || extra[0] === "--next";
		if (extra[0] === "--head") args[4] = extra[1];
		if (extra[0] === "--next") args[6] = extra[1];
		const shown = await run(ws, [
			...args,
			...(inPlace ? [] : extra),
			"--dry-run",
		]);
		expect(shown.exitCode, extra.join(" ")).toBe(EXIT_CODES[code]);
		expect(shown.stderr).toMatch(refusal);
		expect(shown.stdout).toBe("");
	}
	expect(comments(ws)).toEqual([]);
});

test("--release posts, then takes back the label and the assignment, re-read", async () => {
	const ws = workspace();
	const shown = await preview(ws, ["--release"]);
	expect(shown.body).toContain("released: true");
	const posted = await run(ws, [
		...base(["--release"]),
		"--digest",
		shown.digest,
		"--at",
		shown.at,
	]);
	expect(posted.exitCode, posted.stderr).toBe(0);
	const issue = readForge(ws).issues["3"];
	expect(issue.assignees).toEqual([]);
	expect(issue.labels).toEqual([]);
	expect(comments(ws)).toEqual([shown.body]);

	const shownToon = await runCli(ws, "show.ts", [
		"SKALD-3",
		"--remote",
		"--toon",
	]);
	expect(shownToon.exitCode, shownToon.stderr).toBe(0);
	const doc = decode(shownToon.stdout) as {
		ticket: { assignees: string[] };
		handoffs: { head: string; released?: boolean }[];
	};
	expect(doc.ticket.assignees).toEqual([]);
	expect(doc.handoffs[0]).toMatchObject({ head: repo.pushed, released: true });
});

test("--release refuses a ticket the user is not assigned to, posting nothing", async () => {
	const ws = workspace();
	editForge(ws, (state) => {
		state.issues["3"].assignees = ["octocat"];
	});
	const shown = await preview(ws, ["--release"]);
	const posted = await run(ws, [
		...base(["--release"]),
		"--digest",
		shown.digest,
		"--at",
		shown.at,
	]);
	expect(posted.exitCode).toBe(EXIT_CODES.refused);
	expect(posted.stderr).toContain("not assigned to wayne930242");
	expect(comments(ws)).toEqual([]);
});

test("--release on a source without a mapped in-progress label is refused", async () => {
	const ws = makeGitHubWorkspace({ "3": { assignees: ["wayne930242"] } });
	const shown = await run(ws, [...base(["--release"]), "--dry-run"]);
	expect(shown.exitCode).toBe(EXIT_CODES.refused);
	expect(shown.stderr).toContain("no claim to release");
});

test("show --remote --toon lists handoffs newest first", async () => {
	const ws = workspace();
	for (const next of ["First step", "Second step"]) {
		const args = base();
		args[6] = next;
		const shown = await run(ws, [...args, "--dry-run", "--toon"]);
		const { digest, at } = decode(shown.stdout) as {
			digest: string;
			at: string;
		};
		const posted = await run(ws, [...args, "--digest", digest, "--at", at]);
		expect(posted.exitCode, posted.stderr).toBe(0);
	}
	const shown = await runCli(ws, "show.ts", ["SKALD-3", "--remote", "--toon"]);
	const doc = decode(shown.stdout) as { handoffs: { next: string }[] };
	expect(doc.handoffs.map((h) => h.next)).toEqual([
		"Second step",
		"First step",
	]);
});

const ORDER = "skald/2026-11-30-a";

/** A work order on this machine that carries SKALD-3 in progress. */
function writeOrder(ws: Ws): void {
	mkdirSync(path.join(ws.dir, "orders/skald"), { recursive: true });
	writeFileSync(
		path.join(ws.dir, "orders", `${ORDER}.toon`),
		`id: ${ORDER}
owner: tester@box
stage: open
rev: 1
train:
tickets[1]:
  - id: SKALD-3
    state: in-progress
    tests[0]:
log[1]{at,by,event}:
  "2026-11-30T01:00:00.000Z",tester@box,opened
`,
	);
}

test("posted handoff and re-declaration update the writable order; retries cannot restore superseded risk", async () => {
	const ws = workspace();
	writeOrder(ws);
	const risk = `light @ ${repo.pushed} | scope: readers | signals: one route`;
	const extra = ["--order", ORDER, "--risk", risk];
	const shown = await preview(ws, extra);
	const file = path.join(ws.dir, "orders", `${ORDER}.toon`);
	const snapshot = () =>
		(decode(readFileSync(file, "utf8")) as { tickets: { risk?: string }[] })
			.tickets[0].risk;
	expect(snapshot()).toBeUndefined();
	const args = [...base(extra), "--digest", shown.digest, "--at", shown.at];
	expect((await run(ws, args)).exitCode).toBe(0);
	expect(snapshot()).toBe(risk);
	const later = risk
		.replace("light", "medium")
		.replace("one route", "two routes");
	const declare = (...args: string[]) =>
		runCli(ws, "declare.ts", ["SKALD-3", "--risk", later, ...args]);
	const doc = decode((await declare("--dry-run", "--toon")).stdout) as {
		digest: string;
		at: string;
	};
	expect((await declare("--digest", doc.digest, "--at", doc.at)).exitCode).toBe(
		0,
	);
	expect(snapshot()).toBe(later);
	expect((await run(ws, args)).exitCode).toBe(0);
	expect(snapshot()).toBe(later);
});

test("--order names a local order holding the ticket; --release is refused for such a ticket", async () => {
	const ws = workspace();
	writeOrder(ws);
	const shown = await preview(ws, ["--order", ORDER]);
	expect(shown.body).toContain(`order: ${ORDER}`);
	const release = await run(ws, [...base(["--release"]), "--dry-run"]);
	expect(release.exitCode).toBe(EXIT_CODES.refused);
	expect(release.stderr).toContain(
		`work order ${ORDER} holds SKALD-3; hand the order off with 'ttt order export ${ORDER} --handoff'`,
	);
	expect(comments(ws)).toEqual([]);
});

test("--release is refused while an order file is unreadable, naming it, and posts nothing", async () => {
	const ws = workspace();
	writeOrder(ws);
	const file = path.join(ws.dir, "orders", `${ORDER}.toon`);
	writeFileSync(file, "id: [unfinished\n");
	const release = await run(ws, [...base(["--release"]), "--dry-run"]);
	expect(release.exitCode).toBe(EXIT_CODES.refused);
	expect(release.stderr).toContain(file);
	expect(comments(ws)).toEqual([]);
});

test("handoff --risk and declare refuse before they post while an order file is unreadable", async () => {
	const ws = workspace();
	const risk = `light @ ${repo.pushed} | scope: readers | signals: one route`;
	const shown = await preview(ws, ["--risk", risk]);
	const declared = decode(
		(
			await runCli(ws, "declare.ts", [
				"SKALD-3",
				"--risk",
				risk,
				"--dry-run",
				"--toon",
			])
		).stdout,
	) as { digest: string; at: string };
	writeOrder(ws);
	const file = path.join(ws.dir, "orders", `${ORDER}.toon`);
	writeFileSync(file, "id: [unfinished\n");

	const confirmed = (doc: { digest: string; at: string }) => [
		"--digest",
		doc.digest,
		"--at",
		doc.at,
	];
	const runs = [
		await run(ws, [...base(["--risk", risk]), ...confirmed(shown)]),
		await runCli(ws, "declare.ts", [
			"SKALD-3",
			"--risk",
			risk,
			...confirmed(declared),
		]),
	];
	for (const refused of runs) {
		expect(refused.exitCode, refused.stderr).toBe(EXIT_CODES.refused);
		expect(refused.stderr).toContain(file);
	}
	expect(comments(ws)).toEqual([]);
});

test("on GitLab, --pr is an open merge request of the branch, and --release takes back the claim", async () => {
	const ws = makeGitLabWorkspace(
		{
			"3": { labels: [LABEL], assignees: ["wayne930242", "octocat"] },
			"7": { pull: true, head: repo.branch },
			"8": { pull: true, head: "other" },
			"9": { pull: true, head: repo.branch, fork: true },
		},
		{
			labels: { in_progress: LABEL },
			state: { assignable: ["wayne930242", "octocat"] },
		},
	);
	const wrong = await run(ws, [...base(["--pr", "8"]), "--dry-run"]);
	expect(wrong.exitCode).toBe(EXIT_CODES.refused);
	expect(wrong.stderr).toContain("--pr 8 is the pull request of other");
	const fork = await run(ws, [...base(["--pr", "9"]), "--dry-run"]);
	expect(fork.exitCode).toBe(EXIT_CODES.refused);
	expect(fork.stderr).toContain("--pr 9 comes from another repository");
	const shown = await preview(ws, ["--pr", "!7", "--release"]);
	expect(shown.body).toContain("pr: 7");
	const posted = await run(ws, [
		...base(["--pr", "!7", "--release"]),
		"--digest",
		shown.digest,
		"--at",
		shown.at,
	]);
	expect(posted.exitCode, posted.stderr).toBe(0);
	const issue = readForge(ws).issues["3"];
	expect(issue.assignees).toEqual(["octocat"]);
	expect(issue.labels).toEqual([LABEL]);
	expect(posted.stderr).toContain("still assigned to octocat, label kept");
});

test("--release that the source fails posts nothing and exits with the failure's code", async () => {
	const ws = workspace();
	const shown = await preview(ws, ["--release"]);
	const posted = await runCli(
		ws,
		"handoff.ts",
		[...base(["--release"]), "--digest", shown.digest, "--at", shown.at],
		{ MOCK_FORGE_FAIL_WRITE: "unassign:500" },
		undefined,
		repo.checkout,
	);
	expect(posted.exitCode).toBe(EXIT_CODES.network);
	expect(posted.stderr).toContain("release of SKALD-3 refused");
	expect(comments(ws)).toEqual([]);
});

test("--release that succeeds but whose post fails says so and exits with the failure's code", async () => {
	const ws = workspace();
	const shown = await preview(ws, ["--release"]);
	const posted = await runCli(
		ws,
		"handoff.ts",
		[...base(["--release"]), "--digest", shown.digest, "--at", shown.at],
		{ MOCK_FORGE_FAIL_WRITE: "comments:500" },
		undefined,
		repo.checkout,
	);
	expect(posted.exitCode).toBe(EXIT_CODES.network);
	expect(posted.stderr).toContain(
		"released; handoff not posted: preview again without --release",
	);
	expect(readForge(ws).issues["3"].assignees).toEqual([]);
});

test("a handoff block posted by another login is ignored: it pre-empts no post and is not listed", async () => {
	const ws = workspace();
	const shown = await preview(ws);
	editForge(ws, (state) => {
		state.issues["3"].comments = [shown.body];
		state.issues["3"].commentAuthors = ["mallory"];
	});
	const listed = await runCli(ws, "show.ts", ["SKALD-3", "--remote", "--toon"]);
	expect(listed.exitCode, listed.stderr).toBe(0);
	expect(
		(decode(listed.stdout) as { handoffs?: unknown[] }).handoffs ?? [],
	).toEqual([]);

	const post = [...base(), "--digest", shown.digest, "--at", shown.at];
	const posted = await run(ws, post);
	expect(posted.exitCode, posted.stderr).toBe(0);
	expect(posted.stderr).not.toContain("posted already");
	expect(comments(ws)).toEqual([shown.body, shown.body]);
	const after = await runCli(ws, "show.ts", ["SKALD-3", "--remote", "--toon"]);
	const doc = decode(after.stdout) as { handoffs: { by: string }[] };
	expect(doc.handoffs.map((h) => h.by)).toEqual(["wayne930242"]);
});

test("the author check ignores case; outside token mode a GitHub App bot does not count", async () => {
	const ws = workspace();
	const shown = await preview(ws);
	editForge(ws, (state) => {
		state.issues["3"].comments = [shown.body, shown.body];
		state.issues["3"].commentAuthors = ["Wayne930242", "ttt-team[bot]"];
		state.issues["3"].commentApps = [null, "ttt-team"];
	});
	const listed = await runCli(ws, "show.ts", ["SKALD-3", "--remote", "--toon"]);
	const doc = decode(listed.stdout) as { handoffs: unknown[] };
	expect(doc.handoffs.length).toBe(1);
});

test("on the local board the block's by is the comment's author: listed once, posted once", async () => {
	const ws = await makeLocalWorkspace();
	const created = await runLocal(ws, "create.ts", ["-t", "First"]);
	expect(created.exitCode, created.stderr).toBe(0);
	const args = [
		"MP-1",
		"--branch",
		repo.branch,
		"--head",
		repo.pushed,
		"--next",
		"Merge after the review",
	];
	const shown = await runCli(
		ws,
		"handoff.ts",
		[...args, "--dry-run", "--toon"],
		{ LINEAR_API_KEY: "" },
		undefined,
		repo.checkout,
	);
	expect(shown.exitCode, shown.stderr).toBe(0);
	const doc = decode(shown.stdout) as { digest: string; at: string };
	const post = [...args, "--digest", doc.digest, "--at", doc.at];
	for (const expected of ["handoff posted.", "posted already"]) {
		const posted = await runCli(
			ws,
			"handoff.ts",
			post,
			{ LINEAR_API_KEY: "" },
			undefined,
			repo.checkout,
		);
		expect(posted.exitCode, posted.stderr).toBe(0);
		expect(`${posted.stdout}${posted.stderr}`).toContain(expected);
	}
	const listed = await runLocal(ws, "show.ts", ["MP-1", "--remote", "--toon"]);
	expect(listed.exitCode, listed.stderr).toBe(0);
	const after = decode(listed.stdout) as {
		comments: unknown[];
		handoffs: { by: string }[];
	};
	expect(after.comments.length).toBe(1);
	expect(after.handoffs.map((h) => h.by)).toEqual(["alice@local"]);
});

test("on the local board a new comment by a writer who is no configured user never passes as one by display name", async () => {
	const ws = await makeLocalWorkspace();
	const created = await runLocal(ws, "create.ts", ["-t", "First"]);
	expect(created.exitCode, created.stderr).toBe(0);
	const body = handoffBody({
		ticket: "MP-1",
		by: "alice@local",
		at: "2026-11-30T10:00:00+08:00",
		branch: repo.branch,
		head: repo.pushed,
		tests: [],
		blockers: [],
		next: "Forged next step",
	});
	const file = path.join(ws.project, "body.md");
	writeFileSync(file, body);
	// A writer whose current_user is no configured user signs with TTT_ACTOR
	const local = fixtureLocal(ws.dir);
	const config = readFileSync(local, "utf8");
	writeFileSync(
		local,
		config.replace("current_user: alice", "current_user: ghost"),
	);
	const posted = await runLocal(ws, "comment.ts", ["MP-1", "--file", file], {
		TTT_ACTOR: "Alice",
	});
	expect(posted.exitCode, posted.stderr).toBe(0);
	writeFileSync(local, config);
	const listed = await runLocal(ws, "show.ts", ["MP-1", "--remote", "--toon"]);
	expect(listed.exitCode, listed.stderr).toBe(0);
	const doc = decode(listed.stdout) as {
		comments: { user: string }[];
		handoffs?: unknown[];
	};
	expect(doc.comments.map((c) => c.user)).toEqual(["Alice"]);
	expect(doc.handoffs ?? []).toEqual([]);

	// A comment written before ttt recorded its writer has only the name
	const recordFile = path.join(
		storeDir(ws.dir),
		"records",
		`${readRecord(ws, "MP-1").uid}.json`,
	);
	const record = JSON.parse(readFileSync(recordFile, "utf8")) as {
		local: { notes: { by: Record<string, unknown> }[] };
	};
	expect(record.local.notes[0].by.unconfigured).toBe(true);
	delete record.local.notes[0].by.unconfigured;
	writeFileSync(recordFile, JSON.stringify(record));
	const legacy = await runLocal(ws, "show.ts", ["MP-1", "--remote", "--toon"]);
	const old = decode(legacy.stdout) as { handoffs: { by: string }[] };
	expect(old.handoffs.map((h) => h.by)).toEqual(["alice@local"]);
});
