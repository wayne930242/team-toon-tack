import { expect, test } from "bun:test";
import { decode } from "@toon-format/toon";
import {
	makeGitHubWorkspace,
	readForge,
} from "./test-support/github-workspace.js";
import { runCli } from "./test-support/linear-workspace.js";

const risk = `heavy @ ${"a".repeat(40)} | scope: all writers | signals: shared contract`;

test("declare requires a matching preview, posts that body once, and never releases the claim", async () => {
	const ws = makeGitHubWorkspace({ "3": { assignees: ["octocat"] } });
	const run = (...args: string[]) =>
		runCli(ws, "../bin/cli.ts", [
			"declare",
			"SKALD-3",
			"--risk",
			risk,
			...args,
		]);
	const none = await run();
	expect(none.stderr).toContain("--dry-run");
	const preview = await run("--dry-run", "--toon");
	expect(preview.exitCode, preview.stderr).toBe(0);
	const doc = decode(preview.stdout) as {
		digest: string;
		at: string;
		comment: { body: string }[];
	};
	expect(doc.comment[0].body).toContain(risk);
	expect((await run("--digest", "wrong", "--at", doc.at)).exitCode).not.toBe(0);
	expect(readForge(ws).issues["3"].comments ?? []).toEqual([]);
	for (let i = 0; i < 2; i++) {
		const post = await run("--digest", doc.digest, "--at", doc.at);
		expect(post.exitCode, post.stderr).toBe(0);
	}
	expect(readForge(ws).issues["3"].comments).toEqual([doc.comment[0].body]);
	expect(readForge(ws).issues["3"].assignees).toEqual(["octocat"]);
});
