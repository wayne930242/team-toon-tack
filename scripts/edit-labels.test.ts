/**
 * `ttt edit --strict-labels`: `-l` replaces a ticket's labels, so a name
 * that cannot be resolved must refuse the edit instead of being dropped
 * from the set. Without the switch the edit warns and skips, as before.
 */
import { expect, test } from "bun:test";
import { EXIT_CODES } from "./lib/machine/index.js";
import {
	editForge,
	makeGitHubWorkspace,
	readForge,
} from "./test-support/github-workspace.js";
import { runCli } from "./test-support/linear-workspace.js";

const workspace = () => makeGitHubWorkspace({ "1": { labels: ["bug"] } });

test("an unknown label changes nothing", async () => {
	const ws = workspace();
	const run = await runCli(ws, "edit.ts", [
		"1",
		"-t",
		"New",
		"-l",
		"bug,nope",
		"--strict-labels",
	]);
	expect(run.exitCode).toBe(EXIT_CODES.not_found);
	expect(run.stderr).toContain(
		'label "nope" is not in config or in the source',
	);
	expect(run.stderr).toContain("Nothing changed.");
	const issue = readForge(ws).issues["1"];
	expect([issue.title, issue.labels]).toEqual([undefined, ["bug"]]);
});

test("a label the config lacks but the source has is set", async () => {
	const ws = workspace();
	editForge(ws, (state) => state.labels?.push("docs"));
	const run = await runCli(ws, "edit.ts", [
		"1",
		"-l",
		"docs",
		"--strict-labels",
	]);
	expect(run.exitCode, run.stderr).toBe(0);
	expect(readForge(ws).issues["1"].labels).toEqual(["docs"]);
});

test("an empty -l clears the labels", async () => {
	const ws = workspace();
	const run = await runCli(ws, "edit.ts", ["1", "-l", "", "--strict-labels"]);
	expect(run.exitCode, run.stderr).toBe(0);
	expect(readForge(ws).issues["1"].labels).toEqual([]);
});

test("--json names the ticket by the title it had before the edit", async () => {
	const ws = makeGitHubWorkspace({ "1": { title: "Old title" } });
	const run = await runCli(ws, "../bin/cli.ts", [
		...["edit", "1", "-t", "New", "--no-interactive", "--json"],
	]);
	const { data } = JSON.parse(run.stdout);
	expect([data.id, data.title]).toEqual(["SKALD-1", "Old title"]);
	expect(readForge(ws).issues["1"].title).toBe("New");
});
