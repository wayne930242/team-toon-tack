/**
 * `ttt comment --file <path|->`: the body comes from a file or stdin as
 * bytes, kept exactly (newlines, fences, non-ASCII), so a program can post
 * text no shell quoting would carry.
 */
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { EXIT_CODES } from "./lib/machine/index.js";
import {
	makeGitHubWorkspace,
	readForge,
} from "./test-support/github-workspace.js";
import { runCli } from "./test-support/linear-workspace.js";

const BODY =
	'交接：下一步是合併\n\n```toon ttt-handoff\nticket: SKALD-3\nnext: "merge: after review"\n```\n';

function lastComment(ws: ReturnType<typeof makeGitHubWorkspace>): unknown {
	const comments = readForge(ws).issues["3"].comments;
	return Array.isArray(comments) ? comments.at(-1) : undefined;
}

test("ttt comment --file posts the file's text exactly", async () => {
	const ws = makeGitHubWorkspace({ "3": {} });
	const file = path.join(ws.dir, "body.md");
	writeFileSync(file, BODY);
	const run = await runCli(ws, "comment.ts", ["SKALD-3", "--file", file]);
	expect(run.exitCode, run.stderr).toBe(0);
	expect(lastComment(ws)).toBe(BODY);
});

test("ttt comment --file - reads the body from stdin", async () => {
	const ws = makeGitHubWorkspace({ "3": {} });
	const run = await runCli(
		ws,
		"comment.ts",
		["SKALD-3", "--file", "-"],
		{},
		BODY,
	);
	expect(run.exitCode, run.stderr).toBe(0);
	expect(lastComment(ws)).toBe(BODY);
});

test("ttt comment refuses -m with --file, an empty body, and a missing file, posting nothing", async () => {
	const ws = makeGitHubWorkspace({ "3": {} });
	const file = path.join(ws.dir, "empty.md");
	writeFileSync(file, "  \n");
	const both = await runCli(ws, "comment.ts", [
		"SKALD-3",
		"-m",
		"x",
		"--file",
		file,
	]);
	expect(both.exitCode).toBe(EXIT_CODES.usage);
	expect(both.stderr).toContain("-m or --file, not both");
	const empty = await runCli(ws, "comment.ts", ["SKALD-3", "--file", file]);
	expect(empty.exitCode).toBe(EXIT_CODES.usage);
	expect(empty.stderr).toContain("is empty");
	const missing = await runCli(ws, "comment.ts", [
		"SKALD-3",
		"--file",
		path.join(ws.dir, "nope.md"),
	]);
	expect(missing.exitCode).toBe(EXIT_CODES.not_found);
	expect(missing.stderr).toContain("cannot read");
	expect(
		[...both.requests, ...empty.requests, ...missing.requests].filter(
			(r) => r.method !== "GET",
		),
	).toEqual([]);
});

test("ttt comment --json names the ticket it posted to by title", async () => {
	const ws = makeGitHubWorkspace({ "3": { title: "Map marker" } });
	const run = await runCli(ws, "../bin/cli.ts", [
		...["comment", "3", "-m", "x", "--json"],
	]);
	const { data } = JSON.parse(run.stdout);
	expect([data.id, data.title]).toEqual(["SKALD-3", "Map marker"]);
});
