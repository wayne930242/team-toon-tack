import { afterEach, describe, expect, test } from "bun:test";
import { execFile, spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmdirSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";
import { decode, encode } from "@toon-format/toon";
import {
	answerForgejo,
	FIXTURE_TOKEN,
	type Fixture,
} from "./test-support/fake-forgejo.js";
import { makeGitRemote } from "./test-support/git-remote.js";
import { fixtureConfig, fixtureLocal } from "./test-support/personal-home.js";

const repo = path.resolve(import.meta.dir, "..");
const cli = path.join(repo, "bin/cli.ts");
const CLI_TEST_TIMEOUT = 30_000;
const roots: string[] = [];
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
	for (const stop of stops.splice(0)) await stop();
	for (const root of roots.splice(0))
		rmSync(root, { recursive: true, force: true });
});

function setup({ linked = false } = {}) {
	const git = makeGitRemote();
	const root = path.dirname(git.checkout);
	roots.push(root);
	const checkout = linked ? path.join(root, "linked") : git.checkout;
	if (linked) {
		const workingTree = spawnSync(
			"git",
			["worktree", "add", "--detach", checkout, git.local],
			{ cwd: git.checkout, encoding: "utf8" },
		);
		if (workingTree.status !== 0) throw new Error(workingTree.stderr);
	}
	const dir = path.join(checkout, ".ttt");
	mkdirSync(dir);
	const configPath = fixtureConfig(dir);
	const localPath = fixtureLocal(dir);
	mkdirSync(path.dirname(configPath), { recursive: true });
	const state: Fixture = {
		calls: [],
		labels: [{ id: 81, name: "unrelated" }],
		comments: [],
		prSha: git.pushed,
	};
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch: (request) => answerForgejo(request, state),
	});
	stops.push(async () => {
		await server.stop(true);
	});
	const origin = server.url.origin;
	const config = {
		source: {
			type: "forgejo",
			forgejo: {
				host: origin,
				repo: "team/app",
				labels: { in_progress: "doing", in_review: "review" },
			},
		},
		users: { alice: { id: "71", login: "alice" } },
		teams: {},
	};
	writeFileSync(configPath, encode(config));
	writeFileSync(
		localPath,
		encode({ current_user: "alice", status_source: "remote" }),
	);
	function read(): Fixture {
		return state;
	}
	function change(changes: Partial<Fixture>): void {
		Object.assign(state, changes);
	}
	const env = {
		PATH: process.env.PATH,
		TTT_CONFIG_HOME: process.env.TTT_CONFIG_HOME,
		HOME: root,
		GIT_CONFIG_NOSYSTEM: "1",
		FORGEJO_TOKEN: FIXTURE_TOKEN,
		FORGE_TOKEN: "not-forwarded",
		FORGE_TOKEN_127_0_0_1: "not-forwarded",
		GITHUB_TOKEN: "not-forwarded",
	};
	const invoke = (
		args: string[],
		override: NodeJS.ProcessEnv = {},
		launcher = [process.execPath, cli],
	) =>
		new Promise<{
			status: number;
			stdout: string;
			stderr: string;
			error?: Error;
		}>((resolve) => {
			execFile(
				launcher[0],
				[...launcher.slice(1), ...args],
				{
					cwd: checkout,
					env: { ...env, ...override },
					encoding: "utf8",
					timeout: 15_000,
				},
				(error, stdout, stderr) => {
					const status = error?.code;
					resolve({
						status: typeof status === "number" ? status : error ? 1 : 0,
						stdout,
						stderr,
						...(error && typeof status !== "number" ? { error } : {}),
					});
				},
			);
		});
	async function run(args: string[], override: NodeJS.ProcessEnv = {}) {
		const p = await invoke([...args, "--json"], override);
		if (p.error || !p.stdout)
			throw new Error(
				`CLI failed to provide machine output: ${p.error?.message ?? p.stderr}`,
			);
		return {
			status: p.status,
			result: JSON.parse(p.stdout),
			diagnostics: p.stderr + p.stdout,
		};
	}
	return {
		run,
		invoke,
		origin,
		change,
		read,
		config,
		configPath,
		localPath,
		checkout,
		dir,
		root,
		args: [
			"handoff",
			"7",
			"--branch",
			git.branch,
			"--head",
			git.pushed.slice(0, 12),
			"--next",
			"Run integration",
			"--pr",
			"4",
		],
		first: git.first,
		other: git.other,
	};
}

const writes = (fixture: ReturnType<typeof setup>) =>
	fixture.read().calls.filter((c) => c.method !== "GET");

describe("standalone Forgejo over native HTTP", () => {
	test(
		"the documented Node entry works from a checkout with inert Bun startup configuration",
		async () => {
			for (const file of ["README.md", "README.zh-TW.md"]) {
				const readme = readFileSync(path.join(repo, file), "utf8");
				expect(readme.includes("bun run build")).toBe(true);
				expect(readme.includes("node /absolute/ttt/dist/bin/cli.js")).toBe(
					true,
				);
				expect(readme.includes("bun --no-env-file")).toBe(false);
			}
			const f = setup();
			const trusted = path.join(f.root, "trusted-build");
			const built = spawnSync(
				process.execPath,
				["run", "build", "--outDir", path.join(trusted, "dist")],
				{
					cwd: repo,
					env: { PATH: process.env.PATH, HOME: f.root },
					encoding: "utf8",
					timeout: 25_000,
				},
			);
			if (built.status !== 0)
				throw new Error(built.error?.message ?? built.stderr + built.stdout);
			copyFileSync(
				path.join(repo, "package.json"),
				path.join(trusted, "package.json"),
			);
			symlinkSync(
				path.join(repo, "bundled-skills"),
				path.join(trusted, "bundled-skills"),
				"dir",
			);
			symlinkSync(
				path.join(repo, "node_modules"),
				path.join(trusted, "node_modules"),
				"dir",
			);
			// No executable preload exists: this is inert startup config, not a payload.
			writeFileSync(
				path.join(f.checkout, "bunfig.toml"),
				'preload = ["./nonexistent.ts"]\n',
			);
			const result = await f.invoke(["capabilities", "--json"], {}, [
				"node",
				path.join(trusted, "dist/bin/cli.js"),
			]);
			if (result.status !== 0)
				throw new Error(result.error?.message ?? result.stderr);
			expect(JSON.parse(result.stdout).data.workspace.source).toBe("forgejo");
			expect(f.read().calls).toEqual([]);
			const shown = await f.invoke(["show", "7", "--remote", "--json"], {}, [
				"node",
				path.join(trusted, "dist/bin/cli.js"),
			]);
			expect(shown.stderr + shown.stdout).toContain("Standalone ticket");
			expect(shown.status).toBe(0);
			expect(writes(f)).toEqual([]);

			// Use the plain loopback fixture as a deliberately failed TLS endpoint.
			f.config.source.forgejo.host = f.origin.replace("http:", "https:");
			writeFileSync(f.configPath, encode(f.config));
			const debug = await f.invoke(
				["show", "7", "--remote"],
				{
					NODE_DEBUG: "https",
				},
				["node", path.join(trusted, "dist/bin/cli.js")],
			);
			expect(debug.error).toBeUndefined();
			expect(debug.status).not.toBe(0);
			expect(debug.stderr.includes("createConnection")).toBe(true);
			expect((debug.stderr + debug.stdout).includes(FIXTURE_TOKEN)).toBe(false);
		},
		CLI_TEST_TIMEOUT,
	);

	test(
		"private Forgejo config blocks order writes even without a .ttt ancestor or override",
		async () => {
			const f = setup();
			rmdirSync(f.dir); // Empty: fixture config lives outside the checkout.
			const before = [f.configPath, f.localPath].map((file) =>
				readFileSync(file, "utf8"),
			);
			const opened = await f.run(["order", "open", "app/round-a"]);
			expect(opened.status).not.toBe(0);
			expect(opened.diagnostics).toContain(
				"not supported in a standalone Forgejo workspace",
			);
			expect(existsSync(f.dir)).toBe(false); // No order, lease or local config.
			expect(
				[f.configPath, f.localPath].map((file) => readFileSync(file, "utf8")),
			).toEqual(before);
			expect(f.read().calls).toEqual([]);
			expect((await f.run(["show", "7"])).status).toBe(0);
		},
		CLI_TEST_TIMEOUT,
	);

	test(
		"handoff Git fetch and linked-worktree discovery never receive Forge credentials",
		async () => {
			const f = setup({ linked: true });
			const bin = path.join(f.root, "spy-bin");
			const log = path.join(f.root, "git-spy.jsonl");
			const realGit = Bun.which("git");
			if (!realGit) throw new Error("Git is required for the fixture");
			mkdirSync(bin);
			writeFileSync(
				path.join(bin, "git"),
				`#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(log)}, JSON.stringify({
	operation: args[0] === "-C" ? args[2] : args[0],
	forgeCredentialPresent: ["FORGEJO_TOKEN", "FORGE_TOKEN", "FORGE_TOKEN_127_0_0_1"].some((name) => Object.hasOwn(process.env, name)),
	gitMarkerPresent: process.env.GIT_TERMINAL_PROMPT === "0",
}) + "\\n");
const git = spawnSync(${JSON.stringify(realGit)}, args, { stdio: "inherit" });
process.exit(git.status ?? 1);
`,
				{ mode: 0o700 },
			);
			const preview = await f.run(
				[...f.args, "--dry-run", "--tests", `bun test @ ${f.first} = pass`],
				{
					PATH: `${bin}${path.delimiter}${process.env.PATH}`,
					FORGE_TOKEN: "unrelated-fake-token",
					GIT_TERMINAL_PROMPT: "0",
				},
			);
			expect(preview.status).toBe(0);
			const events = readFileSync(log, "utf8")
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line));
			expect(events.map((event) => event.operation)).toEqual(
				expect.arrayContaining([
					"worktree",
					"fetch",
					"rev-parse",
					"merge-base",
				]),
			);
			for (const event of events) {
				expect(event.forgeCredentialPresent).toBe(false);
				expect(event.gitMarkerPresent).toBe(true);
			}
			expect(writes(f)).toEqual([]);
		},
		CLI_TEST_TIMEOUT,
	);

	test(
		"the README's minimal config shows and claims without teams or status_source",
		async () => {
			const f = setup();
			writeFileSync(
				f.configPath,
				encode({
					source: {
						type: "forgejo",
						forgejo: {
							host: f.origin,
							repo: "team/app",
							labels: { in_progress: "doing" },
						},
					},
					users: { alice: { login: "alice" } },
				}),
			);
			writeFileSync(f.localPath, encode({ current_user: "alice" }));
			for (const args of [
				["show", "7", "--remote"],
				["show", "7", "--remote", "--toon"],
			]) {
				const shown = await f.invoke(args);
				if (shown.status !== 0) throw new Error(shown.stderr);
			}
			const claim = await f.run(["claim", "7"]);
			if (claim.status !== 0) throw new Error(claim.diagnostics);
		},
		CLI_TEST_TIMEOUT,
	);

	test(
		"capabilities and qualified show reach Forgejo; claim reads back without any cycle cache",
		async () => {
			const f = setup();
			const caps = await f.run(["capabilities"]);
			expect(caps.result.data.workspace).toMatchObject({
				source: "forgejo",
				project: "team/app",
				capabilities: { claims: true, pullDescriptions: false },
			});
			expect(f.read().calls).toEqual([]);
			const shown = await f.run(
				["show", `${f.origin}/team/app/issues/7`, "--remote"],
				{ PATH: f.root }, // no forge (or any other helper)
			);
			if (shown.status !== 0) throw new Error(shown.diagnostics);
			expect(f.read().calls[0]).toMatchObject({
				method: "GET",
				endpoint: "repos/team/app/issues/7",
			});
			expect(shown.diagnostics).toContain("Standalone ticket");
			const claim = await f.run(["claim", "team/app#7"]);
			expect(claim.status).toBe(0);
			expect(f.read().labels.map((l) => l.name)).toEqual([
				"unrelated",
				"doing",
			]);
			expect(f.read().assignees).toEqual([{ id: 71, login: "alice" }]);
			expect(writes(f).map((c) => c.method)).toEqual(["POST", "PATCH"]);
			expect(f.read().calls.at(-1)).toMatchObject({
				method: "GET",
				endpoint: "repos/team/app/issues/7",
			});
			expect((await f.run(["claim", "7"])).status).toBe(0);
			expect(writes(f)).toHaveLength(2);
			expect(existsSync(path.join(f.dir, "cycle.toon"))).toBe(false);
		},
		CLI_TEST_TIMEOUT,
	);

	test(
		"rejects wrong actor, local-only or order claims, raw comments, and off-target tickets before mutation",
		async () => {
			const f = setup();
			f.change({ actor: "mallory" });
			expect((await f.run(["claim", "7"])).status).not.toBe(0);
			f.change({ actor: "alice", actorId: 99 });
			expect((await f.run(["claim", "7"])).status).not.toBe(0);
			f.change({ actorId: undefined });
			for (const args of [
				["claim", "7", "--order", "auto"],
				["claim", "next"],
				["comment", "7", "raw"],
				["done", "7"],
				["sync"],
				["order", "open"],
				["claim", "other/app#7"],
				["claim", "9007199254740993"],
				[...f.args, "--dry-run", "--release"],
				[...f.args, "--dry-run", "--order", "x"],
				[...f.args, "--dry-run", "--order", ""],
			]) {
				expect((await f.run(args)).status).not.toBe(0);
			}
			writeFileSync(
				f.localPath,
				encode({ current_user: "alice", status_source: "local" }),
			);
			expect((await f.run(["claim", "7"])).status).not.toBe(0);
			writeFileSync(f.localPath, encode({ current_user: "alice" }));
			f.change({ offTarget: true });
			expect((await f.run(["claim", "7"])).status).not.toBe(0);
			expect(writes(f)).toEqual([]);
		},
		CLI_TEST_TIMEOUT,
	);

	test(
		"requires a private, validated origin before any request",
		async () => {
			const f = setup();
			const legacy = path.join(f.dir, "legacy");
			mkdirSync(legacy);
			writeFileSync(path.join(legacy, "config.toon"), encode(f.config));
			expect((await f.run(["show", "7", "--dir", legacy])).status).not.toBe(0);
			const withUser = new URL("https://example.com");
			withUser.username = "fixture";
			for (const host of [
				withUser.href,
				"http://example.com",
				`${f.origin}/path/..`,
				`${f.origin}/?`,
				"https://user@example.com",
			]) {
				const config = {
					...f.config,
					source: {
						...f.config.source,
						forgejo: { ...f.config.source.forgejo, host },
					},
				};
				writeFileSync(f.configPath, encode(config));
				expect((await f.run(["show", "7"])).status).not.toBe(0);
			}
			expect(f.read().calls).toEqual([]);
		},
		CLI_TEST_TIMEOUT,
	);

	test(
		"partial claim refuses and compensates; a parent read-only guard prevents mutation",
		async () => {
			const f = setup();
			const carol = { id: 89, login: "carol" };
			f.change({ dropAssignment: true, assignees: [carol] });
			expect((await f.run(["claim", "7"])).status).not.toBe(0);
			expect(writes(f).map((c) => c.method)).toEqual([
				"POST",
				"PATCH",
				"DELETE",
			]);
			expect(f.read().labels.map((l) => l.name)).toEqual(["unrelated"]);
			expect(f.read().assignees).toEqual([carol]);
			const before = writes(f).length;
			for (const FORGE_READ_ONLY of ["true", "1", "TRUE"]) {
				const env = { FORGE_READ_ONLY };
				expect((await f.run(["show", "7"], env)).status).toBe(0);
				const refused = await f.run(["claim", "7"], env);
				expect(refused.status).not.toBe(0);
				expect(refused.diagnostics).toContain(
					"FORGE_READ_ONLY blocks Forgejo writes",
				);
			}
			const callsBefore = f.read().calls.length;
			const invalid = await f.run(["show", "7"], { FORGE_READ_ONLY: "truE" });
			expect(invalid.status).not.toBe(0);
			expect(f.read().calls).toHaveLength(callsBefore);
			expect(writes(f)).toHaveLength(before);
			expect(f.read().labels.map((l) => l.name)).toEqual(["unrelated"]);
		},
		CLI_TEST_TIMEOUT,
	);

	test.each([
		["label", ["POST", "DELETE"], ["unrelated", "review"]],
		[
			"assignment",
			["POST", "PATCH", "PATCH", "DELETE"],
			["unrelated", "human-added"],
		],
	] as const)(
		"an issue advancing after acknowledged %s refuses and undoes only this claim",
		async (advanceAfter, methods, remainingLabels) => {
			const f = setup();
			const carol = { id: 89, login: "carol" };
			f.change({ advanceAfter, assignees: [carol] });
			const claim = await f.run(["claim", "7"]);
			expect(claim.status).not.toBe(0);
			expect(claim.diagnostics).toContain("Forgejo issue changed during claim");
			expect(writes(f).map((c) => c.method)).toEqual([...methods]);
			expect(f.read().labels.map((l) => l.name)).toEqual([...remainingLabels]);
			expect(f.read().assignees).toEqual([carol]);
			expect(f.read().calls.at(-1)).toMatchObject({
				method: "GET",
				endpoint: "repos/team/app/issues/7",
			});
		},
		CLI_TEST_TIMEOUT,
	);

	test(
		"an actor present after an unconfirmed assignment is not removed",
		async () => {
			const f = setup();
			const carol = { id: 89, login: "carol" };
			const alice = { id: 71, login: "alice" };
			f.change({
				dropAssignment: true,
				assignees: [carol],
				unconfirmedAssignee: alice,
			});
			const claim = await f.run(["claim", "7"]);
			expect(claim.status).not.toBe(0);
			expect(claim.diagnostics).toContain(
				"Forgejo assignment was not confirmed",
			);
			expect(writes(f).map((c) => c.method)).toEqual(["POST", "PATCH"]);
			expect(f.read().assignees).toEqual([carol, alice]);
			expect(f.read().labels.map((l) => l.name)).toEqual([
				"unrelated",
				"doing",
			]);
		},
		CLI_TEST_TIMEOUT,
	);

	test(
		"late human assignment is preserved and keeps the shared label when the claim is taken back",
		async () => {
			const f = setup();
			const carol = { id: 89, login: "carol" };
			const bob = { id: 91, login: "bob" };
			f.change({
				advanceAfter: "assignment",
				assignees: [carol],
				advanceAssignees: [bob],
			});
			const claim = await f.run(["claim", "7"]);
			expect(claim.status).not.toBe(0);
			expect(claim.diagnostics).toContain("Forgejo issue changed during claim");
			expect(writes(f).map((c) => c.method)).toEqual([
				"POST",
				"PATCH",
				"PATCH",
			]);
			expect(f.read().assignees).toEqual([bob]);
			expect(f.read().labels.map((l) => l.name)).toEqual([
				"unrelated",
				"doing",
				"human-added",
			]);
		},
		CLI_TEST_TIMEOUT,
	);

	test(
		"dry preview is nonwriting, refuses stale PR SHA and tampering, then posts exact native body once",
		async () => {
			const f = setup();
			const preview = await f.run([...f.args, "--dry-run"]);
			expect(preview.status).toBe(0);
			const { digest, at, body } = preview.result.data;
			const toon = await f.invoke([...f.args, "--dry-run", "--toon"]);
			expect(toon.status).toBe(0);
			expect(decode(toon.stdout)).toMatchObject({
				comment: [
					{ body: expect.stringContaining(`${f.origin}/team/app/issues/7`) },
				],
			});
			expect(writes(f)).toEqual([]);
			const approve = [...f.args, "--digest", digest, "--at", at];
			f.change({ prSha: f.other });
			expect((await f.run([...f.args, "--dry-run"])).status).not.toBe(0);
			expect((await f.run(approve)).status).not.toBe(0);
			f.change({ prSha: preview.result.data.handoff.head });
			const tampered = approve.map((v) =>
				v === "Run integration" ? "Different step" : v,
			);
			expect((await f.run(tampered)).status).not.toBe(0);
			expect(writes(f)).toEqual([]);
			f.change({
				comments: [
					{
						id: 99,
						body,
						created_at: at,
						issue_url: `${f.origin}/team/app/issues/7`,
						user: { login: "mallory", id: 100, full_name: "alice" },
					},
				],
			});
			const posted = await f.run(approve);
			expect(posted.status).toBe(0);
			expect(posted.result.data.posted).toBe(true);
			expect((await f.run(approve)).result.data.alreadyPosted).toBe(true);
			expect(writes(f)).toEqual([
				{
					method: "POST",
					endpoint: "repos/team/app/issues/7/comments",
					body: { body },
				},
			]);
		},
		CLI_TEST_TIMEOUT,
	);

	test(
		"rejects malformed pagination, malformed transport outcomes, and mismatched acknowledgement author",
		async () => {
			const f = setup();
			f.change({
				comments: [
					{
						id: 81,
						body: "page one",
						created_at: "2026-01-01T00:00:00Z",
						issue_url: `${f.origin}/team/app/issues/7`,
						user: { login: "alice", id: 71 },
					},
				],
				secondPage: [
					{
						id: 82,
						body: "page two",
						created_at: "2026-01-01T00:00:01Z",
						issue_url: `${f.origin}/team/app/issues/7`,
						user: { login: "alice", id: 71 },
					},
				],
			});
			const shown = await f.run(["show", "7", "--remote"]);
			expect(shown.status).toBe(0);
			expect(shown.diagnostics).toContain("page two");
			expect(f.read().calls.at(-1)?.endpoint).toBe(
				"repos/team/app/issues/7/comments?limit=50&page=2",
			);
			f.change({
				secondPage: undefined,
				offTargetLink: `<${f.origin}/api/v1/repos/other/app/issues/7/comments?page=2&limit=50>; rel="next"`,
			});
			const before = f.read().calls.length;
			expect((await f.run(["show", "7", "--remote"])).status).not.toBe(0);
			expect(
				f
					.read()
					.calls.slice(before)
					.map((call) => call.endpoint),
			).toEqual([
				"repos/team/app/issues/7",
				"repos/team/app/issues/7/comments?limit=50&page=1",
			]);
			for (const suffix of ["{", "x".repeat(4 * 1024 * 1024)]) {
				f.change({
					offTargetLink: undefined,
					issueWireBody: FIXTURE_TOKEN + suffix,
				});
				const invalid = await f.run(["show", "7", "--remote"]);
				expect(invalid.status).not.toBe(0);
				expect(invalid.diagnostics).toContain("invalid HTTP response");
				expect(invalid.diagnostics).not.toContain(FIXTURE_TOKEN);
			}
			const callsBeforeDenial = f.read().calls.length;
			for (const FORGEJO_TOKEN of [undefined, "not a valid PAT"]) {
				const denied = await f.run(["show", "7", "--remote"], {
					FORGEJO_TOKEN,
				});
				expect(denied.status).not.toBe(0);
				expect(denied.diagnostics).toContain("FORGEJO_TOKEN");
			}
			expect(f.read().calls).toHaveLength(callsBeforeDenial);
			f.change({ httpStatus: 401, issueWireBody: undefined });
			const denied = await f.run(["show", "7", "--remote"]);
			expect(denied.status).not.toBe(0);
			expect(denied.diagnostics).not.toContain("synthetic-token");
			f.change({ httpStatus: undefined });
			const { digest, at } = (await f.run([...f.args, "--dry-run"])).result
				.data;
			f.change({ wrongPostAuthor: true });
			expect(
				(await f.run([...f.args, "--digest", digest, "--at", at])).status,
			).not.toBe(0);
			expect(writes(f)).toHaveLength(1);
		},
		CLI_TEST_TIMEOUT,
	);

	test(
		"refuses both same-origin and cross-origin redirects without following them",
		async () => {
			const f = setup();
			let followed = 0;
			const target = Bun.serve({
				hostname: "127.0.0.1",
				port: 0,
				fetch: () => {
					followed++;
					return new Response(null, { status: 404 });
				},
			});
			stops.push(async () => {
				await target.stop(true);
			});
			for (const host of [f.origin, target.url.origin]) {
				const redirectTo = `${host}/api/v1/unexpected`;
				f.change({ redirectTo });
				const result = await f.run(["show", "7", "--remote"]);
				expect(result.status).not.toBe(0);
				expect(result.diagnostics).toContain("redirects are disabled");
				expect(result.diagnostics).not.toContain(redirectTo);
				expect(result.diagnostics).not.toContain(FIXTURE_TOKEN);
			}
			expect(followed).toBe(0);
			expect(f.read().calls.map((call) => call.endpoint)).toEqual([
				"repos/team/app/issues/7",
				"repos/team/app/issues/7",
			]);
		},
		CLI_TEST_TIMEOUT,
	);

	test(
		"an unexpected 2xx after a comment write is unconfirmed and not retried",
		async () => {
			const f = setup();
			const preview = await f.run([...f.args, "--dry-run"]);
			const { digest, at, body } = preview.result.data;
			f.change({ commentWireStatus: 200 });
			const result = await f.run([...f.args, "--digest", digest, "--at", at]);
			expect(result.status).not.toBe(0);
			expect(result.diagnostics).toContain(
				"check the source before repeating a write",
			);
			expect(f.read().comments.map((comment) => comment.body)).toEqual([body]);
			expect(writes(f)).toHaveLength(1);
		},
		CLI_TEST_TIMEOUT,
	);
});
