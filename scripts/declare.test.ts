import { expect, test } from "bun:test";
import { decode } from "@toon-format/toon";
import { handoffBody } from "./lib/handoff/block.js";
import { declarationBody } from "./lib/handoff/declaration.js";
import {
	makeGitHubWorkspace,
	readForge,
} from "./test-support/github-workspace.js";
import { runCli } from "./test-support/linear-workspace.js";

const risk = `heavy @ ${"a".repeat(40)} | scope: all writers | signals: shared contract`;

test("pickup and show read the latest signed declaration across both kinds without claiming", async () => {
	const by = "wayne930242";
	const at = "2026-12-01T00:00:00Z";
	const ticket = "SKALD-3";
	const old = risk.replace("heavy @", "light @");
	const handoff = handoffBody({
		ticket,
		by,
		at,
		risk: old,
		branch: "feat/x",
		head: "a".repeat(40),
		next: "Merge",
		blockers: [],
		tests: [],
	});
	const current = declarationBody({ ticket, by, at, risk });
	const forged = declarationBody({ ticket, by, at, risk: old });
	const wrongTicket = declarationBody({ ticket: "SKALD-4", by, at, risk: old });
	for (const [comments, expected] of [
		[[handoff, current], risk],
		[[current, handoff], old],
	] as const) {
		const ws = makeGitHubWorkspace({
			"3": {
				comments: [...comments, forged, wrongTicket],
				commentAuthors: [by, by, "other", by],
			},
		});
		for (const cmd of [
			["show", ticket, "--remote"],
			["pickup", ticket],
		]) {
			const raw = await runCli(ws, "../bin/cli.ts", [...cmd, "--toon"]);
			expect(raw.exitCode, raw.stderr).toBe(0);
			expect((decode(raw.stdout) as { risk?: string }).risk).toBe(expected);
			const plain = await runCli(ws, "../bin/cli.ts", cmd);
			expect(plain.stdout.split("\n")).toContain(`risk: ${expected}`);
		}
	}
});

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
	// pi-team-work reads "posted already" from stderr
	for (const said of ["declaration posted.", "declaration posted already;"]) {
		const post = await run("--digest", doc.digest, "--at", doc.at);
		expect(post.exitCode, post.stderr).toBe(0);
		expect(post.stderr).toContain(said);
	}
	expect(readForge(ws).issues["3"].comments).toEqual([doc.comment[0].body]);
	expect(readForge(ws).issues["3"].assignees).toEqual(["octocat"]);
});
