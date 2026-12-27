/**
 * The machine interface (docs/machine-interface.md): every command takes
 * `--json` and prints one envelope on stdout, every failure exits with its
 * code in the table, a step that would ask exits 4, and no JSON document
 * holds a credential.
 */
import { describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decode, encode } from "@toon-format/toon";
import { type ErrorCode, EXIT_CODES } from "./lib/machine/index.js";
import {
	GITHUB_REPO,
	makeGitHubWorkspace,
} from "./test-support/github-workspace.js";
import {
	type CliResult,
	type LinearWorkspace,
	makeLinearWorkspace,
	runCli,
} from "./test-support/linear-workspace.js";
import {
	type LocalWorkspace,
	makeLocalProject,
	makeLocalWorkspace,
	runLocal,
} from "./test-support/local-workspace.js";
import { makeTrelloWorkspace } from "./test-support/trello-workspace.js";

const CLI = "../bin/cli.ts";

interface Envelope {
	v: number;
	command: string;
	ok: boolean;
	data?: Record<string, unknown> & { [key: string]: unknown };
	error?: {
		code: ErrorCode;
		message: string;
		details?: Record<string, unknown>;
	};
}

/** Credentials planted in the environment and in .ttt/.env. */
const PLANTED = {
	GH_TOKEN: "ghp_PLANTEDgithubTOKEN0123456789abcd",
	GITLAB_TOKEN: "glpat-PLANTEDgitlabTOKEN012345",
	TRELLO_TOKEN: "planted-trello-token-0123456789",
	TRELLO_API_KEY: "planted-trello-key-0123456789",
	LINEAR_CLIENT_SECRET: "planted-linear-client-secret-0123",
	MY_SERVICE_TOKEN: "planted-service-token-0123456789",
};
const PLANTED_DOTENV = "planted-dotenv-value-0123456789";
/** What ttt holds: MY_SERVICE_TOKEN is not ttt's, so it is not masked. */
const SECRETS = [
	...Object.entries(PLANTED)
		.filter(([name]) => name !== "MY_SERVICE_TOKEN")
		.map(([, value]) => value),
	PLANTED_DOTENV,
];

/** stdout as the one JSON document it must be. */
function parseOne(result: CliResult): unknown {
	const lines = result.stdout.split("\n").filter((l) => l.trim() !== "");
	expect(lines, `${result.stdout}\n${result.stderr}`).toHaveLength(1);
	return JSON.parse(lines[0]);
}

function envelope(result: CliResult): Envelope {
	const doc = parseOne(result) as Envelope;
	expect(doc.v).toBe(1);
	expect(typeof doc.command).toBe("string");
	expect(typeof doc.ok).toBe("boolean");
	return doc;
}

function noSecrets(result: CliResult): void {
	for (const secret of SECRETS) {
		expect(result.stdout).not.toContain(secret);
	}
}

const ttt = (
	ws: LocalWorkspace,
	args: string[],
	env: Record<string, string> = {},
) => runLocal(ws, CLI, args, { ...PLANTED, ...env });

/** Run with --json: a success envelope for `command`; returns its data. */
async function ok(
	ws: LocalWorkspace,
	args: string[],
	command: string,
	env: Record<string, string> = {},
): Promise<Record<string, unknown>> {
	const result = await ttt(ws, [...args, "--json"], env);
	noSecrets(result);
	expect(result.exitCode, result.stderr).toBe(0);
	const doc = envelope(result);
	expect(doc).toMatchObject({ command, ok: true });
	expect(doc.data).toBeObject();
	return doc.data as Record<string, unknown>;
}

/**
 * Run with --json and without: both exit with `code`'s number, the JSON run
 * prints the error envelope, the text run no JSON.
 */
async function fails(
	ws: LocalWorkspace,
	args: string[],
	command: string,
	code: ErrorCode,
	env: Record<string, string> = {},
): Promise<NonNullable<Envelope["error"]>> {
	const json = await ttt(ws, [...args, "--json"], env);
	noSecrets(json);
	expect(json.exitCode, json.stderr).toBe(EXIT_CODES[code]);
	const doc = envelope(json);
	expect(doc).toMatchObject({ command, ok: false, error: { code } });
	expect(doc.error?.message.length).toBeGreaterThan(0);
	const text = await ttt(ws, args, env);
	expect(text.exitCode, text.stderr).toBe(EXIT_CODES[code]);
	expect(text.stdout).not.toContain('"v":1');
	return doc.error as NonNullable<Envelope["error"]>;
}

describe("--json on every command", () => {
	test("each command prints one envelope with its real result, and no planted credential", async () => {
		const ws = makeLocalProject();
		const init = await ok(
			ws,
			["init", "--source", "local", "--team", "MP", "--user", "Alice", "-y"],
			"init",
		);
		expect(init).toMatchObject({
			initialized: true,
			source: "local",
			team: "mp",
		});
		// .ttt/.env holds a credential too: never in a document
		const paths = parseOne(await ttt(ws, ["config", "paths", "--json"])) as {
			env: string;
		};
		writeFileSync(paths.env, `CUSTOM_VAR=${PLANTED_DOTENV}\n`);

		expect(await ok(ws, ["--help"], "help")).toMatchObject({
			commands: expect.arrayContaining(["claim", "order", "label"]),
		});
		expect((await ok(ws, ["version"], "version")).version).toMatch(
			/^\d+\.\d+\.\d+/,
		);
		expect((await ok(ws, ["status", "--help"], "status")).help).toContain(
			"Usage: ttt status",
		);

		for (const title of ["First", "Second", "Third", "Fourth"]) {
			const created = await ok(
				ws,
				["create", "-t", title, "-a", "alice", "--no-interactive"],
				"create",
			);
			expect(created).toMatchObject({ ticket: { title }, cached: true });
		}
		const list = await ok(ws, ["show"], "show");
		expect(list).toMatchObject({ remote: false, count: 4 });
		expect((list.tickets as { id: string }[]).map((t) => t.id).sort()).toEqual([
			"MP-1",
			"MP-2",
			"MP-3",
			"MP-4",
		]);
		expect(await ok(ws, ["show", "MP-1"], "show")).toMatchObject({
			ticket: { id: "MP-1", title: "First", localStatus: "pending" },
		});

		const claimed = await ok(ws, ["claim", "MP-1"], "claim");
		expect(claimed).toMatchObject({
			dryRun: false,
			claimed: [{ id: "MP-1", localStatus: "in-progress" }],
			notClaimed: [],
		});
		// The work store's link: ref is taken by a forge ticket's place
		expect(
			(claimed as { claimed: { link?: string }[] }).claimed[0].link,
		).toMatch(/^item:p_[a-z2-7]{10}$/);
		expect(await ok(ws, ["work-on", "MP-1"], "claim")).toMatchObject({
			claimed: [],
			alreadyInProgress: ["MP-1"],
		});
		expect(await ok(ws, ["status"], "status")).toMatchObject({
			ticket: { id: "MP-1" },
		});
		expect(
			await ok(ws, ["status", "MP-3", "--set", "in-progress"], "status"),
		).toMatchObject({
			ticket: { id: "MP-3", localStatus: "in-progress" },
			changed: { localStatus: { from: "pending", to: "in-progress" } },
		});
		expect(await ok(ws, ["estimate", "MP-1", "2.5"], "estimate")).toMatchObject(
			{ id: "MP-1", estimate: { hours: 2.5 }, cleared: false },
		);
		expect(await ok(ws, ["comment", "MP-1", "-m", "note"], "comment")).toEqual({
			id: "MP-1",
			title: "First",
			sourceId: "MP-1",
			commented: true,
			length: 4,
		});
		expect(
			await ok(ws, ["edit", "MP-1", "--title", "Renamed"], "edit"),
		).toMatchObject({ id: "MP-1", changed: ["title"] });
		expect(
			await ok(ws, ["assign", "MP-1", "-a", "alice"], "assign"),
		).toMatchObject({ id: "MP-1", assignee: { key: "alice" } });

		const opened = await ok(
			ws,
			["order", "open", "app/2026-01-01-a"],
			"order open",
		);
		expect(opened).toMatchObject({
			order: { id: "app/2026-01-01-a", stage: "open" },
		});
		const id = "app/2026-01-01-a";
		expect(
			await ok(ws, ["claim", "MP-2", "--order", id], "claim"),
		).toMatchObject({
			claimed: [{ id: "MP-2" }],
			order: { id, added: ["MP-2"] },
		});
		expect(await ok(ws, ["order", "list"], "order list")).toMatchObject({
			orders: [{ id, stage: "open", tickets: [{ id: "MP-2" }] }],
		});
		expect(await ok(ws, ["order", "show", id], "order show")).toMatchObject({
			order: { id },
		});
		expect(
			await ok(
				ws,
				["order", "train", id, "--branch", "train/a"],
				"order train",
			),
		).toMatchObject({ order: { train: { branch: "train/a" } } });
		expect(
			await ok(
				ws,
				["order", "set", id, "MP-2", "--head", "abc1234", "--review", "ok"],
				"order set",
			),
		).toMatchObject({ ticket: { id: "MP-2", head: "abc1234" } });
		expect(
			await ok(ws, ["order", "review", id, "MP-2"], "order review"),
		).toMatchObject({ moved: ["MP-2"] });
		expect(
			await ok(
				ws,
				["order", "seal", id, "--gated-head", "abc1234"],
				"order seal",
			),
		).toMatchObject({ order: { stage: "sealed" }, forced: [] });
		const exported = await ok(ws, ["order", "export", id], "order export");
		expect(exported.block).toContain("ttt-order");
		expect(
			await ok(
				ws,
				["order", "close", id, "--merged", "def5678", "--dry-run"],
				"order close",
			),
		).toMatchObject({ dryRun: true, alreadyClosed: false });
		expect(
			await ok(
				ws,
				["order", "close", id, "--merged", "def5678"],
				"order close",
			),
		).toMatchObject({
			order: { stage: "closed" },
			results: [{ id: "MP-2", ok: true }],
		});
		expect(await ok(ws, ["order"], "order")).toHaveProperty("help");

		expect(await ok(ws, ["done", "MP-1", "-m", "fixed"], "done")).toMatchObject(
			{
				tickets: [{ id: "MP-1", outcome: "done" }],
				message: "fixed",
			},
		);
		expect(await ok(ws, ["cancel", "MP-4", "--yes"], "cancel")).toMatchObject({
			id: "MP-4",
			canceled: true,
		});
		expect(await ok(ws, ["sync"], "sync")).toEqual({
			source: "local",
			synced: false,
			reason: "local-board",
		});
		const skills = await ok(ws, ["skills"], "skills");
		expect(skills.skills).toContainEqual(
			expect.objectContaining({ name: "managing-linear-tasks" }),
		);
		expect(
			await ok(ws, ["skill", "managing-linear-tasks"], "skill"),
		).toMatchObject({ name: "managing-linear-tasks", page: null });
		expect((await ok(ws, ["capabilities"], "capabilities")).features).toContain(
			"json",
		);
		expect(await ok(ws, ["config", "show"], "config show")).toMatchObject({
			source: "local",
			team: "mp",
		});
		expect(
			await ok(ws, ["migrate", "--to", "linear", "--dry-run"], "migrate", {
				LINEAR_API_KEY: "test-key",
			}),
		).toMatchObject({ to: "linear", dryRun: true, migrated: false });

		// Commands this source refuses, or that need flags: their error envelope
		await fails(ws, ["label", "list"], "label list", "refused");
		await fails(ws, ["config", "status"], "config status", "refused");
		await fails(ws, ["handoff", "MP-1"], "handoff", "usage");
	}, 120_000);

	test("config paths and label list keep the documents pi-team-work reads", async () => {
		const ws = await makeLocalWorkspace();
		const paths = parseOne(await ttt(ws, ["config", "paths", "--json"]));
		expect(Object.keys(paths as object).sort()).toEqual([
			"cache",
			"config",
			"cycle",
			"env",
			"local",
			"project",
			"store",
		]);
		// The work store's folder: the personal folder's work/
		expect((paths as { store: string }).store).toBe(
			path.join(path.dirname((paths as { config: string }).config), "work"),
		);
		const gh = makeGitHubWorkspace({});
		const labels = await runCli(gh, CLI, ["label", "list", "--json"]);
		expect(labels.exitCode, labels.stderr).toBe(0);
		expect(Array.isArray(parseOne(labels))).toBe(true);
	});
});

describe("exit codes", () => {
	test("each failure exits with its code, in text and JSON mode alike", async () => {
		const ws = await makeLocalWorkspace();
		await ttt(ws, ["create", "-t", "One", "-a", "alice", "--no-interactive"]);

		const unknown = await fails(ws, ["bogus"], "bogus", "usage");
		expect(unknown.message).toContain("Unknown command: bogus");
		await fails(ws, ["status", "MP-1", "--set", "sideways"], "status", "usage");
		await fails(ws, ["claim", "next", "0"], "claim", "usage");
		const missing = await fails(ws, ["show", "MP-99"], "show", "not_found");
		expect(missing.details).toEqual({ id: "MP-99" });
		await fails(ws, ["claim", "MP-99"], "claim", "not_found");
		await fails(
			ws,
			["order", "show", "app/2026-01-01-z"],
			"order show",
			"not_found",
		);
		await fails(ws, ["label", "list"], "label list", "refused");
		await fails(
			ws,
			["order", "seal", "app/2026-01-01-a", "--gated-head", "abc1234"],
			"order seal",
			"not_found",
		);

		// A handed-off copy and its own export: importing it would drop writes
		const id = "app/2026-01-01-a";
		await ttt(ws, ["order", "open", id]);
		const exported = await ttt(ws, ["order", "export", id, "--handoff"]);
		const block = path.join(ws.project, "order.md");
		writeFileSync(block, exported.stdout);
		await fails(ws, ["order", "import", block], "order import", "conflict");
	}, 60_000);

	test("missing credentials exit 5, a failing tracker API exits 6", async () => {
		const linear = makeLinearWorkspace({});
		const noKey = await runCli(linear, CLI, ["sync", "--json"], {
			LINEAR_API_KEY: "",
		});
		expect(noKey.exitCode, noKey.stderr).toBe(EXIT_CODES.auth);
		expect(envelope(noKey).error?.code).toBe("auth");

		const gh = makeGitHubWorkspace({
			3: { title: "Three", state: "open", labels: [] },
		});
		const shown = await runCli(gh, CLI, [
			"show",
			"SKALD-3",
			"--remote",
			"--json",
		]);
		expect(shown.exitCode, shown.stderr).toBe(0);
		expect(
			(envelope(shown).data as { ticket: { link?: string } }).ticket.link,
		).toBe("ticket:SKALD-3");
		for (const [status, code] of [
			["502", "network"],
			["429", "network"],
			["401", "auth"],
		] as const) {
			const run = await runCli(gh, CLI, ["sync", "SKALD-3", "--json"], {
				MOCK_FORGE_FAIL_ISSUE: `3:${status}`,
			});
			expect(run.exitCode, run.stderr).toBe(EXIT_CODES[code]);
			expect(envelope(run).error?.code).toBe(code);
		}
	}, 60_000);
});

describe("no prompts with --json or without a terminal", () => {
	test("a step that would ask exits 4 and says what it would ask", async () => {
		const ws = await makeLocalWorkspace();
		for (const title of ["One", "Two"]) {
			await ttt(ws, ["create", "-t", title, "-a", "alice", "--no-interactive"]);
		}
		const cancel = await fails(
			ws,
			["cancel", "MP-1"],
			"cancel",
			"needs_confirmation",
		);
		expect(cancel.details).toEqual({
			prompt: {
				kind: "confirm",
				message: "Cancel MP-1 (One)?",
				default: false,
			},
		});
		const pick = await fails(ws, ["claim"], "claim", "needs_confirmation");
		expect(pick.details?.prompt).toMatchObject({
			kind: "checkbox",
			choices: [{ value: "MP-1" }, { value: "MP-2" }],
		});

		await ttt(ws, ["claim", "MP-1", "MP-2"]);
		const done = await fails(ws, ["done"], "done", "needs_confirmation");
		expect(done.details?.prompt).toMatchObject({
			kind: "select",
			choices: [{ value: "MP-1" }, { value: "MP-2" }],
		});
		const estimate = await fails(
			ws,
			["estimate", "MP-1"],
			"estimate",
			"needs_confirmation",
		);
		expect(estimate.details?.prompt).toMatchObject({ kind: "input" });
		const title = await fails(ws, ["create"], "create", "needs_confirmation");
		expect(title.details?.prompt).toMatchObject({
			kind: "input",
			message: "Issue title:",
		});
		await fails(
			ws,
			["init", "--source", "local", "--team", "MP", "--user", "Alice"],
			"init",
			"needs_confirmation",
		);

		// The flag answers: nothing is asked
		expect(await ok(ws, ["cancel", "MP-2", "--yes"], "cancel")).toMatchObject({
			canceled: true,
		});
	}, 60_000);
});

describe("credentials never reach a JSON document", () => {
	test("a planted token the output would echo is redacted", async () => {
		const ws = await makeLocalWorkspace();
		const token = PLANTED.GH_TOKEN;
		const created = await ok(
			ws,
			["create", "-t", `leak ${token}`, "--no-interactive"],
			"create",
		);
		expect(created).toMatchObject({ ticket: { title: "leak [redacted]" } });
		const skill = await ttt(ws, ["skill", PLANTED.TRELLO_TOKEN, "--json"]);
		noSecrets(skill);
		expect(envelope(skill).error?.message).toContain("[redacted]");
		const header = await ttt(ws, [
			"comment",
			"MP-1",
			"-m",
			"Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123",
			"--json",
		]);
		expect(header.exitCode).toBe(0);
		// Not a secret ttt holds: the user's comment is not masked. Only the
		// ticket's title, planted above, is
		const { title, ...rest } = JSON.parse(header.stdout).data;
		expect(title).toBe("leak [redacted]");
		expect(JSON.stringify(rest) + header.stderr).not.toContain("[redacted]");
	});
});

describe("ttt via a Linear workspace", () => {
	test("claim exits 8 when someone else holds the ticket at the source", async () => {
		const ws: LinearWorkspace = makeLinearWorkspace(
			{ "MP-1": { state: "s-progress", assigneeId: "u-alice" } },
			{ localIds: ["MP-1"] },
		);
		const run = await runCli(ws, CLI, ["claim", "MP-1", "--json"]);
		expect(run.exitCode, run.stderr).toBe(EXIT_CODES.conflict);
		expect(envelope(run).error).toMatchObject({
			code: "conflict",
			details: { taken: [{ id: "MP-1" }] },
		});
	});

	test("F005: a comment Linear answers success=false is refused, never reported posted", async () => {
		const ws: LinearWorkspace = makeLinearWorkspace(
			{ "MP-1": { state: "s-progress" } },
			{ localIds: ["MP-1"] },
		);
		const env = { MOCK_LINEAR_REFUSE_COMMENT: "MP-1" };
		const json = await runCli(
			ws,
			CLI,
			["comment", "MP-1", "-m", "hello", "--json"],
			env,
		);
		expect(json.exitCode, json.stderr).toBe(EXIT_CODES.refused);
		const doc = envelope(json);
		expect(doc).toMatchObject({ ok: false, error: { code: "refused" } });
		expect(JSON.stringify(doc)).not.toContain('"commented":true');
		const text = await runCli(ws, CLI, ["comment", "MP-1", "-m", "hello"], env);
		expect(text.exitCode).toBe(EXIT_CODES.refused);
		expect(text.stdout).not.toContain("Comment added");
	});
});

describe("F001: stderr carries no credential in --json mode", () => {
	test("skill and cancel echo a planted token on neither stream", async () => {
		const ws = await makeLocalWorkspace();
		for (const args of [
			["skill", PLANTED.TRELLO_API_KEY],
			["cancel", PLANTED.GH_TOKEN, "--yes"],
			["cancel", `MP-${PLANTED.TRELLO_TOKEN}`, "--yes"],
		]) {
			const run = await ttt(ws, [...args, "--json"]);
			expect(run.exitCode).not.toBe(0);
			expect(run.stderr.length).toBeGreaterThan(0);
			for (const secret of SECRETS) {
				expect(run.stdout).not.toContain(secret);
				expect(run.stderr).not.toContain(secret);
			}
			envelope(run);
		}
	});
});

describe("F002: the final strings of both streams are scrubbed", () => {
	test("encoded known credentials never reach stdout or stderr; one under 8 characters is not masked", async () => {
		const ws = await makeLocalWorkspace();
		const encoded = "s3cr/et+v@l=ue#9 &x";
		const short = "Zq7w";
		const env = { LINEAR_API_KEY: encoded, GITLAB_TOKEN: short };
		const title = `leak ${encodeURIComponent(encoded)} ${short} ${JSON.stringify(encoded)}`;
		const created = await ttt(
			ws,
			["create", "-t", title, "--no-interactive", "--json"],
			env,
		);
		const bad = await ttt(
			ws,
			["show", `${encodeURIComponent(encoded)}-${short}`, "--json"],
			env,
		);
		for (const run of [created, bad]) {
			envelope(run);
			for (const stream of [run.stdout, run.stderr]) {
				expect(stream).not.toContain(encodeURIComponent(encoded));
				expect(stream).not.toContain("s3cr");
			}
		}
		expect(created.stdout).toContain(` ${short} `);
	});
});

describe("F007: a usage error prints the envelope and exits 2", () => {
	test("an inherited property name is an unknown command, an unknown option a usage error", async () => {
		const ws = await makeLocalWorkspace();
		for (const args of [
			["constructor", "arg"],
			["toString"],
			["__proto__", "x"],
			["hasOwnProperty", "list"],
			["label", "list", "--bogus"],
			["label", "create", "x", "--colour", "red"],
		]) {
			const json = await ttt(ws, [...args, "--json"]);
			expect({ args, exitCode: json.exitCode }).toEqual({
				args,
				exitCode: EXIT_CODES.usage,
			});
			expect(envelope(json)).toMatchObject({
				ok: false,
				error: { code: "usage" },
			});
			const text = await ttt(ws, args);
			expect({ args, exitCode: text.exitCode }).toEqual({
				args,
				exitCode: EXIT_CODES.usage,
			});
		}
	}, 60_000);
});

describe("R2-F002: the pre-3.22 documents keep every byte", () => {
	/** Separators and keys of `line` that no value contains. */
	function fragments(line: string): string[] {
		const doc = JSON.parse(line);
		const values: string[] = [];
		JSON.stringify(doc, (_k, v) => {
			if (typeof v === "string") values.push(v);
			return v;
		});
		const found = [
			...[...line.matchAll(/[,{]"[A-Za-z_]+":"?/g)].map((m) => m[0]),
			...[...line.matchAll(/([A-Za-z_]{5,})":/g)].map((m) => m[1]),
		].filter((f) => f.length >= 4 && !values.some((v) => v.includes(f)));
		return [...new Set(found)].slice(0, 4);
	}

	type Vars = Record<string, string>;
	let localWs: LocalWorkspace | undefined;
	let githubWs: LinearWorkspace | undefined;
	const runs: [string, (vars: Vars) => Promise<CliResult>][] = [
		[
			"config paths",
			async (vars) => {
				// Read-only: one workspace for both runs, so the paths match
				localWs ??= await makeLocalWorkspace();
				return runLocal(localWs, CLI, ["config", "paths", "--json"], vars);
			},
		],
		[
			"label list",
			(vars) => {
				githubWs ??= makeGitHubWorkspace({});
				return runCli(githubWs, CLI, ["label", "list", "--json"], vars);
			},
		],
		[
			"init",
			(vars) => {
				const ws = makeGitHubWorkspace({}, { bare: true });
				return runCli(
					ws,
					CLI,
					[
						"init",
						"--source",
						"github",
						"--repo",
						GITHUB_REPO,
						"--auth",
						"cli",
						"--create-labels",
						"--json",
						"--force",
					],
					vars,
					undefined,
					ws.dir,
				);
			},
		],
		[
			"init --resolve",
			(vars) => {
				const ws = makeTrelloWorkspace({});
				for (const name of ["config.toon", "local.toon", "cycle.toon"]) {
					rmSync(path.join(ws.dir, name), { force: true });
				}
				return runCli(
					ws,
					CLI,
					[
						"init",
						"--source",
						"trello",
						"--team-id=board-1",
						"--user-id=me",
						"--resolve",
						"--json",
					],
					{ MOCK_TRELLO_ID_COLLISION: "1", ...vars },
					undefined,
					ws.dir,
				);
			},
		],
	];

	for (const [name, run] of runs) {
		test(`${name}: a credential equal to its syntax or a key changes no byte`, async () => {
			const baseline = await run({});
			expect(baseline.exitCode, baseline.stderr).toBe(0);
			const found = fragments(baseline.stdout.trim());
			expect(found.length).toBeGreaterThan(0);
			for (const fragment of found) {
				const planted = await run({ LINEAR_CLIENT_SECRET: fragment });
				expect({ fragment, stdout: planted.stdout }).toEqual({
					fragment,
					stdout: baseline.stdout,
				});
			}
		}, 60_000);
	}
});

describe("R3-F002: keys of a user-keyed map never carry a credential", () => {
	test("config show prints only the schema's keys", async () => {
		const ws = await makeLocalWorkspace();
		const paths = parseOne(await ttt(ws, ["config", "paths", "--json"])) as {
			config: string;
		};
		const config = decode(readFileSync(paths.config, "utf8")) as Record<
			string,
			unknown
		>;
		const transitions = {
			...(config.status_transitions as Record<string, string>),
			[PLANTED.GH_TOKEN]: "Todo",
			[`x-${PLANTED.MY_SERVICE_TOKEN}`]: "Todo",
			MY_DEPLOY_TOKEN: "Todo",
			client_secret: "Todo",
		};
		writeFileSync(
			paths.config,
			encode({ ...config, status_transitions: transitions }),
		);
		// config status writes the same map back, marked the same way, but
		// runs only on Linear and only at a terminal
		for (const [args, command] of [
			[["config", "show"], "config show"],
		] as const) {
			const run = await ttt(ws, [...args, "--json"]);
			expect(run.exitCode, run.stderr).toBe(0);
			for (const secret of SECRETS) {
				expect(run.stdout).not.toContain(secret);
				expect(run.stderr).not.toContain(secret);
			}
			const doc = envelope(run);
			expect(doc.command).toBe(command);
			const keys = Object.keys(
				(doc.data as { statusTransitions: Record<string, string> })
					.statusTransitions,
			);
			// A fixed schema: keys outside it are not printed at all
			expect(keys.sort()).toEqual(["done", "in_progress", "testing", "todo"]);
		}
	}, 60_000);
});

describe("R4-F002: config show --json walks the user's map at every depth", () => {
	test("nested credential keys are masked, placeholders unique", async () => {
		const ws = await makeLocalWorkspace();
		const linearKey = "lin_api_PLANTEDlinearKEY0123456789";
		const paths = parseOne(await ttt(ws, ["config", "paths", "--json"])) as {
			config: string;
		};
		const config = decode(readFileSync(paths.config, "utf8")) as Record<
			string,
			unknown
		>;
		const transitions = {
			...(config.status_transitions as Record<string, unknown>),
			extra: { [linearKey]: "x" },
			testing: {
				[linearKey]: "Review",
				"[redacted]": "kept",
				deep: { MY_DEPLOY_TOKEN: "y", list: [{ client_secret: "z" }] },
			},
		};
		writeFileSync(
			paths.config,
			encode({ ...config, status_transitions: transitions }),
		);
		const run = await ttt(ws, ["config", "show", "--json"], {
			LINEAR_API_KEY: linearKey,
		});
		expect(run.exitCode, run.stderr).toBe(0);
		for (const stream of [run.stdout, run.stderr]) {
			expect(stream).not.toContain(linearKey);
			expect(stream).not.toContain("MY_DEPLOY_TOKEN");
			expect(stream).not.toContain("client_secret");
		}
		const st = (
			envelope(run).data as { statusTransitions: Record<string, unknown> }
		).statusTransitions;
		expect(Object.keys(st).sort()).toEqual([
			"done",
			"in_progress",
			"testing",
			"todo",
		]);
		expect(st.testing).toEqual({
			"[redacted]": "kept",
			"[redacted 2]": "[redacted]",
			deep: {
				"[redacted]": "[redacted]",
				list: [{ "[redacted]": "[redacted]" }],
			},
		});
	}, 60_000);
});

describe("R5-F001: user text stays; only the secrets ttt holds are masked", () => {
	test("create and cancel --json: a known token is masked, header-like text stays", async () => {
		const ws = await makeLocalWorkspace();
		const plain = "Authorization: add unit tests";
		const created = await ttt(ws, [
			"create",
			"-t",
			plain,
			"--no-interactive",
			"--json",
		]);
		expect(created.exitCode, created.stderr).toBe(0);
		const ticket = envelope(created).data?.ticket as {
			id: string;
			title: string;
		};
		expect(ticket.title).toBe(plain);
		const asked = await ttt(ws, ["cancel", ticket.id, "--json"]);
		expect(asked.exitCode).toBe(EXIT_CODES.needs_confirmation);
		const prompt = envelope(asked).error?.details?.prompt as {
			message: string;
		};
		expect(prompt.message).toContain(plain);

		const leaky = `leak ${PLANTED.GH_TOKEN} and https://x.test/?t=${encodeURIComponent(PLANTED.TRELLO_TOKEN)}`;
		const second = await ttt(ws, [
			"create",
			"-t",
			leaky,
			"--no-interactive",
			"--json",
		]);
		expect(second.exitCode, second.stderr).toBe(0);
		const id = (envelope(second).data?.ticket as { id: string }).id;
		const asked2 = await ttt(ws, ["cancel", id, "--json"]);
		const prompt2 = envelope(asked2).error?.details?.prompt as {
			message: string;
		};
		expect(prompt2.message).toContain("leak [redacted]");
		for (const stream of [
			second.stdout,
			second.stderr,
			asked2.stdout,
			asked2.stderr,
		]) {
			expect(stream).not.toContain(PLANTED.GH_TOKEN);
			expect(stream).not.toContain(PLANTED.TRELLO_TOKEN);
		}
		// An error message that echoes a known token
		const missing = await ttt(ws, ["status", PLANTED.GH_TOKEN, "--json"]);
		expect(missing.exitCode).not.toBe(0);
		expect(envelope(missing).ok).toBe(false);
		for (const stream of [missing.stdout, missing.stderr]) {
			expect(stream).not.toContain(PLANTED.GH_TOKEN);
		}
	}, 60_000);

	test("a label named like a header comes out unchanged", async () => {
		const gh = makeGitHubWorkspace(
			{},
			{ state: { labels: ["Authorization: review", "bug"] } },
		);
		const labels = await runCli(gh, CLI, ["label", "list", "--json"], PLANTED);
		expect(labels.exitCode, labels.stderr).toBe(0);
		const names = (parseOne(labels) as { name: string }[]).map((l) => l.name);
		expect(names).toContain("Authorization: review");
	}, 60_000);

	test("config paths --json returns a real path that holds 'Authorization:'", async () => {
		const base = mkdtempSync(path.join(tmpdir(), "ttt-r5-"));
		const project = path.join(base, "Authorization: Basic dXNlcg==", "proj");
		mkdirSync(path.join(project, ".ttt"), { recursive: true });
		const ws: LocalWorkspace = {
			project,
			dir: path.join(project, ".ttt"),
			statePath: path.join(base, "mock-linear.json"),
			logPath: path.join(base, "requests.jsonl"),
		};
		writeFileSync(ws.statePath, JSON.stringify({ issues: {} }));
		writeFileSync(ws.logPath, "");
		const init = await runLocal(ws, "init.ts", [
			"--source",
			"local",
			"--team",
			"MP",
			"--user",
			"Alice",
			"-y",
		]);
		expect(init.exitCode, init.stderr).toBe(0);
		const paths = parseOne(await ttt(ws, ["config", "paths", "--json"])) as {
			project: string;
		};
		expect([
			path.join(project, ".ttt", "project.toon"),
			path.join(realpathSync(project), ".ttt", "project.toon"),
		]).toContain(paths.project);
	}, 60_000);
});

describe("R5-F002: config show masks a sensitive key's whole subtree", () => {
	test("testing → DEPLOY_TOKEN → LINEAR_API_KEY prints no inner key", async () => {
		const ws = await makeLocalWorkspace();
		const linearKey = "lin_api_PLANTEDsubtreeKEY0123456789";
		const paths = parseOne(await ttt(ws, ["config", "paths", "--json"])) as {
			config: string;
		};
		const config = decode(readFileSync(paths.config, "utf8")) as Record<
			string,
			unknown
		>;
		writeFileSync(
			paths.config,
			encode({
				...config,
				status_transitions: {
					...(config.status_transitions as Record<string, unknown>),
					testing: { DEPLOY_TOKEN: { [linearKey]: "Review" } },
				},
			}),
		);
		const run = await ttt(ws, ["config", "show", "--json"], {
			LINEAR_API_KEY: linearKey,
		});
		expect(run.exitCode, run.stderr).toBe(0);
		for (const stream of [run.stdout, run.stderr]) {
			expect(stream).not.toContain(linearKey);
			expect(stream).not.toContain("DEPLOY_TOKEN");
		}
		const st = (
			envelope(run).data as { statusTransitions: Record<string, unknown> }
		).statusTransitions;
		expect(st.testing).toEqual({ "[redacted]": "[redacted]" });
	}, 60_000);
});
