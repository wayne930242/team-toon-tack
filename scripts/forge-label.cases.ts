import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { decode } from "@toon-format/toon";
import type { ForgeFixture, ForgeRequest } from "./forge-source.cases.js";
import { EXIT_CODES } from "./lib/machine/index.js";
import { runCli } from "./test-support/linear-workspace.js";
import type { Config } from "./utils.js";

export function forgeLabelCases(fx: ForgeFixture) {
	const run = (args: string[], ws = fx.workspace({})) =>
		runCli(ws, "../bin/cli.ts", ["label", ...args]);
	test(`${fx.name}: ttt label list --json returns names, colors and descriptions`, async () => {
		const listed = await run(["list", "--json"]);
		expect(listed.exitCode, listed.stderr).toBe(0);
		expect(JSON.parse(listed.stdout)).toContainEqual({
			name: "bug",
			color: "#ededed",
			description: "",
		});
	});
	test(`${fx.name}: ttt label create and edit change the remote metadata and preserve the workspace mapping on rename`, async () => {
		const ws = fx.workspace({});
		const name = "待辦 / QA";
		const create = await run(
			["create", name, "--color", "a0b1c2", "--description", "initial"],
			ws,
		);
		expect(create.exitCode, create.stderr).toBe(0);
		const bound = await run(["bind", "in_progress", name], ws);
		expect(bound.exitCode, bound.stderr).toBe(0);
		const edit = await run(
			[
				"edit",
				name,
				"--name",
				"Reviewed",
				"--color",
				"#123456",
				"--description",
				"after edit",
			],
			ws,
		);
		expect(edit.exitCode, edit.stderr).toBe(0);
		const list = await run(["list", "--json"], ws);
		expect(JSON.parse(list.stdout)).toContainEqual({
			name: "Reviewed",
			color: "#123456",
			description: "after edit",
		});
		const config = decode(
			readFileSync(path.join(ws.dir, "config.toon"), "utf8"),
		) as unknown as Config;
		expect(config.source?.[fx.provider]?.labels?.in_progress).toBe("Reviewed");
		expect(config.status_transitions?.in_progress).toBe("Reviewed");
	});
	test(`${fx.name}: ttt label bind checks remote existence without creating, and updates only the workspace`, async () => {
		const ws = fx.workspace({});
		const file = path.join(ws.dir, "config.toon");
		const before = readFileSync(file, "utf8");
		const refused = await run(["bind", "in-review", "absent"], ws);
		expect(refused.exitCode).toBe(EXIT_CODES.not_found);
		expect(refused.stderr).toContain("absent");
		expect(readFileSync(file, "utf8")).toBe(before);
		const ok = await run(["bind", "in-review", "BUG"], ws);
		expect(ok.exitCode, ok.stderr).toBe(0);
		expect(
			(ok.requests as ForgeRequest[]).every((r) => r.method === "GET"),
		).toBe(true);
		const after = decode(readFileSync(file, "utf8")) as unknown as Config;
		expect(after.source?.[fx.provider]?.labels?.in_review).toBe("bug");
		expect(after.status_transitions?.testing).toBe("bug");
		const canceled = await run(["bind", "canceled", fx.mapped.in_progress], ws);
		expect(canceled.exitCode, canceled.stderr).toBe(
			fx.provider === "github" ? EXIT_CODES.refused : 0,
		);
		if (fx.provider === "gitlab")
			expect(
				(decode(readFileSync(file, "utf8")) as unknown as Config).source?.gitlab
					?.labels?.canceled,
			).toBe(fx.mapped.in_progress);
	});
	const pairs = [
		["in-progress", "in-review"],
		...(fx.provider === "gitlab"
			? [
					["in-progress", "canceled"],
					["in-review", "canceled"],
				]
			: []),
	];
	for (const [left, right] of pairs) {
		test(`${fx.name}: distinct role labels: init refuses ${left}/${right} before any write`, async () => {
			const ws = fx.workspace({});
			const file = path.join(ws.dir, "config.toon");
			const before = readFileSync(file, "utf8");
			const name = right === "canceled" ? "bug" : "Missing";
			const result = await runCli(
				ws,
				"init.ts",
				[
					...fx.initArgs,
					"--force",
					"--create-labels",
					`--${left}-label`,
					name,
					`--${right}-label`,
					name.toUpperCase(),
					"--json",
				],
				{},
				undefined,
				ws.dir,
			);
			expect(result.exitCode).toBe(EXIT_CODES.usage);
			for (const role of [left, right]) expect(result.stderr).toContain(role);
			expect(
				(result.requests as ForgeRequest[]).every((r) => r.method === "GET"),
			).toBe(true);
			expect(readFileSync(file, "utf8")).toBe(before);
		});
		test(`${fx.name}: distinct role labels: bind refuses ${left}/${right} without changing config`, async () => {
			const ws = fx.workspace(
				{},
				{ labels: { [left.replace("-", "_")]: "bug" } },
			);
			const file = path.join(ws.dir, "config.toon");
			const before = readFileSync(file, "utf8");
			const result = await run(["bind", right, "BUG"], ws);
			expect(result.exitCode).toBe(1);
			for (const role of [left, right]) expect(result.stderr).toContain(role);
			expect(
				(result.requests as ForgeRequest[]).every((r) => r.method === "GET"),
			).toBe(true);
			expect(readFileSync(file, "utf8")).toBe(before);
		});
	}
	test(`${fx.name}: ttt label uses workspace token auth without calling a logged-out CLI`, async () => {
		const ws = fx.workspace({});
		writeFileSync(
			path.join(ws.dir, "local.toon"),
			"auth: token\ntoken_env: TTT_TEST_TOKEN\n",
		);
		const env = {
			TTT_TEST_TOKEN: "test-only",
			MOCK_FORGE_TOKEN_API: "1",
			...fx.loggedOut,
		};
		for (const args of [
			["create", "Token QA"],
			["edit", "Token QA", "--description", "changed"],
			["bind", "in_review", "Token QA"],
			["list", "--json"],
		]) {
			const result = await runCli(ws, "../bin/cli.ts", ["label", ...args], env);
			expect(result.exitCode, result.stderr).toBe(0);
			if (args[0] === "list")
				expect(JSON.parse(result.stdout)).toContainEqual({
					name: "Token QA",
					color: "#ededed",
					description: "changed",
				});
		}
	});
	if (fx.provider === "github")
		for (const type of ["local", "linear", "trello"])
			test(`ttt label refuses ${type}`, async () => {
				const ws = fx.workspace({});
				writeFileSync(
					path.join(ws.dir, "config.toon"),
					`source:\n  type: ${type}\n`,
				);
				const result = await run(["list"], ws);
				expect(result.exitCode).toBe(EXIT_CODES.refused);
				expect(result.stderr).toContain("GitHub and GitLab");
				expect(result.requests).toEqual([]);
			});
}
