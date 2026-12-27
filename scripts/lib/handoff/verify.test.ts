import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { makeGitRemote } from "../../test-support/git-remote.js";
import {
	HandoffRefusal,
	verifyAncestor,
	verifyHead,
	verifyOrder,
	verifyPullRequest,
	verifyTests,
} from "./verify.js";

const repo = makeGitRemote();
const { checkout, branch } = repo;

test("the head is origin/<branch> after a fetch, a short sha naming it too", () => {
	expect(verifyHead(branch, repo.pushed, checkout)).toBe(repo.pushed);
	expect(verifyHead(branch, repo.pushed.slice(0, 10), checkout)).toBe(
		repo.pushed,
	);
});

test("a head origin does not hold, or a branch origin lacks, is refused", () => {
	expect(() => verifyHead(branch, repo.local, checkout)).toThrow(
		/is not origin\/feat\/x/,
	);
	expect(() => verifyHead("feat/none", repo.pushed, checkout)).toThrow(
		/cannot fetch feat\/none/,
	);
	expect(() => verifyHead(branch, "zzz", checkout)).toThrow(HandoffRefusal);
	expect(() => verifyHead(branch, "deadbeef", checkout)).toThrow(
		/not a commit in this checkout/,
	);
});

test("a reviewed head or a test commit is the head or its ancestor", () => {
	expect(
		verifyAncestor(repo.first, repo.pushed, "--reviewed-head", checkout),
	).toBe(repo.first);
	expect(() =>
		verifyAncestor(repo.other, repo.pushed, "--reviewed-head", checkout),
	).toThrow(/is not on the branch/);
	expect(() =>
		verifyAncestor(repo.local, repo.pushed, "--reviewed-head", checkout),
	).toThrow(/is not on the branch/);
	expect(
		verifyTests(
			[{ command: "bun test", sha: repo.pushed, result: "pass" }],
			repo.pushed,
			checkout,
		),
	).toEqual([{ command: "bun test", sha: repo.pushed, result: "pass" }]);
	expect(() =>
		verifyTests(
			[{ command: "bun test", sha: repo.pushed, result: "green" }],
			repo.pushed,
			checkout,
		),
	).toThrow(/give pass or fail/);
	expect(() =>
		verifyTests(
			[{ command: "bun test", sha: repo.other, result: "pass" }],
			repo.pushed,
			checkout,
		),
	).toThrow(/is not on the branch/);
});

test("the PR is open on the branch; the order is here and holds the ticket", () => {
	expect(
		verifyPullRequest(5, branch, { open: true, branch, sameRepo: true }),
	).toBe(5);
	expect(() =>
		verifyPullRequest(5, branch, { open: true, branch, sameRepo: false }),
	).toThrow(/comes from another repository/);
	expect(() => verifyPullRequest(5, branch, null)).toThrow(
		/not a pull request/,
	);
	expect(() =>
		verifyPullRequest(5, branch, { open: false, branch, sameRepo: true }),
	).toThrow(/not open/);
	expect(() =>
		verifyPullRequest(5, branch, {
			open: true,
			branch: "other",
			sameRepo: true,
		}),
	).toThrow(/pull request of other/);
	const order = {
		id: "skald/2026-11-30-a",
		tickets: [{ id: "SKALD-3", state: "in-progress" }],
	};
	expect(verifyOrder(order.id, "SKALD-3", order)).toBe(order.id);
	expect(() => verifyOrder(order.id, "SKALD-4", order)).toThrow(
		/does not hold/,
	);
	expect(() => verifyOrder(order.id, "SKALD-3", null)).toThrow(
		/not a work order/,
	);
	expect(() =>
		verifyOrder(order.id, "SKALD-3", {
			...order,
			tickets: [{ id: "SKALD-3", state: "dropped" }],
		}),
	).toThrow(/does not hold/);
});

test("a failed fetch does not print the credential in origin's URL (R2-F001)", async () => {
	// git names the user of a URL it cannot get a password for: with a
	// token-only remote that is the token
	process.env.GIT_TERMINAL_PROMPT = "0";
	const server = Bun.spawn(
		[
			"bun",
			"-e",
			`const s = Bun.serve({ port: 0, fetch: () => new Response("", { status: 401, headers: { "www-authenticate": "Basic realm=x" } }) });
			console.log(s.port);`,
		],
		{ stdout: "pipe" },
	);
	try {
		const { value } = await server.stdout.getReader().read();
		const port = new TextDecoder().decode(value).trim();
		const { checkout } = makeGitRemote();
		const git = (...args: string[]) =>
			execFileSync("git", args, { cwd: checkout });
		git(
			"remote",
			"set-url",
			"origin",
			`http://FAKE-TOKEN@127.0.0.1:${port}/a/b.git`,
		);
		git("config", "credential.helper", "");
		git("config", "core.askPass", "");
		let message = "";
		try {
			verifyHead(branch, repo.pushed, checkout);
		} catch (error) {
			message = (error as Error).message;
		}
		expect(message).toContain("cannot fetch");
		expect(message).not.toContain("FAKE-TOKEN");
	} finally {
		server.kill();
		delete process.env.GIT_TERMINAL_PROMPT;
	}
});
