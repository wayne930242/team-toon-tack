/**
 * Every init flow writes config.toon and local.toon private (0600), as the
 * atomic writes do: config.toon may hold source credentials.
 */
import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { EXIT_CODES } from "./lib/machine/index.js";
import { makeGitHubWorkspace } from "./test-support/github-workspace.js";
import { makeGitLabWorkspace } from "./test-support/gitlab-workspace.js";
import {
	type LinearWorkspace,
	makeLinearWorkspace,
	runCli,
} from "./test-support/linear-workspace.js";
import { makeLocalProject, runLocal } from "./test-support/local-workspace.js";
import { fixtureConfig, fixtureLocal } from "./test-support/personal-home.js";
import { makeTrelloWorkspace } from "./test-support/trello-workspace.js";

const mode = (file: string) => statSync(file).mode & 0o777;

function fresh(ws: LinearWorkspace): LinearWorkspace {
	for (const name of ["config.toon", "local.toon", "cycle.toon"]) {
		rmSync(path.join(ws.dir, name), { force: true });
	}
	return ws;
}

function expectPrivate(dir: string): void {
	expect(mode(fixtureConfig(dir)).toString(8)).toBe("600");
	expect(mode(fixtureLocal(dir)).toString(8)).toBe("600");
}

test("ttt init (Linear) writes config.toon and local.toon private", async () => {
	const ws = fresh(makeLinearWorkspace({}));
	// Run in the workspace: init adds .ttt/ and .env to the cwd's .gitignore
	const run = await runCli(ws, "init.ts", ["-y"], {}, undefined, ws.dir);
	expect(run.exitCode, run.stdout + run.stderr).toBe(0);
	expectPrivate(ws.dir);
});

test("ttt init --source trello writes config.toon and local.toon private", async () => {
	const ws = fresh(makeTrelloWorkspace({}));
	const run = await runCli(
		ws,
		"init.ts",
		["--source", "trello", "--team", "dev", "--user", "ME", "-y"],
		{ MOCK_TRELLO_MEMBER: "1" },
		undefined,
		ws.dir,
	);
	expect(run.exitCode, run.stdout + run.stderr).toBe(0);
	expectPrivate(ws.dir);
});

for (const resolve of [false, true]) {
	for (const [args, flag, input, available] of [
		[["--team", "Typo", "--user", "me"], "--team", "Typo", "Dev"],
		[["--team", "dev", "--user", "Typo"], "--user", "Typo", "me"],
		[["--user", "me"], "--team", "", "Dev"],
		[["--team", "dev"], "--user", "", "me"],
	] as const)
		test(`Trello selection ${resolve ? "resolve" : "init"}: ${flag} ${input || "missing"} refuses; choices shown`, async () => {
			const ws = fresh(makeTrelloWorkspace({}));
			const result = await runCli(
				ws,
				"../bin/cli.ts",
				[
					"init",
					"--source",
					"trello",
					...args,
					...(resolve ? ["--resolve", "--json"] : ["-y"]),
				],
				{ MOCK_TRELLO_MEMBER: "1" },
				undefined,
				ws.dir,
			);
			expect(result.exitCode, result.stdout).toBe(EXIT_CODES.usage);
			for (const piece of [flag, input, available].filter(Boolean))
				expect(result.stderr).toContain(piece);
			for (const file of ["config.toon", "local.toon", ".gitignore"])
				expect(existsSync(path.join(ws.dir, file))).toBe(false);
		});
}

for (const verb of ["init", "resolve"]) {
	const invoke = async (args: string[]) => {
		const ws = fresh(makeTrelloWorkspace({}));
		const run = await runCli(
			ws,
			"../bin/cli.ts",
			[
				"init",
				"--source",
				"trello",
				...args,
				...(verb === "resolve" ? ["--resolve", "--json"] : ["-y"]),
			],
			{ MOCK_TRELLO_ID_COLLISION: "1" },
			undefined,
			ws.dir,
		);
		return { ws, run };
	};
	test(`Trello selection ${verb}: exact IDs win over another object's name`, async () => {
		const { ws, run } = await invoke(["--team-id=board-1", "--user-id=me"]);
		expect(run.exitCode, run.stderr).toBe(0);
		if (verb === "resolve")
			expect(JSON.parse(run.stdout)).toEqual({
				board: { id: "board-1", name: "Dev" },
				member: { id: "me", username: "alice", fullName: "Alice" },
			});
		else {
			expect(readFileSync(fixtureLocal(ws.dir), "utf8")).toContain(
				"current_user: alice",
			);
			expect(readFileSync(fixtureLocal(ws.dir), "utf8")).toContain("team: dev");
		}
	});
	for (const [args, flag, bad] of [
		[["--team-id=BOARD-1", "--user=alice"], "--team-id", "BOARD-1"],
		[["--team-id=Dev", "--user=alice"], "--team-id", "Dev"],
		[["--team=Dev", "--user-id=ME"], "--user-id", "ME"],
		[["--team=Dev", "--user-id=alice"], "--user-id", "alice"],
	] as const)
		test(`Trello selection ${verb}: ${flag} rejects ${bad}`, async () => {
			const { ws, run } = await invoke([...args]);
			expect(run.exitCode).toBe(EXIT_CODES.usage);
			expect(run.stderr).toContain(flag);
			expect(run.stderr).toContain(bad);
			expect(existsSync(fixtureConfig(ws.dir))).toBe(false);
		});
	for (const [name, id] of [
		["--team=Dev", "--team-id=board-1"],
		["--user=alice", "--user-id=me"],
	])
		test(`Trello selection ${verb}: ${name} and ${id} are mutually exclusive`, async () => {
			const { run } = await invoke([name, id]);
			expect(run.exitCode).toBe(EXIT_CODES.usage);
			expect(run.stderr).toContain(name.split("=")[0]);
			expect(run.stderr).toContain(id.split("=")[0]);
			expect(run.requests).toEqual([]);
		});
}

test("Trello selection resolve: exact identities, read-only, with or without a workspace", async () => {
	const ws = makeTrelloWorkspace({});
	const cwd = mkdtempSync(path.join(tmpdir(), "ttt-resolve-"));
	try {
		for (const dir of ["", ws.dir]) {
			const before = readdirSync(ws.dir).sort();
			const run = await runCli(
				ws,
				"../bin/cli.ts",
				[
					"init",
					"--source",
					"trello",
					"--team",
					"DEV",
					"--user",
					"Me",
					"--resolve",
					"--json",
				],
				{ TOON_DIR: dir, LINEAR_TOON_DIR: "", MOCK_TRELLO_MEMBER: "1" },
				undefined,
				cwd,
			);
			expect(run.exitCode, run.stderr).toBe(0);
			expect(JSON.parse(run.stdout)).toEqual({
				board: { id: "board-1", name: "Dev" },
				member: { id: "me", username: "me", fullName: "Me" },
			});
			expect(run.requests.map((r) => (r as { path: string }).path)).toEqual([
				"/1/members/me/boards",
				"/1/boards/board-1/members",
			]);
			expect(readdirSync(cwd)).toEqual([]);
			expect(readdirSync(ws.dir).sort()).toEqual(before);
		}
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

test("Trello selection resolve: init help lists --resolve", async () => {
	const ws = makeTrelloWorkspace({});
	const run = await runCli(ws, "../bin/cli.ts", ["init", "--help"]);
	expect(run.stdout).toContain("--resolve --json");
	for (const flag of ["--team-id", "--user-id"])
		expect(run.stdout).toContain(flag);
});

test("ttt init --source local writes config.toon and local.toon private", async () => {
	const ws = makeLocalProject();
	const run = await runLocal(ws, "init.ts", ["--source", "local", "-y"]);
	expect(run.exitCode, run.stdout + run.stderr).toBe(0);
	expectPrivate(ws.dir);
});

// Headless forge init: `-y` or no terminal never prompts, the repo comes
// from a flag or the git remote, and a token is read from the environment
// only, never shown or written.

const TOKEN = "ghp_secret-token-never-shown";

function readAll(dir: string): string {
	return ["config.toon", "local.toon", "cycle.toon"]
		.map((name) => {
			try {
				return readFileSync(
					name === "config.toon"
						? fixtureConfig(dir)
						: name === "local.toon"
							? fixtureLocal(dir)
							: path.join(dir, name),
					"utf8",
				);
			} catch {
				return "";
			}
		})
		.join("\n");
}

test("ttt init --source github without a terminal and without -y fails naming --repo, never prompting", async () => {
	const ws = makeGitHubWorkspace({}, { bare: true });
	const run = await runCli(
		ws,
		"init.ts",
		["--source", "github"],
		{},
		undefined,
		ws.dir,
	);
	expect(run.exitCode).toBe(EXIT_CODES.usage);
	expect(run.stderr).toContain("--source github needs --repo <owner/name>");
	expect(run.requests).toEqual([]);
});

test("ttt init --source gitlab without a terminal fails naming --project", async () => {
	const ws = makeGitLabWorkspace({}, { bare: true });
	const run = await runCli(
		ws,
		"init.ts",
		["--source", "gitlab"],
		{},
		undefined,
		ws.dir,
	);
	expect(run.exitCode).toBe(EXIT_CODES.usage);
	expect(run.stderr).toContain("--source gitlab needs --project <group/name>");
	expect(run.requests).toEqual([]);
});

test("ttt init --source trello without a terminal fails naming its credential flags", async () => {
	const ws = fresh(makeTrelloWorkspace({}));
	const run = await runCli(
		ws,
		"init.ts",
		["--source", "trello"],
		{ TRELLO_API_KEY: "", TRELLO_TOKEN: "" },
		undefined,
		ws.dir,
	);
	expect(run.exitCode).toBe(EXIT_CODES.auth);
	expect(run.stderr).toContain("--trello-key");
});

test("ttt init --source github -y takes the repo from the git remote on the same host", async () => {
	const ws = makeGitHubWorkspace({}, { bare: true });
	execFileSync("git", ["init", "-q"], { cwd: ws.dir });
	execFileSync(
		"git",
		["remote", "add", "origin", "git@github.com:wayne930242/skald.git"],
		{ cwd: ws.dir },
	);
	const run = await runCli(
		ws,
		"init.ts",
		["--source", "github", "-y"],
		{},
		undefined,
		ws.dir,
	);
	expect(run.exitCode, run.stdout + run.stderr).toBe(0);
	expect(readAll(ws.dir)).toContain("repo: wayne930242/skald");
});

test("ttt init --source gitlab -y takes the project from an https git remote", async () => {
	const ws = makeGitLabWorkspace({}, { bare: true });
	execFileSync("git", ["init", "-q"], { cwd: ws.dir });
	execFileSync(
		"git",
		[
			"remote",
			"add",
			"origin",
			"https://gitlab.com/wayne930242/games/skald.git",
		],
		{ cwd: ws.dir },
	);
	const run = await runCli(
		ws,
		"init.ts",
		["--source", "gitlab", "-y"],
		{},
		undefined,
		ws.dir,
	);
	expect(run.exitCode, run.stdout + run.stderr).toBe(0);
	expect(readAll(ws.dir)).toContain("project: wayne930242/games/skald");
});

test("ttt init --auth token with an empty variable fails naming it, before any request", async () => {
	const ws = makeGitHubWorkspace({}, { bare: true });
	const run = await runCli(
		ws,
		"init.ts",
		[
			"--source",
			"github",
			"--repo",
			"wayne930242/skald",
			"--auth",
			"token",
			"--token-env",
			"TTT_TEST_TOKEN",
			"-y",
		],
		{ TTT_TEST_TOKEN: "" },
		undefined,
		ws.dir,
	);
	expect(run.exitCode).toBe(EXIT_CODES.auth);
	expect(run.stderr).toContain("the variable --token-env names is empty");
	expect(run.stderr).not.toContain("TTT_TEST_TOKEN");
	expect(run.requests).toEqual([]);
});

test("ttt init --auth token reads the token from the environment and writes only its variable's name", async () => {
	const ws = makeGitHubWorkspace({}, { bare: true });
	const env = { TTT_TEST_TOKEN: TOKEN, MOCK_FORGE_TOKEN_API: "1" };
	const init = await runCli(
		ws,
		"init.ts",
		[
			"--source",
			"github",
			"--repo",
			"wayne930242/skald",
			"--auth",
			"token",
			"--token-env",
			"TTT_TEST_TOKEN",
			"-y",
		],
		{ ...env, MOCK_GH_LOGGED_OUT: "1" },
		undefined,
		ws.dir,
	);
	expect(init.exitCode, init.stdout + init.stderr).toBe(0);
	expect(init.requests.length).toBeGreaterThan(0);
	const files = readAll(ws.dir);
	expect(files).toContain("auth: token");
	expect(files).toContain("token_env: TTT_TEST_TOKEN");
	expect(files).not.toContain(TOKEN);
	expect(init.stdout + init.stderr).not.toContain(TOKEN);

	// A gateway that echoes the Authorization header: the error never shows it
	const sync = await runCli(ws, "sync.ts", [], {
		...env,
		MOCK_FORGE_ECHO_AUTH: "1",
	});
	expect(sync.exitCode).not.toBe(0);
	expect(sync.stdout + sync.stderr).toContain("502");
	expect(sync.stdout + sync.stderr).not.toContain(TOKEN);
	expect(readAll(ws.dir)).not.toContain(TOKEN);
});

test("ttt init has no flag that takes a token", async () => {
	const ws = makeGitHubWorkspace({}, { bare: true });
	const run = await runCli(ws, "init.ts", ["--help"], {}, undefined, ws.dir);
	expect(run.stdout).toContain("--token-env <NAME>");
	expect(run.stdout).not.toMatch(/--token[ =]<(?!NAME)/);
});

test("ttt init --source gitlab --auth token reads GitLab with the token only", async () => {
	const ws = makeGitLabWorkspace({}, { bare: true });
	const run = await runCli(
		ws,
		"init.ts",
		[
			"--source",
			"gitlab",
			"--project",
			"wayne930242/games/skald",
			"--auth",
			"token",
			"-y",
		],
		{
			GITLAB_TOKEN: TOKEN,
			MOCK_FORGE_TOKEN_API: "1",
			MOCK_GLAB_LOGGED_OUT: "1",
		},
		undefined,
		ws.dir,
	);
	expect(run.exitCode, run.stdout + run.stderr).toBe(0);
	const files = readAll(ws.dir);
	expect(files).toContain("auth: token");
	expect(files).toContain("token_env: GITLAB_TOKEN");
	expect(files + run.stdout + run.stderr).not.toContain(TOKEN);
});

test("ttt init never echoes a token passed by mistake to --token-env or --auth", async () => {
	const ws = makeGitHubWorkspace({}, { bare: true });
	const base = ["--source", "github", "--repo", "wayne930242/skald", "-y"];
	const mistakes = [
		["--token-env", "ghp_FAKEtoken1234567890"],
		["--token-env=github_pat_FAKE1234567890"],
		["--token-env", "glpat-FAKE1234567890"],
		["--token-env", "GHO_FAKE1234567890"],
		["--token-env", "my_token"],
		["--auth", "ghp_FAKEtoken1234567890"],
		["--auth=gloas-FAKE1234567890"],
	];
	for (const mistake of mistakes) {
		const run = await runCli(
			ws,
			"init.ts",
			[...base, ...mistake],
			{},
			undefined,
			ws.dir,
		);
		const value = (mistake.at(-1) ?? "").split("=").at(-1) ?? "";
		expect(run.exitCode, mistake.join(" ")).toBe(EXIT_CODES.usage);
		expect(run.stdout + run.stderr, mistake.join(" ")).not.toContain(value);
		expect(run.requests).toEqual([]);
	}
});

test("ttt init --source github --user skips the logged-in user read, which an installation token cannot do", async () => {
	const ws = makeGitHubWorkspace({}, { bare: true });
	const run = await runCli(
		ws,
		"init.ts",
		[
			"--source",
			"github",
			"--repo",
			"wayne930242/skald",
			"--user",
			"wayne930242",
			"-y",
		],
		{},
		undefined,
		ws.dir,
	);
	expect(run.exitCode, run.stdout + run.stderr).toBe(0);
	expect(run.requests.map((r) => r.path)).not.toContain("user");
	expect(readAll(ws.dir)).toContain("login: wayne930242");
});

test("ttt init --app-slug names the GitHub App in source.github.app_slug", async () => {
	const ws = makeGitHubWorkspace({}, { bare: true });
	const args = ["--source", "github", "--repo", "wayne930242/skald"];
	const run = await runCli(
		ws,
		"init.ts",
		[...args, "--user", "wayne930242", "--app-slug", "ttt-team", "-y"],
		{},
		undefined,
		ws.dir,
	);
	expect(run.exitCode, run.stdout + run.stderr).toBe(0);
	expect(readAll(ws.dir)).toContain("app_slug: ttt-team");

	const bad = await runCli(
		ws,
		"init.ts",
		[...args, "--app-slug", "not a slug", "-y"],
		{},
		undefined,
		ws.dir,
	);
	expect(bad.exitCode).toBe(EXIT_CODES.usage);
	expect(bad.stderr).toContain("--app-slug takes");
});

test("with auth cli, gh never gets a token .ttt/.env loaded or local.toon names", async () => {
	const ws = makeGitHubWorkspace({ "1": {} });
	writeFileSync(path.join(ws.dir, ".env"), "GH_TOKEN=from-dotenv\n");
	writeFileSync(
		fixtureLocal(ws.dir),
		"current_user: wayne930242\nteam: skald\nstatus_source: remote\nauth: cli\ntoken_env: TTT_STALE_TOKEN\n",
	);
	const envLog = path.join(ws.dir, "gh-env.log");
	writeFileSync(envLog, "");
	const run = await runCli(ws, "sync.ts", [], {
		// As bin/cli.ts leaves them after loading .ttt/.env
		GH_TOKEN: "from-dotenv",
		TTT_STALE_TOKEN: "stale",
		MOCK_GH_ENV_LOG: envLog,
	});
	expect(run.exitCode, run.stdout + run.stderr).toBe(0);
	const seen = readFileSync(envLog, "utf8").split("\n").filter(Boolean);
	expect(seen.length).toBeGreaterThan(0);
	for (const line of seen) {
		expect(JSON.parse(line)).not.toContain("GH_TOKEN");
		expect(JSON.parse(line)).not.toContain("TTT_STALE_TOKEN");
	}

	// A GH_TOKEN of the user's own shell (not from .ttt/.env) is gh's to use
	const own = await runCli(ws, "sync.ts", [], {
		GH_TOKEN: "the-shell-one",
		MOCK_GH_ENV_LOG: envLog,
	});
	expect(own.exitCode, own.stdout + own.stderr).toBe(0);
	const last = readFileSync(envLog, "utf8").split("\n").filter(Boolean).at(-1);
	expect(JSON.parse(last ?? "[]")).toContain("GH_TOKEN");
});
