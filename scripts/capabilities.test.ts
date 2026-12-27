/**
 * `ttt capabilities [--toon]`: what this ttt and the workspace's source can
 * do, read offline from the install and config.toon, taking no lease. The
 * --toon shape is what pi-team-work checks; this pins it.
 */
import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decode } from "@toon-format/toon";
import { takesLease } from "./lib/command-entry.js";
import { makeGitHubWorkspace } from "./test-support/github-workspace.js";
import { runCli } from "./test-support/linear-workspace.js";

const { version } = JSON.parse(
	readFileSync(path.join(import.meta.dir, "..", "package.json"), "utf8"),
);

const FORGE_OFF = {
	cycles: false,
	parents: true,
	creatorFilter: false,
	completionModes: false,
	fullReadBack: false,
	createNeedsCycleData: false,
	appActor: false,
	localBoard: false,
	handsOutUnassigned: false,
	priorities: false,
	multiAssignee: true,
	linearConfig: false,
	textSearch: true,
	pullDescriptions: true,
};

test("ttt capabilities --toon names the version, features, sources, and the workspace's source", async () => {
	const ws = makeGitHubWorkspace(
		{},
		{ labels: { in_progress: "status: in progress" } },
	);
	const run = await runCli(ws, "capabilities.ts", ["--toon"]);
	expect(run.exitCode, run.stderr).toBe(0);
	expect(run.requests).toEqual([]);
	expect(decode(run.stdout)).toEqual({
		ttt: version,
		features: [
			"capabilities",
			"show-toon",
			"comment-file",
			"comment-read",
			"attachments",
			"handoff",
			"json",
			"risk-declaration",
			"work-store",
			"create-item",
			"list-fields",
			"source-search",
			"done-list",
			"strict-labels",
			"quick-action-guard",
		],
		sources: ["linear", "trello", "local", "github", "gitlab"],
		workspace: {
			source: "github",
			name: "GitHub",
			project: "wayne930242/skald",
			key: "SKALD",
			auth: "cli",
			capabilities: {
				...FORGE_OFF,
				claims: true,
				reviews: false,
				cancels: true,
			},
		},
	});
});

test("ttt capabilities --toon outside a workspace says so with workspace null", async () => {
	const ws = makeGitHubWorkspace({});
	const empty = mkdtempSync(path.join(tmpdir(), "ttt-no-workspace-"));
	const run = await runCli(
		ws,
		"capabilities.ts",
		["--toon"],
		{ TOON_DIR: path.join(empty, ".ttt") },
		undefined,
		empty,
	);
	expect(run.exitCode, run.stderr).toBe(0);
	const out = decode(run.stdout) as Record<string, unknown>;
	expect(out.ttt).toBe(version);
	expect(out.workspace).toBeNull();
});

test("ttt capabilities prints the same facts as text", async () => {
	const ws = makeGitHubWorkspace({});
	const run = await runCli(ws, "capabilities.ts", []);
	expect(run.exitCode, run.stderr).toBe(0);
	expect(run.stdout).toContain(`team-toon-tack v${version}`);
	expect(run.stdout).toContain("Source: GitHub (wayne930242/skald, auth cli)");
	expect(run.stdout).toContain("claims: no");
});

test("ttt capabilities takes no lease", () => {
	expect(takesLease("capabilities", [])).toBe(false);
	expect(takesLease("capabilities", ["--toon"])).toBe(false);
});
