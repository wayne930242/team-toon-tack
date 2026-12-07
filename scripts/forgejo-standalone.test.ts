import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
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
import { makeGitRemote } from "./test-support/git-remote.js";
import { fixtureConfig, fixtureLocal } from "./test-support/personal-home.js";

const repo = path.resolve(import.meta.dir, "..");
const cli = path.join(repo, "bin/cli.ts");
const forge = path.resolve(import.meta.dir, "test-support/fake-forgejo.ts");
const origin = "http://127.0.0.1:7311";
const CLI_TEST_TIMEOUT = 30_000;
const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0))
		rmSync(root, { recursive: true, force: true });
});

interface Actor {
	id: number;
	login: string;
	full_name?: string;
}
interface Comment {
	id: number;
	body: string;
	created_at: string;
	issue_url: string;
	user: Actor;
}
interface Fixture {
	calls: { method: string; endpoint: string; body?: unknown }[];
	labels: { id: number; name: string }[];
	assignees?: Actor[];
	comments: Comment[];
	prSha: string;
	actor?: string;
	actorId?: number;
	secondPage?: Comment[];
	offTarget?: boolean;
	offTargetLink?: string;
	wrongPostAuthor?: boolean;
	dropAssignment?: boolean;
	advanceAfter?: "label" | "assignment";
	advanceAssignees?: Actor[];
	unconfirmedAssignee?: Actor;
	httpStatus?: number;
	httpExit?: number;
}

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
	const fixturePath = path.join(checkout, "forgejo-fixture.json");
	function save(state: Fixture): void {
		writeFileSync(fixturePath, JSON.stringify(state));
	}
	function read(): Fixture {
		return JSON.parse(readFileSync(fixturePath, "utf8"));
	}
	function change(changes: Partial<Fixture>): void {
		save({ ...read(), ...changes });
	}
	save({
		calls: [],
		labels: [{ id: 81, name: "unrelated" }],
		comments: [],
		prSha: git.pushed,
	});
	const env = {
		PATH: process.env.PATH,
		TTT_CONFIG_HOME: process.env.TTT_CONFIG_HOME,
		HOME: root,
		GIT_CONFIG_NOSYSTEM: "1",
		TTT_FORGE_PATH: forge,
		FORGEJO_TOKEN: "synthetic-token",
		FORGE_TOKEN_127_0_0_1: "not-forwarded",
		GITHUB_TOKEN: "not-forwarded",
	};
	const invoke = (
		args: string[],
		override: NodeJS.ProcessEnv = {},
		launcher = [process.execPath, cli],
	) =>
		spawnSync(launcher[0], [...launcher.slice(1), ...args], {
			cwd: checkout,
			env: { ...env, ...override },
			encoding: "utf8",
			timeout: 15_000,
		});
	function run(args: string[], override: NodeJS.ProcessEnv = {}) {
		const p = invoke([...args, "--json"], override);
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

describe("standalone Forgejo through the native CLI", () => {
	test(
		"the documented Node entry works from a checkout with inert Bun startup configuration",
		() => {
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
			const result = f.invoke(["capabilities", "--json"], {}, [
				"node",
				path.join(trusted, "dist/bin/cli.js"),
			]);
			if (result.status !== 0)
				throw new Error(result.error?.message ?? result.stderr);
			expect(JSON.parse(result.stdout).data.workspace.source).toBe("forgejo");
			expect(f.read().calls).toEqual([]);
		},
		CLI_TEST_TIMEOUT,
	);

	test(
		"private Forgejo config blocks order writes even without a .ttt ancestor or override",
		() => {
			const f = setup();
			rmdirSync(f.dir); // Empty: fixture config lives outside the checkout.
			const before = [f.configPath, f.localPath].map((file) =>
				readFileSync(file, "utf8"),
			);
			const opened = f.run(["order", "open", "app/round-a"]);
			expect(opened.status).not.toBe(0);
			expect(opened.diagnostics).toContain(
				"not supported in a standalone Forgejo workspace",
			);
			expect(existsSync(f.dir)).toBe(false); // No order, lease or local config.
			expect(
				[f.configPath, f.localPath].map((file) => readFileSync(file, "utf8")),
			).toEqual(before);
			expect(f.read().calls).toEqual([]);
			expect(f.run(["show", "7"]).status).toBe(0);
		},
		CLI_TEST_TIMEOUT,
	);

	test(
		"handoff Git fetch and linked-worktree discovery never receive Forge credentials",
		() => {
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
			const preview = f.run(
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
		"capabilities and qualified show reach Forgejo; claim reads back without any cycle cache",
		() => {
			const f = setup();
			const caps = f.run(["capabilities"]);
			expect(caps.result.data.workspace).toMatchObject({
				source: "forgejo",
				project: "team/app",
				capabilities: { claims: true, pullDescriptions: false },
			});
			expect(f.read().calls).toEqual([]);
			const shown = f.run(["show", `${origin}/team/app/issues/7`, "--remote"]);
			expect(shown.status).toBe(0);
			expect(shown.diagnostics).toContain("Standalone ticket");
			const claim = f.run(["claim", "team/app#7"]);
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
			expect(f.run(["claim", "7"]).status).toBe(0);
			expect(writes(f)).toHaveLength(2);
			expect(existsSync(path.join(f.dir, "cycle.toon"))).toBe(false);
		},
		CLI_TEST_TIMEOUT,
	);

	test(
		"rejects wrong actor, local-only or order claims, raw comments, and off-target tickets before mutation",
		() => {
			const f = setup();
			f.change({ actor: "mallory" });
			expect(f.run(["claim", "7"]).status).not.toBe(0);
			f.change({ actor: "alice", actorId: 99 });
			expect(f.run(["claim", "7"]).status).not.toBe(0);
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
				expect(f.run(args).status).not.toBe(0);
			}
			writeFileSync(
				f.localPath,
				encode({ current_user: "alice", status_source: "local" }),
			);
			expect(f.run(["claim", "7"]).status).not.toBe(0);
			writeFileSync(f.localPath, encode({ current_user: "alice" }));
			f.change({ offTarget: true });
			expect(f.run(["claim", "7"]).status).not.toBe(0);
			expect(writes(f)).toEqual([]);
		},
		CLI_TEST_TIMEOUT,
	);

	test(
		"requires a private origin config and a trusted executable before invoking Forge",
		() => {
			const f = setup();
			for (const override of [
				{ TTT_FORGE_PATH: "forge" },
				{ TTT_FORGE_PATH: undefined, PATH: "." },
			]) {
				expect(f.run(["show", "7"], override).status).not.toBe(0);
			}
			const legacy = path.join(f.dir, "legacy");
			mkdirSync(legacy);
			writeFileSync(path.join(legacy, "config.toon"), encode(f.config));
			expect(f.run(["show", "7", "--dir", legacy]).status).not.toBe(0);
			const withUser = new URL("https://example.com");
			withUser.username = "fixture";
			for (const host of [
				withUser.href,
				"http://example.com",
				`${origin}/path/..`,
				`${origin}/?`,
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
				expect(f.run(["show", "7"]).status).not.toBe(0);
			}
			expect(f.read().calls).toEqual([]);
		},
		CLI_TEST_TIMEOUT,
	);

	test(
		"partial claim refuses and compensates; a parent read-only guard prevents mutation",
		() => {
			const f = setup();
			const carol = { id: 89, login: "carol" };
			f.change({ dropAssignment: true, assignees: [carol] });
			expect(f.run(["claim", "7"]).status).not.toBe(0);
			expect(writes(f).map((c) => c.method)).toEqual([
				"POST",
				"PATCH",
				"DELETE",
			]);
			expect(f.read().labels.map((l) => l.name)).toEqual(["unrelated"]);
			expect(f.read().assignees).toEqual([carol]);
			expect(
				f.run(["claim", "7"], { FORGE_READ_ONLY: "true" }).status,
			).not.toBe(0);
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
		(advanceAfter, methods, remainingLabels) => {
			const f = setup();
			const carol = { id: 89, login: "carol" };
			f.change({ advanceAfter, assignees: [carol] });
			const claim = f.run(["claim", "7"]);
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
		() => {
			const f = setup();
			const carol = { id: 89, login: "carol" };
			const alice = { id: 71, login: "alice" };
			f.change({
				dropAssignment: true,
				assignees: [carol],
				unconfirmedAssignee: alice,
			});
			const claim = f.run(["claim", "7"]);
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
		() => {
			const f = setup();
			const carol = { id: 89, login: "carol" };
			const bob = { id: 91, login: "bob" };
			f.change({
				advanceAfter: "assignment",
				assignees: [carol],
				advanceAssignees: [bob],
			});
			const claim = f.run(["claim", "7"]);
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
		() => {
			const f = setup();
			const preview = f.run([...f.args, "--dry-run"]);
			expect(preview.status).toBe(0);
			const { digest, at, body } = preview.result.data;
			const toon = f.invoke([...f.args, "--dry-run", "--toon"]);
			expect(toon.status).toBe(0);
			expect(decode(toon.stdout)).toMatchObject({
				comment: [
					{ body: expect.stringContaining(`${origin}/team/app/issues/7`) },
				],
			});
			expect(writes(f)).toEqual([]);
			const approve = [...f.args, "--digest", digest, "--at", at];
			f.change({ prSha: f.other });
			expect(f.run([...f.args, "--dry-run"]).status).not.toBe(0);
			expect(f.run(approve).status).not.toBe(0);
			f.change({ prSha: preview.result.data.handoff.head });
			const tampered = approve.map((v) =>
				v === "Run integration" ? "Different step" : v,
			);
			expect(f.run(tampered).status).not.toBe(0);
			expect(writes(f)).toEqual([]);
			f.change({
				comments: [
					{
						id: 99,
						body,
						created_at: at,
						issue_url: `${origin}/team/app/issues/7`,
						user: { login: "mallory", id: 100, full_name: "alice" },
					},
				],
			});
			const posted = f.run(approve);
			expect(posted.status).toBe(0);
			expect(posted.result.data.posted).toBe(true);
			expect(f.run(approve).result.data.alreadyPosted).toBe(true);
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
		() => {
			const f = setup();
			f.change({
				comments: [
					{
						id: 81,
						body: "page one",
						created_at: "2026-01-01T00:00:00Z",
						issue_url: `${origin}/team/app/issues/7`,
						user: { login: "alice", id: 71 },
					},
				],
				secondPage: [
					{
						id: 82,
						body: "page two",
						created_at: "2026-01-01T00:00:01Z",
						issue_url: `${origin}/team/app/issues/7`,
						user: { login: "alice", id: 71 },
					},
				],
			});
			const shown = f.run(["show", "7", "--remote"]);
			expect(shown.status).toBe(0);
			expect(shown.diagnostics).toContain("page two");
			f.change({
				secondPage: undefined,
				offTargetLink:
					'Link: <https://off.invalid/api/v1/repos/team/app/issues/7/comments?page=2&limit=50>; rel="next"\r\n',
			});
			expect(f.run(["show", "7", "--remote"]).status).not.toBe(0);
			f.change({ offTargetLink: undefined, httpStatus: 200, httpExit: 1 });
			expect(f.run(["show", "7", "--remote"]).status).not.toBe(0);
			const missing = f.run(["show", "7", "--remote"], {
				FORGEJO_TOKEN: undefined,
			});
			expect(missing.status).not.toBe(0);
			f.change({ httpStatus: 401, httpExit: undefined });
			const denied = f.run(["show", "7", "--remote"]);
			expect(denied.status).not.toBe(0);
			expect(denied.diagnostics).not.toContain("synthetic-token");
			f.change({ httpStatus: undefined });
			const { digest, at } = f.run([...f.args, "--dry-run"]).result.data;
			f.change({ wrongPostAuthor: true });
			expect(
				f.run([...f.args, "--digest", digest, "--at", at]).status,
			).not.toBe(0);
			expect(writes(f)).toHaveLength(1);
		},
		CLI_TEST_TIMEOUT,
	);
});
