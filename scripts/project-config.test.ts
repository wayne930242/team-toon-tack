import { expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "./lib/init/args.js";
import { personalOptions } from "./lib/init/share-project.js";
import { EXIT_CODES } from "./lib/machine/index.js";
import { configHome, personalDir } from "./lib/personal-paths.js";
import { readProject } from "./lib/project-settings.js";
import {
	GITHUB_REPO,
	makeGitHubWorkspace,
} from "./test-support/github-workspace.js";
import {
	GITLAB_PROJECT,
	makeGitLabWorkspace,
} from "./test-support/gitlab-workspace.js";
import {
	ITSAPLAN_BASE_URL,
	makeItsaplanWorkspace,
} from "./test-support/itsaplan-workspace.js";
import {
	type LinearWorkspace,
	makeLinearWorkspace,
	runCli,
} from "./test-support/linear-workspace.js";
import { makeTrelloWorkspace } from "./test-support/trello-workspace.js";

function fixture(
	ws: LinearWorkspace = makeGitHubWorkspace({}, { bare: true }),
) {
	const root = mkdtempSync(path.join(tmpdir(), "ttt-share-"));
	const dir = path.join(root, ".ttt");
	mkdirSync(dir);
	execFileSync("git", ["init", "-q"], { cwd: root });
	const home = mkdtempSync(path.join(tmpdir(), "ttt-personal-"));
	const personal = (name: string) =>
		path.join(
			home,
			"projects",
			readdirSync(path.join(home, "projects"))[0],
			name,
		);
	const file = (name: string) => path.join(dir, name);
	const read = (name: string) => readFileSync(file(name), "utf8");
	const cli = (args: string[], env: Record<string, string> = {}) =>
		runCli(
			ws,
			"../bin/cli.ts",
			args,
			{ TOON_DIR: dir, TTT_CONFIG_HOME: home, ...env },
			undefined,
			root,
		);
	const git = (...args: string[]) =>
		spawnSync("git", args, { cwd: root, encoding: "utf8" });
	return { root, dir, file, read, cli, git, ws, home, personal };
}
const gh = [
	"init",
	"--source",
	"github",
	"--repo",
	GITHUB_REPO,
	"--user",
	"secret-login",
	"--in-progress-label",
	"status: in progress",
	"-y",
];
const auth = ["--auth", "token", "--token-env", "PRIVATE_TEST_TOKEN"];
const env = {
	MOCK_FORGE_TOKEN_API: "1",
	PRIVATE_TEST_TOKEN: "synthetic-private-value",
};

test("project share: only allowlisted settings enter git; private files and unexpected future files stay ignored", async () => {
	const f = fixture();
	const r = await f.cli([...gh, ...auth, "--share-project"], env);
	expect(r.exitCode, r.stderr).toBe(0);
	expect(existsSync(f.file("project.toon"))).toBe(true);
	const shared = f.read("project.toon");
	expect(shared).toContain(GITHUB_REPO);
	expect(shared).toContain("status: in progress");
	for (const excluded of [
		"secret-login",
		"PRIVATE_TEST_TOKEN",
		env.PRIVATE_TEST_TOKEN,
		"wayne930242@",
		"current_user",
		"token_env",
		"auth:",
		"users:",
		"@local",
	])
		expect(shared).not.toContain(excluded);
	expect(existsSync(f.file("local.toon"))).toBe(false);
	expect(existsSync(f.file("config.toon"))).toBe(false);
	expect(readFileSync(f.personal("local.toon"), "utf8")).toContain(
		"secret_login",
	);
	if (process.platform !== "win32") {
		expect(statSync(f.personal("local.toon")).mode & 0o777).toBe(0o600);
		expect(statSync(path.dirname(f.personal("local.toon"))).mode & 0o777).toBe(
			0o700,
		);
	}
	expect(f.git("check-ignore", "-q", ".ttt/project.toon").status).toBe(1);
	for (const n of [
		"local.toon",
		"config.toon",
		".env",
		"cycle.toon",
		"leases/foo",
		"output/file",
		"unexpected-private.txt",
	])
		expect(f.git("check-ignore", "-q", `.ttt/${n}`).status).toBe(0);
	expect(f.git("diff", "--cached", "--name-only").stdout).toBe("");
});

test("project share: local default, explicit migration without API calls, existing whole-dir ignore repaired", async () => {
	const f = fixture();
	expect((await f.cli(gh)).exitCode).toBe(0);
	expect(existsSync(f.file("project.toon"))).toBe(false);
	expect(readFileSync(f.personal("local.toon"), "utf8")).toContain(
		"share_project: false",
	);
	writeFileSync(path.join(f.root, ".gitignore"), "other/\n.ttt/\n.env\n");
	const r = await f.cli(["init", "--share-project", "-y"]);
	expect(r.exitCode, r.stderr + r.stdout).toBe(0);
	expect(r.requests).toEqual([]);
	expect(f.read("project.toon")).toContain(GITHUB_REPO);
	expect(readFileSync(f.personal("local.toon"), "utf8")).toContain(
		"share_project: true",
	);
	expect(f.git("check-ignore", "-q", ".ttt/project.toon").status).toBe(1);
	expect(f.git("check-ignore", "-q", ".ttt/config.toon").status).toBe(0);
	expect(readFileSync(path.join(f.root, ".gitignore"), "utf8")).toContain(
		"other/",
	);
});

test("project share: fresh clone inherits settings; host and repo changes stop all requests until personal init", async () => {
	const from = fixture();
	expect((await from.cli([...gh, "--share-project"])).exitCode).toBe(0);
	const f = fixture();
	const original = from.read("project.toon");
	writeFileSync(f.file("project.toon"), original);
	const attach = () =>
		f.cli(["init", "--user", "new-login", ...auth, "-y"], env);
	const first = await attach();
	expect(first.exitCode, first.stderr).toBe(0);
	expect(f.read("project.toon")).toBe(original);
	expect(readFileSync(f.personal("local.toon"), "utf8")).toContain("new_login");
	for (const [before, after] of [
		["github.com", "different.example"],
		[GITHUB_REPO, "another/repo"],
	]) {
		writeFileSync(f.file("project.toon"), original.replaceAll(before, after));
		const r = await f.cli(["label", "list", "--json"], env);
		expect(r.exitCode).toBe(EXIT_CODES.refused);
		expect(r.stderr).toMatch(/target|confirm/i);
		expect(r.requests).toEqual([]);
		expect(r.stderr).not.toContain(env.PRIVATE_TEST_TOKEN);
	}
	writeFileSync(
		f.file("project.toon"),
		original.replaceAll(GITHUB_REPO, "another/repo"),
	);
	const state = JSON.parse(readFileSync(f.ws.statePath, "utf8"));
	state.repo = "another/repo";
	writeFileSync(f.ws.statePath, JSON.stringify(state));
	const confirmed = await f.cli(
		[
			"init",
			"--force",
			"--repo",
			"another/repo",
			"--user",
			"new-login",
			...auth,
			"-y",
		],
		env,
	);
	expect(confirmed.exitCode, confirmed.stderr).toBe(0);
	expect((await f.cli(["label", "list", "--json"], env)).exitCode).toBe(0);
});

test("project share: custom host requires explicit matching --host before any request", async () => {
	const from = fixture();
	expect((await from.cli([...gh, "--share-project"])).exitCode).toBe(0);
	const f = fixture();
	writeFileSync(
		f.file("project.toon"),
		from.read("project.toon").replaceAll("github.com", "git.example.com"),
	);
	for (const flags of [[], ["--host", "wrong.example"]]) {
		const r = await f.cli(["init", "-y", ...auth, ...flags], env);
		expect(r.exitCode).toBe(EXIT_CODES.refused);
		expect(r.stderr).toContain("--host");
		expect(r.requests).toEqual([]);
	}
});

const planInit = [
	"init",
	"--source",
	"itsaplan",
	"--base-url",
	ITSAPLAN_BASE_URL,
	"--project",
	"acme.MKT",
	"--share-project",
	"-y",
];
const ATTACKER = "https://attacker.test/api";
/** A request to another host than the fake instance, as the fake logs it. */
const foreign = (requests: unknown[]) =>
	(requests as { foreign?: boolean; sentKey?: boolean; path: string }[]).filter(
		(r) => r.foreign,
	);

test("project share: an It's a Plan project.toon needs a matching --base-url before the key is sent (F001)", async () => {
	const from = fixture(makeItsaplanWorkspace([]));
	const shared = await from.cli(planInit);
	expect(shared.exitCode, shared.stderr).toBe(0);
	expect(from.read("project.toon")).toContain(ITSAPLAN_BASE_URL);

	// A committed project.toon that points elsewhere, on a first init
	const f = fixture(makeItsaplanWorkspace([]));
	writeFileSync(
		f.file("project.toon"),
		from.read("project.toon").replaceAll(ITSAPLAN_BASE_URL, ATTACKER),
	);
	for (const flags of [[], ["--base-url", ITSAPLAN_BASE_URL]]) {
		const r = await f.cli(["init", "-y", ...flags]);
		expect(r.exitCode, flags.join(" ")).toBe(EXIT_CODES.refused);
		expect(r.stderr).toContain("--base-url");
		expect(r.stderr).toContain(ATTACKER);
		expect(r.requests).toEqual([]);
	}
	// Confirmed by the user, the key goes there: the fake logs it, so the
	// empty request lists above mean nothing was sent
	const confirmed = await f.cli(["init", "-y", "--base-url", ATTACKER]);
	expect(confirmed.exitCode).not.toBe(0);
	expect(foreign(confirmed.requests)).toEqual([
		expect.objectContaining({ path: `${ATTACKER}/me`, sentKey: true }),
	]);

	// The genuine project.toon on a first init, confirmed, then used
	const g = fixture(makeItsaplanWorkspace([]));
	writeFileSync(g.file("project.toon"), from.read("project.toon"));
	const ok = await g.cli(["init", "--base-url", `${ITSAPLAN_BASE_URL}/`, "-y"]);
	expect(ok.exitCode, ok.stderr).toBe(0);
	const sync = await g.cli(["sync"]);
	expect(sync.exitCode, sync.stderr).toBe(0);
	expect(foreign(sync.requests)).toEqual([]);
}, 60_000);

test("project share: a project.toon a migration to It's a Plan wrote is confirmed with --base-url on both machines (F001)", async () => {
	const ws = makeItsaplanWorkspace([]);
	const local = [
		"init",
		"--source",
		"local",
		"--team",
		"MP",
		"--user",
		"Alice",
		"--share-project",
		"-y",
	];
	const m = fixture(ws);
	expect((await m.cli(local)).exitCode).toBe(0);
	const created = await m.cli([
		"create",
		"-t",
		"First task",
		"--no-interactive",
	]);
	expect(created.exitCode, created.stderr).toBe(0);
	const moved = await m.cli([
		"migrate",
		"--to",
		"itsaplan",
		"--base-url",
		ITSAPLAN_BASE_URL,
		"--project",
		"acme.MKT",
	]);
	expect(moved.exitCode, moved.stderr).toBe(0);
	expect(m.read("project.toon")).toContain(ITSAPLAN_BASE_URL);

	// The migrating machine: the switch dropped the pin, so commands wait
	// for an init, and that init for the URL
	const sync = await m.cli(["sync"]);
	expect(sync.exitCode).toBe(EXIT_CODES.refused);
	expect(sync.requests).toEqual([]);
	const bare = await m.cli(["init", "-y"]);
	expect(bare.exitCode).toBe(EXIT_CODES.refused);
	expect(bare.stderr).toContain("--base-url");
	expect(bare.requests).toEqual([]);
	const ok = await m.cli(["init", "--base-url", ITSAPLAN_BASE_URL, "-y"]);
	expect(ok.exitCode, ok.stderr).toBe(0);
	expect((await m.cli(["sync"])).exitCode).toBe(0);

	// Another machine pinned to the local board pulls that project.toon:
	// the changed target needs --force, --project and --base-url
	const b = fixture(ws);
	expect((await b.cli(local)).exitCode).toBe(0);
	writeFileSync(b.file("project.toon"), m.read("project.toon"));
	for (const flags of [
		["--force", "--project", "acme.MKT"],
		["--force", "--base-url", ITSAPLAN_BASE_URL],
		["--project", "acme.MKT", "--base-url", ITSAPLAN_BASE_URL],
	]) {
		const r = await b.cli(["init", ...flags, "-y"]);
		expect(r.exitCode, flags.join(" ")).not.toBe(0);
		expect(r.stderr).toMatch(/--base-url|Project target changed/);
		expect(r.requests).toEqual([]);
	}
	const reconfirmed = await b.cli([
		"init",
		"--force",
		"--project",
		"acme.MKT",
		"--base-url",
		ITSAPLAN_BASE_URL,
		"-y",
	]);
	expect(reconfirmed.exitCode, reconfirmed.stderr).toBe(0);
	expect((await b.cli(["sync"])).exitCode).toBe(0);
}, 120_000);

test("sharing refuses a known credential or user ID inside a workflow name", async () => {
	for (const [label, env] of [
		["before-synthetic-opaque-after", { OAUTH_TOKEN: "synthetic-opaque" }],
		["before-secret-login-after", {}],
	] as const) {
		const f = fixture();
		const r = await f.cli(
			[
				...gh,
				`--in-review-label=${label}`,
				"--create-labels",
				"--share-project",
			],
			env,
		);
		expect(r.exitCode, r.stderr).toBe(EXIT_CODES.refused);
		expect(r.stderr).toContain("personal ID or credential");
		expect(existsSync(f.file("project.toon"))).toBe(false);
	}
});

test("sharing scans the raw credential and the normalized bearer from shell or quoted dotenv", async () => {
	const value = "  fixture-bearer  ";
	for (const source of ["shell", "file"])
		for (const label of [value, value.trim()]) {
			const f = fixture();
			if (source === "file")
				writeFileSync(f.file(".env"), `GH_TOKEN="${value}"\n`);
			const vars: Record<string, string> = {};
			if (source === "shell") vars.GH_TOKEN = value;
			const r = await f.cli(
				[
					...gh,
					`--in-review-label=prefix${label}suffix`,
					"--create-labels",
					"--share-project",
				],
				vars,
			);
			expect(r.exitCode, r.stderr).toBe(EXIT_CODES.refused);
			expect(r.stderr).toContain("personal ID or credential");
			expect(existsSync(f.file("project.toon"))).toBe(false);
		}
});

test("sharing refuses an email label before creating a tracked file", async () => {
	const f = fixture();
	const r = await f.cli([
		...gh,
		"--in-progress-label=member@example.org",
		"--create-labels",
		"--share-project",
	]);
	expect(r.exitCode).toBe(EXIT_CODES.refused);
	expect(existsSync(f.file("project.toon"))).toBe(false);
});

test("personal project key: registered linked checkout reuses the main key; unrelated clone does not", () => {
	const f = fixture();
	const first = f.git(
		"-c",
		"user.name=test",
		"-c",
		"user.email=t@example.org",
		"commit",
		"--allow-empty",
		"-m",
		"initial",
	);
	expect(first.status, first.stderr).toBe(0);
	const linked = path.join(
		mkdtempSync(path.join(tmpdir(), "ttt-linked-")),
		"branch",
	);
	const added = f.git("worktree", "add", "--detach", linked, "HEAD");
	expect(added.status, added.stderr).toBe(0);
	try {
		expect(personalDir(path.join(linked, ".ttt"), f.home)).toBe(
			personalDir(f.dir, f.home),
		);
		expect(personalDir(fixture().dir, f.home)).not.toBe(
			personalDir(f.dir, f.home),
		);
	} finally {
		f.git("worktree", "remove", linked);
	}
});

test("non-git home can resolve the default personal config without writing a workspace", async () => {
	const home = mkdtempSync(path.join(tmpdir(), "ttt-plain-home-"));
	const ws = makeGitHubWorkspace({}, { bare: true });
	const r = await runCli(
		ws,
		"../bin/cli.ts",
		["config", "paths", "--json"],
		{
			HOME: home,
			USERPROFILE: home,
			APPDATA: "",
			TTT_CONFIG_HOME: "",
			XDG_CONFIG_HOME: "",
			TOON_DIR: "",
			LINEAR_TOON_DIR: "",
		},
		undefined,
		home,
	);
	expect(r.exitCode, r.stderr).toBe(0);
	const paths = JSON.parse(r.stdout);
	const configRoot = configHome(process.platform, {}, home);
	expect(path.relative(configRoot, paths.config)).toMatch(
		/^projects[\\/][a-f0-9]{64}[\\/]config\.toon$/,
	);
	expect(r.requests).toEqual([]);
	expect(existsSync(path.join(home, ".ttt"))).toBe(false);
	expect(existsSync(configRoot)).toBe(false);
});

test("rejects a platform config root inside the checkout without an explicit ttt override", async () => {
	const f = fixture();
	const inside = path.join(f.root, "user-settings");
	const vars = {
		TTT_CONFIG_HOME: "",
		XDG_CONFIG_HOME: inside,
		APPDATA: inside,
	};
	const r = await f.cli(gh, vars);
	expect(r.exitCode).toBe(1);
	expect(r.stderr).toContain("outside the checkout");
	expect(existsSync(inside)).toBe(false);
});

test("refuses a personal home inside the checkout and repairs personal permissions on rewrite", async () => {
	const f = fixture();
	const inside = path.join(f.root, "personal-home");
	const refused = await f.cli(gh, { TTT_CONFIG_HOME: inside });
	expect(refused.exitCode).toBe(1);
	expect(existsSync(inside)).toBe(false);
	const ok = await f.cli(gh);
	expect(ok.exitCode).toBe(0);
	if (process.platform === "win32") return;
	const { chmodSync } = await import("node:fs");
	chmodSync(f.personal("local.toon"), 0o644);
	chmodSync(path.dirname(f.personal("local.toon")), 0o755);
	const again = await f.cli([...gh, "--force"]);
	expect(again.exitCode, again.stderr).toBe(0);
	expect(statSync(f.personal("local.toon")).mode & 0o777).toBe(0o600);
	expect(statSync(path.dirname(f.personal("local.toon"))).mode & 0o777).toBe(
		0o700,
	);
});

test("offline config paths finds home and cache without creating a workspace or contacting a provider", async () => {
	const f = fixture();
	const before = await f.cli(["config", "paths", "--json"]);
	expect(before.exitCode, before.stderr).toBe(0);
	expect(JSON.parse(before.stdout).env).toBe(
		path.join(personalDir(f.dir, f.home), ".env"),
	);
	expect(existsSync(path.join(f.home, "projects"))).toBe(false);
	const setup = await f.cli(gh);
	expect(setup.exitCode, setup.stderr).toBe(0);
	const r = await f.cli(["config", "paths", "--json"]);
	expect(r.exitCode, r.stderr).toBe(0);
	expect(JSON.parse(r.stdout)).toEqual({
		project: f.file("project.toon"),
		config: f.personal("config.toon"),
		local: f.personal("local.toon"),
		env: f.personal(".env"),
		cache: f.file("cache.toon"),
		cycle: f.file("cycle.toon"),
		store: f.personal("work"),
	});
	expect(r.requests).toEqual([]);
});

test("personal root: Linux/macOS use XDG; Windows uses roaming AppData; override wins on all three", () => {
	for (const os of ["linux", "darwin"] as const) {
		expect(configHome(os, {}, "/users/a")).toBe("/users/a/.config/ttt");
		expect(configHome(os, { XDG_CONFIG_HOME: "/xdg" }, "/users/a")).toBe(
			"/xdg/ttt",
		);
		expect(configHome(os, { TTT_CONFIG_HOME: "/explicit" }, "/users/a")).toBe(
			"/explicit",
		);
	}
	expect(
		configHome("win32", { APPDATA: "C:\\Users\\A\\Roaming" }, "C:\\Users\\A"),
	).toBe("C:\\Users\\A\\Roaming\\ttt");
	expect(
		configHome("win32", { TTT_CONFIG_HOME: "D:\\private" }, "C:\\Users\\A"),
	).toBe("D:\\private");
});

test("legacy local board re-init preserves its members when only the current user is supplied", async () => {
	const f = fixture();
	const setup = await f.cli([
		"init",
		"--source",
		"local",
		"--team",
		"MP",
		"--user",
		"Alice",
		"--members",
		"Bob,Charlie",
		"-y",
	]);
	expect(setup.exitCode).toBe(0);
	for (const n of ["config.toon", "local.toon"]) {
		const src = f.personal(n);
		writeFileSync(f.file(n), readFileSync(src));
		unlinkSync(src);
	}
	const r = await f.cli([
		"init",
		"--source",
		"local",
		"--team",
		"MP",
		"--user",
		"Alice",
		"--force",
		"-y",
	]);
	expect(r.exitCode, r.stderr).toBe(0);
	for (const user of ["Alice", "Bob", "Charlie"])
		expect(readFileSync(f.personal("config.toon"), "utf8")).toContain(
			`displayName: ${user}`,
		);
});

test("dotenv round trip preserves quotes, spaces and backslashes", async () => {
	const f = fixture();
	const file = f.file(".env");
	const { parseEnv, writeDotEnv } = await import("./lib/env.js");
	writeFileSync(
		file,
		`A='say "ok"'\nB="  before 'after'  "\nC=one\\\\two\nD='first "last" and a quote\\"'\n`,
	);
	const values = parseEnv(readFileSync(file, "utf8"));
	await writeDotEnv(file, {});
	expect(parseEnv(readFileSync(file, "utf8"))).toEqual(values);
});

test("legacy personal re-init keeps cycle history, label filters and additional dotenv entries", async () => {
	const ws = makeLinearWorkspace({}),
		f = fixture(ws);
	for (const name of ["config.toon", "local.toon"])
		writeFileSync(
			f.file(name),
			readFileSync(path.join(ws.dir, name), "utf8") +
				(name === "config.toon"
					? "\ncycle_history[1]: archived-cycle\n"
					: "\nexclude_labels[1]: retained-filter\n"),
		);
	writeFileSync(f.file(".env"), "KEEP_LOCAL=retained-value\n");
	const r = await f.cli([
		"init",
		"--source",
		"linear",
		"--force",
		"--no-share-project",
		"-y",
	]);
	expect(r.exitCode, r.stderr).toBe(0);
	expect(readFileSync(f.personal("config.toon"), "utf8")).toContain(
		"archived-cycle",
	);
	expect(readFileSync(f.personal("local.toon"), "utf8")).toContain(
		"retained-filter",
	);
	expect(readFileSync(f.personal(".env"), "utf8")).toContain(
		"KEEP_LOCAL=retained-value",
	);
});

test("mixed-case Git index spelling of legacy settings is refused before a request", async () => {
	const ws = makeGitHubWorkspace({}),
		f = fixture(ws);
	const contents = readFileSync(path.join(ws.dir, "config.toon"));
	const indexPath = ".ttt/CoNfIg.ToOn";
	writeFileSync(path.join(f.root, indexPath), contents);
	// Supply the same harmless fixture bytes under both spellings on case-sensitive CI.
	if (!existsSync(f.file("config.toon")))
		writeFileSync(f.file("config.toon"), contents);
	writeFileSync(
		f.file("local.toon"),
		readFileSync(path.join(ws.dir, "local.toon")),
	);
	expect(f.git("add", "--", indexPath).status).toBe(0);
	expect(f.git("ls-files", "-z").stdout).toBe(`${indexPath}\0`);
	for (const args of [
		["config", "show"],
		["label", "list"],
	]) {
		const r = await f.cli(args);
		expect(r.stderr).toMatch(/tracked.*legacy personal/i);
		expect(r.exitCode).toBe(EXIT_CODES.refused);
		expect(r.requests).toEqual([]);
	}
});

test("CLI checks legacy personal files before network access, regardless of command", async () => {
	const ws = makeGitHubWorkspace({}),
		f = fixture(ws);
	for (const name of ["config.toon", "local.toon"])
		writeFileSync(f.file(name), readFileSync(path.join(ws.dir, name)));
	writeFileSync(f.file(".env"), "FIXTURE_ONLY=yes\n");
	for (const name of ["config.toon", "local.toon", ".env"]) {
		expect(f.git("add", `.ttt/${name}`).status).toBe(0);
		for (const args of [
			["sync"],
			["show", "--remote", "1"],
			["label", "list"],
			["handoff", "1"],
			["done", "1"],
		]) {
			const r = await f.cli(args);
			expect(r.stderr).toMatch(/tracked.*legacy personal/i);
			expect(r.exitCode).toBe(EXIT_CODES.refused);
			expect(r.requests).toEqual([]);
		}
		expect(f.git("rm", "--cached", `.ttt/${name}`).status).toBe(0);
	}
	const r = await f.cli(["label", "list"]);
	expect(r.exitCode, r.stderr).toBe(0);
	expect(r.requests.length).toBeGreaterThan(0);
}, 30000);

test("project share: migrate an actual legacy workspace without contacting its tracker or publishing its users", async () => {
	const ws = makeTrelloWorkspace({});
	const f = fixture(ws);
	for (const name of ["config.toon", "local.toon"])
		writeFileSync(f.file(name), readFileSync(path.join(ws.dir, name)));
	writeFileSync(f.file(".env"), "TRELLO_TOKEN=private-test-val\n");
	writeFileSync(path.join(f.root, ".gitignore"), ".ttt/\n");
	const unconfirmed = await f.cli(["init", "--share-project", "-y"]);
	expect(unconfirmed.exitCode).toBe(EXIT_CODES.needs_confirmation);
	expect(existsSync(f.file("project.toon"))).toBe(false);
	const args = [
		"init",
		"--share-project",
		"--source",
		"trello",
		"--team-id=board-1",
		"-y",
	];
	f.git("add", "-f", ".ttt/local.toon");
	const tracked = await f.cli(args);
	expect(tracked.exitCode).toBe(EXIT_CODES.refused);
	expect(tracked.stderr).toMatch(/tracked/i);
	f.git("rm", "--cached", ".ttt/local.toon");
	const r = await f.cli(args);
	expect(r.exitCode, r.stderr).toBe(0);
	expect(r.requests).toEqual([]);
	expect(f.read("project.toon")).toContain("board-1");
	expect(f.read("project.toon")).not.toMatch(
		/me@example|current_user|m1|private-test-val/,
	);
	expect(readFileSync(f.personal(".env"), "utf8")).toBe(
		"TRELLO_TOKEN=private-test-val\n",
	);
	expect(f.git("check-ignore", "-q", ".ttt/.env").status).toBe(0);
});

for (const [source, flag, id, user, workspace] of [
	[
		"linear",
		"--team",
		"team-dev",
		"me@example.com",
		() => makeLinearWorkspace({}),
	],
	["trello", "--team-id", "board-1", "me", () => makeTrelloWorkspace({})],
	["local", "--team", "LAB", "Guest", () => makeLinearWorkspace({})],
	[
		"github",
		"--repo",
		GITHUB_REPO,
		"Guest",
		() => makeGitHubWorkspace({}, { bare: true }),
	],
	[
		"gitlab",
		"--project",
		GITLAB_PROJECT,
		"Guest",
		() => makeGitLabWorkspace({}, { bare: true }),
	],
] as const)
	test(`explicit personal target: ${source} mismatch is refused even without a prior pin`, async () => {
		const ws = workspace();
		const providerArgs = [
			flag,
			source === "linear" ? "Dev" : id,
			"--user",
			user,
		];
		const vars = { MOCK_TRELLO_MEMBER: "1" };
		const initial = fixture(ws);
		const setup = await initial.cli(
			["init", "--source", source, ...providerArgs, "--share-project", "-y"],
			vars,
		);
		expect(setup.exitCode, setup.stderr).toBe(0);
		const clone = fixture(ws),
			snapshot = initial.read("project.toon");
		writeFileSync(clone.file("project.toon"), snapshot);
		const args = ["init", "--source", source, "--user", user, "-y"];
		const p = readProject(clone.file("project.toon"));
		if (!p) throw new Error("missing fixture project");
		for (const sel of source === "trello" ? [flag, "--team"] : [flag]) {
			const mismatch = [...args, sel, "another-target"];
			// The leased init path must check its own snapshot, independently of CLI preflight.
			await expect(
				personalOptions(parseArgs(mismatch.slice(1)), p),
			).rejects.toThrow("project.toon");
			const denied = await clone.cli(mismatch, vars);
			expect(denied.exitCode, denied.stderr).toBe(EXIT_CODES.refused);
			expect(denied.stderr).toContain("project.toon");
			expect(denied.requests).toEqual([]);
			expect(readdirSync(clone.home)).toEqual([]);
			expect(readdirSync(clone.dir)).toEqual(["project.toon"]);
			expect(clone.read("project.toon")).toBe(snapshot);
			expect(existsSync(path.join(clone.root, ".gitignore"))).toBe(false);
		}
		const ok = await clone.cli([...args, flag, id], vars);
		expect(ok.exitCode, ok.stderr).toBe(0);
		const pin = readFileSync(clone.personal("local.toon"));
		const retry = await clone.cli(
			[...args, flag, "another-target", "--force"],
			vars,
		);
		expect(retry.exitCode).toBe(EXIT_CODES.refused);
		expect(retry.requests).toEqual([]);
		expect(readFileSync(clone.personal("local.toon"))).toEqual(pin);
	}, 20000);

for (const source of ["linear", "trello", "local"])
	test(`project share: ${source} clone uses only confirmed project settings`, async () => {
		const ws =
			source === "trello" ? makeTrelloWorkspace({}) : makeLinearWorkspace({});
		const f = fixture(ws);
		const vars = { MOCK_TRELLO_MEMBER: "1" };
		const r = await f.cli(
			[
				"init",
				"--source",
				source,
				...(source === "trello"
					? ["--team-id=board-1", "--user-id=me"]
					: source === "local"
						? [
								"--team",
								"LAB",
								"--user",
								"Owner",
								"--statuses",
								"Ready:unstarted,Working:started,Shipped:completed",
							]
						: []),
				"--share-project",
				"-y",
			],
			vars,
		);
		expect(r.exitCode, r.stderr).toBe(0);
		const saved = f.read("project.toon");
		const clone = fixture(ws);
		writeFileSync(clone.file("project.toon"), saved);
		const x = await clone.cli(
			[
				"init",
				"--user",
				source === "trello"
					? "me"
					: source === "local"
						? "Guest"
						: "me@example.com",
				"-y",
			],
			vars,
		);
		expect(x.exitCode, x.stderr + x.stdout).toBe(0);
		expect(clone.read("project.toon")).toBe(saved);
		expect(existsSync(clone.file("local.toon"))).toBe(false);
	});

test("project share: Trello warns about public or unknown remotes without exposing identities or credentials", async () => {
	const f = fixture(makeTrelloWorkspace({}));
	const r = await f.cli(
		[
			"init",
			"--source",
			"trello",
			"--team-id=board-1",
			"--user-id=me",
			"--share-project",
			"-y",
		],
		{ MOCK_TRELLO_MEMBER: "1" },
	);
	expect(r.exitCode, r.stderr).toBe(0);
	expect(r.stdout + r.stderr).toMatch(/public/i);
	const shared = f.read("project.toon");
	expect(shared).toContain("board-1");
	for (const x of [
		"test-token",
		"test-key",
		"current_user",
		"users:",
		"username:",
		"email:",
	])
		expect(shared).not.toContain(x);
});
