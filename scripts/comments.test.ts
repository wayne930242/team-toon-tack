import { expect, test } from "bun:test";
import { decode } from "@toon-format/toon";
import { takesLease } from "./lib/command-entry.js";
import { handoffBody } from "./lib/handoff/block.js";
import { EXIT_CODES } from "./lib/machine/index.js";
import { makeGitHubWorkspace } from "./test-support/github-workspace.js";
import { makeGitLabWorkspace } from "./test-support/gitlab-workspace.js";
import {
	type LinearWorkspace,
	makeLinearWorkspace,
	runCli,
} from "./test-support/linear-workspace.js";
import {
	makeLocalWorkspace,
	readLocalIssue,
	runLocal,
} from "./test-support/local-workspace.js";
import { makeTrelloWorkspace } from "./test-support/trello-workspace.js";

const body = `${"🦊".repeat(81)}\r\n\n  evidence [2]:\t稽核\n\n`;
const cli = (ws: LinearWorkspace, ...args: string[]) =>
	runCli(ws, "../bin/cli.ts", ["comments", ...args], { TZ: "Asia/Taipei" });

async function output(ws: LinearWorkspace, ...args: string[]) {
	const run = await cli(ws, ...args);
	expect(run.exitCode, run.stderr).toBe(0);
	return run.stdout;
}

const handoff = (by: string) =>
	handoffBody({
		ticket: "SKALD-3",
		by,
		at: "2026-11-30T08:00:00+08:00",
		branch: "fix",
		head: "a".repeat(40),
		next: "Merge",
		tests: [],
		blockers: [],
	});

test("newest ten summaries, exclusive cursor, stable ids, and only signed handoffs marked", async () => {
	const ws = makeGitHubWorkspace({
		"3": {
			comments: [
				...Array.from({ length: 9 }, (_, i) => `note ${i + 1}`),
				handoff("someone-else"),
				handoff("wayne930242"),
				body,
			],
		},
	});
	const list = decode(await output(ws, "3", "--toon")) as {
		ticket: string;
		comments: Record<string, unknown>[];
	};
	expect(list.ticket).toBe("SKALD-3");
	expect(list.comments.map((c) => c.id)).toEqual([
		"12",
		"11",
		"10",
		"9",
		"8",
		"7",
		"6",
		"5",
		"4",
		"3",
	]);
	expect(list.comments[0]).toEqual({
		id: "12",
		user: "wayne930242",
		createdAt: "2026-11-30T08:00:00+08:00",
		length: [...body].length,
		preview: `${"🦊".repeat(79)}…`,
		handoff: false,
		attachments: 0,
	});
	expect(list.comments[1].handoff).toBe(true);
	expect(list.comments[2].handoff).toBe(false);
	const page = await output(ws, "3", "--before", "3", "-n", "1");
	expect(page.trimEnd().split("\n")).toHaveLength(1);
	expect(page).toMatch(
		/^2\s+wayne930242\s+2026-11-30T08:00:00\+08:00\s+6\s+0\s+note 2\n$/,
	);
	expect(await output(ws, "3", "--before", "12", "-n", "1")).toContain(
		"[handoff]",
	);
	expect(decode(await output(ws, "3", "--before", "1", "--toon"))).toEqual({
		ticket: "SKALD-3",
		comments: [],
	});
});

test("show last, last~N, or an id: header then exact text, or a decodable TOON document", async () => {
	const ws = makeGitHubWorkspace({ "3": { comments: ["first", body] } });
	const text = await output(ws, "3", "--show", "last");
	expect(text.split("\n", 1)[0]).toMatch(
		/^2\s+wayne930242\s+2026-11-30T08:00:00\+08:00$/,
	);
	expect(text.slice(text.indexOf("\n") + 1)).toBe(body);
	expect(decode(await output(ws, "3", "--show", "2", "--toon"))).toEqual({
		ticket: "SKALD-3",
		comment: {
			id: "2",
			user: "wayne930242",
			createdAt: "2026-11-30T08:00:00+08:00",
			body,
		},
	});
	expect(await output(ws, "3", "--show", "last~1")).toEndWith("\nfirst");
});

test("source ids round-trip for GitLab notes, Trello actions and Linear comments", async () => {
	const examples: [LinearWorkspace, string, string][] = [
		[makeGitLabWorkspace({ "3": { comments: ["one"] } }), "3", "2"],
		[
			makeTrelloWorkspace({
				abcdefgh: { list: "list-todo", comments: ["one"] },
			}),
			"abcdefgh",
			"action-0",
		],
		[
			makeLinearWorkspace({ "MP-1": { state: "s-todo", comments: ["one"] } }),
			"MP-1",
			"comment-0",
		],
	];
	for (const [ws, ticket, id] of examples) {
		const index = decode(await output(ws, ticket, "--toon")) as {
			comments: { id: string }[];
		};
		expect(index.comments.map((c) => c.id)).toEqual([id]);
		expect(await output(ws, ticket, "--show", id)).toEndWith("\none");
	}
});

test("local UUID and chronological ordering do not depend on id order", async () => {
	const ws = await makeLocalWorkspace();
	expect(
		(await runLocal(ws, "../bin/cli.ts", ["create", "-t", "Read this"]))
			.exitCode,
	).toBe(0);
	for (const text of ["older", "newer"])
		expect(
			(await runLocal(ws, "../bin/cli.ts", ["comment", "MP-1", "-m", text]))
				.exitCode,
		).toBe(0);
	const { comments } = readLocalIssue<{ comments: { id: string }[] }>(
		ws,
		"MP-1",
	);
	const index = decode(await output(ws, "MP-1", "--toon")) as {
		comments: { id: string }[];
	};
	expect(index.comments.map((c) => c.id)).toEqual(
		comments.map((c) => c.id).reverse(),
	);
	expect(await output(ws, "MP-1", "--show", comments[0].id)).toEndWith(
		"\nolder",
	);
});

test("empty index; missing ticket, cursor or comment are not_found; invalid requests are usage errors", async () => {
	const ws = makeGitHubWorkspace({ "3": {} });
	expect(decode(await output(ws, "3", "--toon"))).toEqual({
		ticket: "SKALD-3",
		comments: [],
	});
	for (const args of [
		["4"],
		["3", "--before", "bad"],
		["3", "--show", "last"],
		["3", "--show", "88"],
		["3", "--show", "last~21"],
	]) {
		expect((await cli(ws, ...args)).exitCode).toBe(EXIT_CODES.not_found);
	}
	for (const args of [
		[],
		["3", "-n", "0"],
		["3", "-n", "1.5"],
		["3", "--show", "last~oops"],
		["3", "--show", "last", "--before", "id"],
		["3", "--show", "last", "-n", "1"],
	]) {
		const r = await cli(ws, ...args);
		expect(r.exitCode).toBe(EXIT_CODES.usage);
		expect(r.requests).toHaveLength(0);
	}
	expect(takesLease("comments", ["3"])).toBe(false);
});
