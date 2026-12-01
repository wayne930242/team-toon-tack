import { expect, test } from "bun:test";
import path from "node:path";
import {
	makeLinearWorkspace,
	runCli,
} from "./test-support/linear-workspace.js";

const cli = "../bin/cli.ts";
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
