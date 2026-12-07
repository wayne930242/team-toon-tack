import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";
import { decode, encode } from "@toon-format/toon";
import { makeGitRemote } from "./test-support/git-remote.js";
import { fixtureConfig, fixtureLocal } from "./test-support/personal-home.js";

const cli = path.resolve(import.meta.dir, "../bin/cli.ts");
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
	httpStatus?: number;
	httpExit?: number;
}

function setup() {
	const git = makeGitRemote();
	const root = path.dirname(git.checkout);
	roots.push(root);
	const dir = path.join(git.checkout, ".ttt");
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
				labels: { in_progress: "doing" },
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
	const fixturePath = path.join(git.checkout, "forgejo-fixture.json");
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
	const invoke = (args: string[], override: NodeJS.ProcessEnv = {}) =>
		spawnSync(process.execPath, [cli, ...args], {
			cwd: git.checkout,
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
		dir,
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
		other: git.other,
	};
}

const writes = (fixture: ReturnType<typeof setup>) =>
	fixture.read().calls.filter((c) => c.method !== "GET");

describe("standalone Forgejo through the native CLI", () => {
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
