import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { decode } from "@toon-format/toon";
import type { ForgeFixture, ForgeRequest } from "./forge-source.cases.js";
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
		expect(refused.exitCode).toBe(1);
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
		const canceled = await run(["bind", "canceled", "bug"], ws);
		expect(canceled.exitCode, canceled.stderr).toBe(
			fx.provider === "github" ? 1 : 0,
		);
		if (fx.provider === "gitlab")
			expect(
				(decode(readFileSync(file, "utf8")) as unknown as Config).source?.gitlab
					?.labels?.canceled,
			).toBe("bug");
	});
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
				expect(result.exitCode).toBe(1);
				expect(result.stderr).toContain("GitHub and GitLab");
				expect(result.requests).toEqual([]);
			});
}
