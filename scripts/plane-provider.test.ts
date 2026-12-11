import { expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decode, encode } from "@toon-format/toon";
import { personalDir } from "./lib/personal-paths.js";
import {
	ALICE,
	BOB,
	DEV,
	FIRST,
	PAT,
	planeFixture,
	QA,
	SECOND,
	STARTED,
	TODO,
} from "./test-support/plane-provider-fixture.cases.js";
import type { Config, CycleData } from "./utils.js";

const CLI = path.join(import.meta.dir, "../bin/cli.ts");

async function run(
	root: string,
	args: string[],
	variables: Record<string, string> = {},
) {
	const child = Bun.spawn([process.execPath, CLI, ...args], {
		cwd: root,
		env: { HOME: root, PATH: process.env.PATH, ...variables },
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);
	expect(stdout + stderr).not.toContain(PAT);
	return { code, stdout, stderr };
}

function json(result: Awaited<ReturnType<typeof run>>, code = "ok") {
	const out = JSON.parse(result.stdout);
	if (code === "ok") {
		expect(result.code, result.stderr).toBe(0);
		expect(out.ok).toBe(true);
		return out.data;
	}
	expect(result.code, result.stderr).not.toBe(0);
	expect(out).toMatchObject({ ok: false, error: { code } });
	return out.error;
}

async function fixture(
	body: (f: ReturnType<typeof planeFixture>, root: string) => Promise<void>,
) {
	const root = mkdtempSync(path.join(tmpdir(), "ttt-plane-"));
	const api = planeFixture();
	try {
		await body(api, root);
	} finally {
		api.close();
		rmSync(root, { recursive: true, force: true });
	}
}

function initArgs(origin: string) {
	return [
		"init",
		"--source",
		"plane",
		"--workspace",
		"lab",
		"--project",
		"DEV",
		"--base-url",
		origin,
		"-y",
		"--json",
	];
}

function work(root: string) {
	const cwd = path.join(root, "work");
	mkdirSync(cwd);
	const base = path.join(cwd, ".ttt");
	const personal = personalDir(base, path.join(root, ".config/ttt"));
	const runAt = (args: string[], pat = PAT) =>
		run(cwd, args, { HOME: root, PLANE_API_KEY: pat });
	return {
		cwd,
		base,
		run: runAt,
		config: path.join(personal, "config.toon"),
		local: path.join(personal, "local.toon"),
		cycle: path.join(base, "cycle.toon"),
		init: (origin: string, extra: string[] = []) =>
			runAt([...initArgs(origin), ...extra]),
	};
}

function retainedOrder(base: string) {
	const dir = path.join(base, "orders/old-tracker");
	mkdirSync(dir, { recursive: true });
	const file = path.join(dir, "2026-11-30-a.toon");
	const snapshot = `id: old-tracker/2026-11-30-a
owner: tester@box
stage: open
rev: 1
train:
tickets[1]:
  - id: DEV-1
    state: in-progress
    tests[0]:
log[1]{at,by,event}:
  "2026-11-30T01:00:00.000Z",tester@box,opened
`;
	writeFileSync(file, snapshot);
	return () => expect(readFileSync(file, "utf8")).toBe(snapshot);
}

function readToon<T>(file: string): T {
	return decode(readFileSync(file, "utf8"), { strict: false }) as unknown as T;
}

test("offline capabilities advertise Plane", async () => {
	const root = mkdtempSync(path.join(tmpdir(), "ttt-plane-"));
	try {
		const result = await run(root, ["capabilities", "--toon"]);
		expect(result.code, result.stderr).toBe(0);
		expect(decode(result.stdout)).toMatchObject({
			sources: expect.arrayContaining(["plane"]),
			workspace: null,
		});
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("private PAT init, offline capabilities, paginated pull and exact remote/cached reads", () =>
	fixture(async (api, root) => {
		const ws = work(root);
		expect(json(await ws.init(`${api.origin}/`))).toMatchObject({
			initialized: true,
			source: "plane",
			shared: false,
			user: ALICE,
		});
		const config = readToon<Config>(ws.config);
		expect(config.source?.plane).toEqual({
			base_url: api.origin,
			workspace: "lab",
			project_id: DEV,
			key: "DEV",
			actor_id: ALICE,
		});
		expect(
			readFileSync(ws.config, "utf8") + readFileSync(ws.local, "utf8"),
		).not.toContain(PAT);
		const count = api.requests.length;
		const caps = decode((await ws.run(["capabilities", "--toon"], "")).stdout);
		expect(caps).toEqual(json(await ws.run(["capabilities", "--json"], "")));
		expect(caps).toMatchObject({
			features: expect.arrayContaining(["risk-declaration"]),
			workspace: {
				source: "plane",
				project: "lab/DEV",
				auth: "pat",
				capabilities: {
					claims: true,
					parents: false,
					reviews: false,
					cancels: false,
				},
			},
		});
		expect(api.requests).toHaveLength(count);
		expect(json(await ws.run(["sync", "--all", "--json"]))).toMatchObject({
			source: "plane",
			count: 1,
			tickets: [{ id: "DEV-1" }],
		});
		expect(api.requests.some((r) => r.search.includes("cursor="))).toBe(true);
		expect(
			json(await ws.run(["show", "dev-1", "--remote", "--json"])),
		).toMatchObject({ remote: true, ticket: { id: "DEV-1", sourceId: FIRST } });
		expect(json(await ws.run(["show", "DEV-1", "--json"], ""))).toMatchObject({
			remote: false,
			ticket: { id: "DEV-1" },
		});
		expect(
			json(
				await ws.run(["show", "--remote", "--user", "unassigned", "--json"]),
			),
		).toMatchObject({ count: 1, tickets: [{ id: "DEV-2" }] });
		expect(api.writes()).toEqual([]);
		expect(api.forwarded()).toBe(0);
	}));

test("hostile target and ticket inputs refuse before network; checkout settings cannot authorize a PAT", () =>
	fixture(async (api, root) => {
		const ws = work(root);
		json(await ws.init(`${api.origin}/../../other`), "usage");
		json(await ws.init(api.origin, ["--share-project"]), "refused");
		json(await ws.init(api.origin, ["--user", BOB]), "usage");
		expect(api.requests).toEqual([]);
		json(await ws.init(api.origin));
		const start = api.requests.length;
		for (const args of [
			["comment", "QA-1", "-m", "x"],
			["show", "../DEV-1", "--remote"],
			["sync", "--update"],
			["claim", "next"],
			["claim", "DEV-1", "--order", "auto"],
		]) {
			const out = await ws.run([...args, "--json"]);
			expect(out.code, out.stderr).not.toBe(0);
		}
		expect(api.requests).toHaveLength(start);
		const untrusted = path.join(root, "untrusted");
		mkdirSync(path.join(untrusted, ".ttt"), { recursive: true });
		writeFileSync(
			path.join(untrusted, ".ttt/config.toon"),
			readFileSync(ws.config),
		);
		writeFileSync(
			path.join(untrusted, ".ttt/local.toon"),
			readFileSync(ws.local),
		);
		json(
			await run(untrusted, ["show", "DEV-1", "--remote", "--json"], {
				HOME: root,
				PLANE_API_KEY: PAT,
			}),
			"refused",
		);
		expect(api.requests).toHaveLength(start);
	}));

test("cache rows are not shown after origin, workspace, project or identity changes", () =>
	fixture(async (api, root) => {
		const ws = work(root);
		json(await ws.init(api.origin));
		json(await ws.run(["sync", "--json"]));
		const config = readToon<Config>(ws.config);
		const plane = config.source?.plane;
		expect(plane).toBeDefined();
		const start = api.requests.length;
		for (const part of [
			{ base_url: "https://elsewhere.invalid" },
			{ workspace: "other" },
			{ project_id: QA },
		]) {
			writeFileSync(
				ws.config,
				encode({
					...config,
					source: { ...config.source, plane: { ...plane, ...part } },
				}),
			);
			json(await ws.run(["show", "DEV-1", "--json"], ""), "not_found");
		}
		writeFileSync(ws.config, encode(config));
		const cycle = readToon<CycleData>(ws.cycle);
		Object.assign(cycle.tasks[0], { sourceId: SECOND, linearId: SECOND });
		writeFileSync(ws.cycle, encode(cycle));
		json(await ws.run(["show", "DEV-1", "--json"], ""), "not_found");
		expect(api.requests).toHaveLength(start);
	}));

test("claim and show read Plane Cloud's member-object assignees", () =>
	fixture(async (api, root) => {
		// Live Plane Cloud (2026-12) returns assignees as member objects; the
		// claim used to write, fail its readback, and report the issue unchanged.
		api.flags.expandAssignees = true;
		const ws = work(root);
		json(await ws.init(api.origin));
		json(await ws.run(["sync", "--json"]));
		api.first.assignees = [];
		expect(json(await ws.run(["claim", "DEV-1", "--json"]))).toMatchObject({
			claimed: [{ id: "DEV-1", localStatus: "in-progress" }],
		});
		expect(api.first).toMatchObject({ state: STARTED, assignees: [ALICE] });
		const shown = json(await ws.run(["show", "DEV-1", "--remote", "--json"]));
		expect(JSON.stringify(shown)).toContain("DEV-1");
	}));

test("claim only writes to the exact issue for the authenticated owner", () =>
	fixture(async (api, root) => {
		const ws = work(root);
		json(await ws.init(api.origin));
		json(await ws.run(["sync", "--json"]));
		for (const exact of [{ project: QA }, { sequence_id: 2 }, { id: SECOND }]) {
			api.flags.exact = exact;
			json(await ws.run(["claim", "DEV-1", "--json"]), "conflict");
			json(
				await ws.run(["comment", "DEV-1", "-m", "refuse", "--json"]),
				"conflict",
			);
		}
		api.flags.exact = undefined;
		const local = readFileSync(ws.local, "utf8");
		writeFileSync(ws.local, local.replace(ALICE, BOB));
		json(await ws.run(["comment", "DEV-1", "-m", "refuse", "--json"]), "auth");
		writeFileSync(ws.local, local);
		api.flags.viewer = BOB;
		json(await ws.run(["claim", "DEV-1", "--json"]), "auth");
		json(await ws.run(["comment", "DEV-1", "-m", "refuse", "--json"]), "auth");
		api.flags.viewer = ALICE;
		api.first.assignees = [BOB];
		json(await ws.run(["claim", "DEV-1", "--json"]), "conflict");
		api.first.assignees = [];
		json(await ws.run(["claim", "DEV-1", "--dry-run", "--json"]));
		expect(api.writes()).toEqual([]);
		expect(json(await ws.run(["claim", "DEV-1", "--json"]))).toMatchObject({
			claimed: [{ id: "DEV-1", localStatus: "in-progress" }],
		});
		expect(api.first).toMatchObject({ state: STARTED, assignees: [ALICE] });
		expect(api.writes()).toEqual([
			{
				method: "PATCH",
				pathname: `/api/v1/workspaces/lab/projects/${DEV}/work-items/${FIRST}/`,
				search: "",
				body: { state: STARTED, assignees: [ALICE] },
			},
		]);
	}));

test("credential failures, redirects, and responses containing credentials fail closed", () =>
	fixture(async (api, root) => {
		const ws = work(root);
		api.flags.denied = true;
		json(await ws.init(api.origin), "auth");
		api.flags.denied = false;
		api.flags.redirect = true;
		json(await ws.init(api.origin), "refused");
		expect(api.forwarded()).toBe(0);
		api.flags.redirect = false;
		json(await ws.init(api.origin));
		api.flags.exact = { name: PAT };
		json(await ws.run(["show", "DEV-1", "--remote", "--json"]), "refused");
		expect(api.writes()).toEqual([]);
	}));

test("ambiguous claim and comment outcomes never replay writes", () =>
	fixture(async (api, root) => {
		const ws = work(root);
		json(await ws.init(api.origin));
		json(await ws.run(["sync", "--json"]));
		api.flags.losePatch = true;
		json(await ws.run(["claim", "DEV-1", "--json"]), "network");
		expect(readToon<CycleData>(ws.cycle).tasks[0].localStatus).toBe("pending");
		expect(api.first.state).not.toBe(TODO);
		expect(api.writes().map((r) => r.method)).toEqual(["PATCH"]);
		api.flags.loseComment = true;
		json(
			await ws.run(["comment", "DEV-1", "-m", "Only once <script>", "--json"]),
			"network",
		);
		expect(api.comments[0].comment_html).toContain("&lt;script&gt;");
		expect(api.writes().map((r) => r.method)).toEqual(["PATCH", "POST"]);
	}));

test("standalone handoff keeps the generic digest check and reads back the authenticated author", () =>
	fixture(async (api, root) => {
		const ws = work(root);
		const origin = path.join(root, "origin.git");
		const git = (...args: string[]) => {
			const invocation = Bun.spawnSync(["git", ...args], {
				cwd: ws.cwd,
				env: { HOME: root, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1" },
			});
			expect(invocation.exitCode, invocation.stderr.toString()).toBe(0);
			return invocation.stdout.toString().trim();
		};
		git("init", "--bare", origin);
		git("init", "-b", "work");
		git(
			"-c",
			"user.name=Fixture",
			"-c",
			"user.email=fixture@example.test",
			"commit",
			"--allow-empty",
			"-m",
			"Fixture",
		);
		git("remote", "add", "origin", origin);
		git("--git-dir", origin, "fetch", ws.cwd, "work:work");
		const head = git("rev-parse", "HEAD");
		json(await ws.init(api.origin));
		const orderUnchanged = retainedOrder(ws.base);
		const args = [
			"handoff",
			"DEV-1",
			"--branch",
			"work",
			"--head",
			head,
			"--next",
			"Verify fixture",
			"--risk",
			`light @ ${head} | scope: Plane fixture | signals: verified head`,
			"--json",
		];
		const preview = json(await ws.run([...args, "--dry-run"]));
		expect(preview).toMatchObject({
			posted: false,
			dryRun: true,
			target: {
				source: "plane",
				origin: api.origin,
				workspace: "lab",
				projectId: DEV,
				ticket: "DEV-1",
				sourceId: FIRST,
				actor: ALICE,
			},
		});
		const bad = await ws.run([
			...args,
			"--digest",
			"0".repeat(64),
			"--at",
			preview.at,
		]);
		expect(bad.code).not.toBe(0);
		expect(api.writes()).toEqual([]);
		const approved = [...args, "--digest", preview.digest, "--at", preview.at];
		api.flags.exact = { id: SECOND };
		json(await ws.run(approved), "conflict");
		expect(api.writes()).toEqual([]);
		api.flags.exact = undefined;
		expect(json(await ws.run(approved))).toMatchObject({ posted: true });
		expect(json(await ws.run(approved))).toMatchObject({
			posted: false,
			alreadyPosted: true,
		});
		const result = await ws.run(["show", "DEV-1", "--remote", "--toon"]);
		expect(result.code, result.stderr).toBe(0);
		expect(decode(result.stdout, { strict: false })).toMatchObject({
			handoffs: [{ by: ALICE, next: "Verify fixture" }],
		});
		expect(api.writes()).toHaveLength(1);
		orderUnchanged();
	}));

test("risk declaration confirmation binds the origin and deduplicates signed readbacks", () =>
	fixture(async (api, root) => {
		const ws = work(root);
		const other = planeFixture();
		try {
			json(await ws.init(api.origin));
			const orderUnchanged = retainedOrder(ws.base);
			const risk = `medium @ ${"a".repeat(40)} | scope: Plane preview | signals: scoped write`;
			const args = ["declare", "DEV-1", "--risk", risk, "--json"];
			const preview = json(await ws.run([...args, "--dry-run"]));
			const approved = [
				...args,
				"--digest",
				preview.digest,
				"--at",
				preview.at,
			];
			json(await ws.init(other.origin, ["--force"]));
			json(await ws.run(approved), "conflict");
			expect(other.writes()).toEqual([]);
			json(await ws.init(api.origin, ["--force"]));
			api.flags.loseComment = true;
			json(await ws.run(approved), "network");
			api.flags.loseComment = false;
			expect(json(await ws.run(approved))).toMatchObject({
				posted: false,
				alreadyPosted: true,
			});
			const nextRisk = risk.replace("medium", "heavy");
			const nextArgs = ["declare", "DEV-1", "--risk", nextRisk, "--json"];
			const nextPreview = json(await ws.run([...nextArgs, "--dry-run"]));
			expect(
				json(
					await ws.run([
						...nextArgs,
						"--digest",
						nextPreview.digest,
						"--at",
						nextPreview.at,
					]),
				),
			).toMatchObject({ posted: true });
			expect(json(await ws.run(approved))).toMatchObject({
				posted: false,
				alreadyPosted: true,
			});
			expect(
				json(await ws.run(["show", "DEV-1", "--remote", "--json"])),
			).toMatchObject({ risk: nextRisk });
			expect(api.writes()).toHaveLength(2);
			orderUnchanged();
		} finally {
			other.close();
		}
	}));

test("claim cannot write its result into a new target's same-number cache row", () =>
	fixture(async (api, root) => {
		const ws = work(root);
		const other = planeFixture();
		try {
			json(await ws.init(api.origin));
			json(await ws.run(["sync", "--json"]));
			let reached = () => {};
			let resume = () => {};
			const patch = new Promise<void>((resolve) => {
				reached = resolve;
			});
			const release = new Promise<void>((resolve) => {
				resume = resolve;
			});
			api.flags.beforePatchResponse = async () => {
				reached();
				await release;
			};
			const claim = ws.run(["claim", "DEV-1", "--json"]);
			try {
				await Promise.race([
					patch,
					claim.then((result) => {
						throw new Error(`Claim exited before PATCH: ${result.stderr}`);
					}),
				]);
				json(await ws.init(other.origin, ["--force"]));
				json(await ws.run(["sync", "--json"]));
			} finally {
				resume();
				await claim;
			}
			json(await claim, "conflict");
			expect(api.first.state).toBe(STARTED);
			expect(other.writes()).toEqual([]);
			expect(readToon<CycleData>(ws.cycle).tasks[0]).toMatchObject({
				id: "DEV-1",
				status: "Todo",
				localStatus: "pending",
			});
		} finally {
			other.close();
		}
	}));
