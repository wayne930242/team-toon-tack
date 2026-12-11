import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openStore } from "@weihung1017/work-store";
import { makeGitHubWorkspace } from "../../test-support/github-workspace.js";
import {
	makeLinearWorkspace,
	runCli,
} from "../../test-support/linear-workspace.js";
import type { Config } from "../../utils.js";
import { storeDir } from "../personal-paths.js";
import { bindingFor, bindStore } from "./binding.js";
import { boardStore } from "./store.js";

const base: Config = { teams: {}, users: {} };

describe("the store's binding from the workspace", () => {
	test("a Linear workspace binds its team and every QA team, as targets and remote keys", () => {
		expect(
			bindingFor({ ...base, source: { type: "linear" } }, {}, ["MP", "QA"]),
		).toEqual({
			binding: { source: "linear", targets: ["MP", "QA"] },
			remoteKeys: ["MP", "QA"],
		});
		// Without the keys Linear gives, nothing is known yet
		expect(bindingFor({ ...base, source: { type: "linear" } }, {})).toBe(
			undefined,
		);
	});

	test("a forge binds its repo or host/project; Trello its boards; a local board nothing", () => {
		expect(
			bindingFor(
				{ ...base, source: { type: "github", github: { repo: "o/skald" } } },
				{},
			),
		).toEqual({
			binding: { source: "github", targets: ["o/skald"] },
			remoteKeys: ["SKALD"],
		});
		expect(
			bindingFor(
				{
					...base,
					source: {
						type: "gitlab",
						gitlab: {
							host: "git.example.com",
							project: "g/sub/app",
							key: "APP",
						},
					},
				},
				{},
			),
		).toEqual({
			binding: { source: "gitlab", targets: ["git.example.com/g/sub/app"] },
			remoteKeys: ["APP"],
		});
		expect(
			bindingFor(
				{
					...base,
					source: { type: "trello" },
					teams: {
						dev: { id: "b1", name: "Dev" },
						qa: { id: "b2", name: "QA" },
					},
				},
				{ team: "dev", qa_pm_teams: [{ team: "qa", testing_status: "Test" }] },
			),
		).toEqual({
			binding: { source: "trello", targets: ["b1", "b2"] },
			remoteKeys: [],
		});
		expect(bindingFor({ ...base, source: { type: "local" } }, {})).toEqual({
			remoteKeys: [],
		});
	});

	test("bindStore writes only a change, and moves a prefix equal to a remote key to L", async () => {
		const project = mkdtempSync(path.join(tmpdir(), "ttt-bind-"));
		const dir = path.join(project, ".ttt");
		mkdirSync(dir);
		const bs = boardStore(dir);
		await bs.store.init({ root: project, prefix: "MP" });
		const old = await bs.store.create("ttt", {
			local: { state: "open", title: "Local one" },
		});
		expect(old.alias).toBe("MP-1");
		const lines: string[] = [];
		const want = {
			binding: { source: "linear" as const, targets: ["MP"] },
			remoteKeys: ["MP"],
		};

		const info = await bindStore(bs, want, (l) => lines.push(l));

		expect(info).toMatchObject({
			prefix: "L",
			remoteKeys: ["MP"],
			binding: want.binding,
		});
		expect(lines.join("\n")).toContain("local:<id>");
		// The record takes the counter's next id under the new prefix; its old
		// one is a former alias
		expect(await bs.store.get(old.uid)).toMatchObject({
			alias: "L-2",
			aliases: ["MP-1"],
		});
		const stamp = (await bs.store.info())?.remoteKeys;
		await bindStore(bs, want, (l) => lines.push(l));
		expect((await bs.store.info())?.remoteKeys).toEqual(stamp);
		expect(lines).toHaveLength(1);
	});
});

describe("an interrupted renumbering", () => {
	test("the next bindStore finishes it from the pending marker, offered records included", async () => {
		const project = mkdtempSync(path.join(tmpdir(), "ttt-bind-"));
		const dir = path.join(project, ".ttt");
		mkdirSync(dir);
		const bs = boardStore(dir);
		await bs.store.init({ root: project, prefix: "MP" });
		const offered = await bs.store.create("pool", {
			local: { state: "open", title: "Offered", reach: "offered" },
		});
		// A run switched the prefix and stopped before renumbering
		await bs.store.updateExt("ttt", (old) => ({
			...(old ?? {}),
			realias: "L",
		}));
		await bs.store.setPrefix("L");
		const want = {
			binding: { source: "linear" as const, targets: ["MP"] },
			remoteKeys: ["MP"],
		};

		await bindStore(bs, want, () => {});

		const after = openStore(storeDir(dir)).get(offered.uid, { reach: true });
		expect(after?.alias).toMatch(/^L-\d+$/);
		expect(after?.aliases).toEqual(["MP-1"]);
		expect((await bs.info())?.ext.ttt).not.toHaveProperty("realias");
	});
});

describe("commands bind the store", () => {
	test("ttt sync on Linear binds the team's key", async () => {
		const ws = makeLinearWorkspace({});
		const run = await runCli(ws, "sync.ts", []);
		expect(run.exitCode, run.stderr).toBe(0);
		expect(openStore(storeDir(ws.dir)).info()).toMatchObject({
			binding: { source: "linear", targets: ["ENG"] },
			remoteKeys: ["ENG"],
		});
	}, 30_000);

	test("ttt sync on GitHub binds the repo", async () => {
		const ws = makeGitHubWorkspace({});
		const run = await runCli(ws, "sync.ts", []);
		expect(run.exitCode, run.stderr).toBe(0);
		const info = openStore(storeDir(ws.dir)).info();
		expect(info?.binding?.source).toBe("github");
		expect(info?.remoteKeys).toEqual(["SKALD"]);
	}, 30_000);
});
