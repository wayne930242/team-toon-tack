/**
 * GitLab runs a line that starts with a quick action ("/close") instead of
 * posting it, so ttt refuses such text before it writes anything (R2-F005).
 */
import { expect, test } from "bun:test";
import { quickActionRefusal } from "./lib/adapters/forge/quick-actions.js";
import { EXIT_CODES } from "./lib/machine/index.js";
import { readForge } from "./test-support/forge-workspace.js";
import { makeGitHubWorkspace } from "./test-support/github-workspace.js";
import { makeGitLabWorkspace } from "./test-support/gitlab-workspace.js";
import { runCli } from "./test-support/linear-workspace.js";

const NOTE = "Slice 1 is in.\n/close\nThe UI is next.\n";

test("a line that starts with a documented quick action is refused, with the way to write it", () => {
	for (const text of [
		NOTE,
		"/close",
		"/CLOSE",
		"a\r\n/move group/other\r\nb",
		"/assign @x",
		"/estimate_time 1h",
		"/remove_child #3",
		"- a list\n/label ~bug",
		"```\ncode\n```\n/close",
		// Not a fence: older GitLabs read the line, newer ones may not
		"```\n/close",
		"1. item\n   ```\n/close\n   ```",
		"~~~\n```\n~~~\n/close",
		// Names the documentation leaves out
		"/promote",
		"/remove_epic",
		"/spent 1h",
		"/request_changes",
		// The first fence is indented, so the second one closes it
		"  ```\ncode\n```\n/close\n```\nmore\n```",
		// A line with no indent ends the list item, and the fence in it
		"- ```\n  code\n  ```\n\n/close\n\n```\nmore\n```",
	]) {
		expect(quickActionRefusal(text), text).toMatch(
			/quick action.*[Ii]ndent.*backticks or a code fence/,
		);
	}
	expect(quickActionRefusal(NOTE)).toContain(
		'the line that starts with "/close"',
	);
});

test("the same words elsewhere pass", () => {
	for (const text of [
		undefined,
		"Run /close to close it",
		" /close",
		"`/close`",
		"> /close",
		"- /close",
		"/closet is full",
		"/api/v4/projects answers 404",
		"/epic/42 is a path",
		"```\n/close\n```",
		"~~~sh\n/assign @x\n~~~~\nafter",
		"````\n```\n/close\n````",
		" ```\n/close\n```",
		"   ~~~\n/close\n  ~~~",
		"- a list\n\nText after it.\n\n  ```\n/close\n  ```",
		"/quit is a word",
	]) {
		expect(quickActionRefusal(text), String(text)).toBeUndefined();
	}
});

test("GitLab: comment, create, edit and done refuse it before any write", async () => {
	const ws = makeGitLabWorkspace(
		{ "1": { title: "Slice", body: "old" } },
		{ localIds: ["SKALD-1"] },
	);
	const before = readForge(ws).issues;
	const list = JSON.stringify([{ id: "1", message: NOTE }]);
	for (const [script, args, stdin] of [
		["comment.ts", ["1", "--file", "-"], NOTE],
		["create.ts", ["--no-interactive", "--title=t", `--description=${NOTE}`]],
		["edit.ts", ["1", "--title=t", `--description=${NOTE}`]],
		["done-job.ts", ["1", "--from-remote", "-m", NOTE]],
		["done-job.ts", ["--list", "-"], list],
	] as [string, string[], string?][]) {
		const run = await runCli(ws, script, args, {}, stdin);
		expect(run.exitCode, script).toBe(EXIT_CODES.refused);
		expect(run.stdout + run.stderr, script).toContain(
			'"/close" as a quick action',
		);
		expect(readForge(ws).issues, script).toEqual(before);
	}
});

test("GitHub posts the same text as it is", async () => {
	const ws = makeGitHubWorkspace({ "1": { title: "Slice" } });
	const run = await runCli(ws, "comment.ts", ["1", "--file", "-"], {}, NOTE);
	expect(run.exitCode, run.stderr).toBe(0);
	expect(String(readForge(ws).issues["1"].comments)).toContain("/close");
});
