import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import path from "node:path";
import {
	makeLinearWorkspace,
	runCli,
} from "./test-support/linear-workspace.js";

import { makeTrelloWorkspace } from "./test-support/trello-workspace.js";

test("init resolve masks flag credentials echoed by Trello", async () => {
	const ws = makeTrelloWorkspace({});
	for (const name of ["config.toon", "local.toon", "cycle.toon"])
		rmSync(path.join(ws.dir, name), { force: true });
	const token = "flag-token-98765";
	const key = "flag-key-98765";
	const run = await runCli(
		ws,
		cli,
		[
			"init",
			"--source",
			"trello",
			"--team-id=board-1",
			"--user-id=me",
			"--trello-key",
			key,
			"--trello-token",
			token,
			"--resolve",
			"--json",
		],
		{ MOCK_TRELLO_ECHO: "1", MOCK_TRELLO_MEMBER: "1" },
		undefined,
		ws.dir,
	);
	expect(run.exitCode, run.stderr).toBe(0);
	for (const value of [token, key, Buffer.from(token).toString("base64")])
		expect(run.stdout + run.stderr).not.toContain(value);
	expect(run.stdout).toContain("echo [redacted] [redacted]");
});

const cli = "../bin/cli.ts";
test("show masks the OAuth client's echoed form body", async () => {
	const ws = makeLinearWorkspace({});
	ws.preload = path.join(import.meta.dir, "test-support/oauth-echo.ts");
	const run = await runCli(ws, cli, ["show", "MP-1", "--remote", "--json"], {
		LINEAR_API_KEY: "",
		LINEAR_ACCESS_TOKEN: "",
		LINEAR_CLIENT_ID: "fixture-id",
		LINEAR_CLIENT_SECRET: "a test ~!() secret",
		LINEAR_OAUTH_TOKEN_CACHE: path.join(ws.dir, "oauth.json"),
		MOCK_ECHO_FORM: "1",
	});
	expect(run.exitCode).not.toBe(0);
	expect(run.stdout + run.stderr).not.toContain("a+test+%7E%21%28%29+secret");
	expect(run.stdout).toContain("client_secret=[redacted]");
});

test("show masks the refreshed token echoed by Linear", async () => {
	const ws = makeLinearWorkspace({});
	ws.preload = path.join(import.meta.dir, "test-support/oauth-echo.ts");
	const run = await runCli(ws, cli, ["show", "MP-1", "--remote", "--json"], {
		LINEAR_API_KEY: "",
		LINEAR_ACCESS_TOKEN: "",
		LINEAR_CLIENT_ID: "fixture-id",
		LINEAR_CLIENT_SECRET: "fixture-secret",
		LINEAR_OAUTH_TOKEN_CACHE: path.join(ws.dir, "oauth.json"),
	});
	expect(run.exitCode).not.toBe(0);
	expect(run.stdout + run.stderr).not.toContain("fixture-refreshed-token");
	expect(run.stdout).toContain("retry echoed [redacted]");
});
