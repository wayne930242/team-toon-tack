/**
 * A forge source (GitHub, GitLab) read through its fake CLI: init, sync,
 * show, show --remote, single-ticket sync, the refusals, and what each
 * failure says. Run once per provider by forge-source.<provider>.test.ts;
 * nothing here reaches a real forge.
 */
import { expect, test } from "bun:test";
import {
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decode, encode } from "@toon-format/toon";
import { forgeLabelCases } from "./forge-label.cases.js";
import { EXIT_CODES } from "./lib/machine/index.js";
import type { ForgeIssueSeed, ForgeState } from "./test-support/forge-mock.js";
import {
	type ForgeWorkspaceOptions,
	readCycleText,
} from "./test-support/forge-workspace.js";
import {
	type LinearWorkspace,
	runCli,
} from "./test-support/linear-workspace.js";
import { workStore } from "./test-support/local-workspace.js";
import { fixtureConfig } from "./test-support/personal-home.js";

/** A write request, as the mock logged it. */
export type ForgeRequest = { method: string; path: string; body?: unknown };

/** One provider, as the shared forge suites see it. */
export interface ForgeFixture {
	provider: "github" | "gitlab";
	/** The source's name in messages */
	name: string;
	host: string;
	/** owner/name, or the GitLab project path */
	project: string;
	/** source.github or source.gitlab */
	configKey: string;
	/** The platform CLI ttt runs (gh, glab) */
	cli: string;
	/** The in-progress and in-review labels the write suites map */
	mapped: { in_progress: string; in_review: string; canceled?: string };
	/** The repo's labels as a refusal lists them */
	labelList: string;
	/** A number that is not a plain issue (a pull request), and its refusal */
	nonIssue: { seed: ForgeIssueSeed; refusal: string };
	issueUrl(number: number): string;
	workspace(
		issues: Record<string, ForgeIssueSeed>,
		options?: ForgeWorkspaceOptions,
	): LinearWorkspace;
	readForge(ws: LinearWorkspace): ForgeState;
	editForge(ws: LinearWorkspace, edit: (state: ForgeState) => void): void;
	/** The environment that makes the fake CLI answer as with no login */
	loggedOut: Record<string, string>;
	loggedOutMessage: string;
	/** init's flags naming the repo */
	initArgs: string[];
	/** What init writes as `source`, with `labels` mapped */
	initSource(labels: Record<string, string>): unknown;
	/** init's error without the repo flag */
	missingRepoMessage: string;
	/** How a closed issue was closed, as the forge records it */
	closedAs(seed: ForgeIssueSeed): "completed" | "canceled" | undefined;
	/** An issue closed as canceled (not planned) */
	canceledSeed: ForgeIssueSeed;
	/** done's refusal to reopen it, for SKALD-1 */
	notReopened: string;
	/** A write, in a word, for the claim push's request list */
	describeWrite(request: ForgeRequest): string;
	/** The writes a claim push makes, described */
	claimWrites: string[];
}

interface CachedTask {
	id: string;
	status: string;
	localStatus: string;
	assignee?: string;
	assignees?: string[];
	ref?: { provider: string; project: string; number: number };
	comments?: { body: string }[];
}

function cycle(ws: LinearWorkspace): { cycleId: string; tasks: CachedTask[] } {
	return decode(readCycleText(ws), { strict: false }) as unknown as {
		cycleId: string;
		tasks: CachedTask[];
	};
}

function config(ws: LinearWorkspace): Record<string, unknown> {
	return decode(readFileSync(fixtureConfig(ws.dir), "utf8"), {
		strict: false,
	}) as Record<string, unknown>;
}

export function forgeSourceCases(fx: ForgeFixture): void {
	forgeLabelCases(fx);
	const { name, project } = fx;
	const MAPPED = {
		in_progress: fx.mapped.in_progress,
		in_review: fx.mapped.in_review,
	};
	const ISSUES: Record<string, ForgeIssueSeed> = {
		"1": { title: "Open one", assignees: ["wayne930242"] },
		"2": {
			title: "Shared",
			assignees: ["octocat", "wayne930242"],
			labels: [fx.mapped.in_progress],
			comments: ["first", "second"],
		},
		"3": { title: "Someone else's", assignees: ["octocat"] },
		"4": { title: "Done", state: "closed", assignees: ["wayne930242"] },
		"5": {
			title: "Not an issue",
			...fx.nonIssue.seed,
			assignees: ["wayne930242"],
		},
	};

	test(`${name}: ttt sync takes the open issues assigned to the login, without other kinds`, async () => {
		const ws = fx.workspace(ISSUES, { labels: MAPPED });
		const run = await runCli(ws, "sync.ts", []);
		expect(run.exitCode, run.stderr).toBe(0);
		expect(run.stdout).toContain(`✅ Synced 2 issues from ${project}.`);
		const data = cycle(ws);
		expect(data.cycleId).toBe(project);
		expect(data.tasks.map((t) => [t.id, t.status, t.localStatus])).toEqual([
			["SKALD-2", fx.mapped.in_progress, "in-progress"],
			["SKALD-1", "Open", "pending"],
		]);
		const shared = data.tasks.find((t) => t.id === "SKALD-2");
		expect(shared?.assignee).toBe("wayne930242");
		expect(shared?.assignees).toEqual(["octocat", "wayne930242"]);
		expect(shared?.ref).toEqual({
			provider: fx.provider,
			host: fx.host,
			project,
			number: 2,
		});
		expect(shared?.comments?.map((c) => c.body)).toEqual(["first", "second"]);
		// Reads only: every request is a GET
		expect(
			run.requests.every((r) => (r as { method?: string }).method === "GET"),
		).toBe(true);
	});

	test(`${name}: ttt show lists and shows the synced issues; a bare number and '#n' resolve`, async () => {
		const ws = fx.workspace(ISSUES);
		expect((await runCli(ws, "sync.ts", [])).exitCode).toBe(0);
		const list = await runCli(ws, "show.ts", []);
		expect(list.stdout).toContain("SKALD-1: Open one");
		for (const id of ["SKALD-1", "1", "#1", "skald-1"]) {
			const one = await runCli(ws, "show.ts", [id]);
			expect({ id, exitCode: one.exitCode }).toEqual({ id, exitCode: 0 });
			expect(one.stdout).toContain("SKALD-1: Open one");
		}
	});

	test(`${name}: ttt show <n> --remote reads the issue and its comments`, async () => {
		const ws = fx.workspace(ISSUES);
		for (const id of ["2", "#2", `${project}#2`, fx.issueUrl(2)]) {
			const run = await runCli(ws, "show.ts", [id, "--remote", "--export"]);
			expect({ id, exitCode: run.exitCode }).toEqual({ id, exitCode: 0 });
			expect(run.stdout).toContain("## SKALD-2: Shared");
			expect(run.stdout).toContain("second");
		}
		const missing = await runCli(ws, "show.ts", ["404", "--remote"]);
		expect(missing.exitCode).toBe(EXIT_CODES.not_found);
		expect(missing.stderr).toContain(`Issue SKALD-404 not found in ${name}.`);
	});

	test(`${name}: ttt show --remote lists the repo's open issues for the login`, async () => {
		const ws = fx.workspace(ISSUES);
		const run = await runCli(ws, "show.ts", ["--remote"]);
		expect(run.exitCode, run.stderr).toBe(0);
		expect(run.stdout).toContain("SKALD-1: Open one");
		expect(run.stdout).toContain("SKALD-2: Shared");
		expect(run.stdout).not.toContain("SKALD-3");
		expect(run.stdout).not.toContain("SKALD-5");
	});

	test(`${name}: ttt sync SKALD-3 syncs that issue and keeps the others`, async () => {
		const ws = fx.workspace(ISSUES, { localIds: ["SKALD-1"] });
		const run = await runCli(ws, "sync.ts", ["SKALD-3"]);
		expect(run.exitCode, run.stderr).toBe(0);
		expect(run.stdout).toContain("✅ Synced issue SKALD-3.");
		expect(
			cycle(ws)
				.tasks.map((t) => t.id)
				.sort(),
		).toEqual(["SKALD-1", "SKALD-3"]);
	});

	test(`${name}: a failed single lookup leaves cycle.toon as it was (C4)`, async () => {
		const ws = fx.workspace(ISSUES, { localIds: ["SKALD-1", "SKALD-3"] });
		const before = readCycleText(ws);
		for (const [status, code] of [
			["500", EXIT_CODES.network],
			["403", EXIT_CODES.auth],
			["429", EXIT_CODES.network],
		] as const) {
			const run = await runCli(ws, "sync.ts", ["SKALD-3"], {
				MOCK_FORGE_FAIL_ISSUE: `3:${status}`,
			});
			expect(run.exitCode).toBe(code);
			expect(run.stderr).toContain(`${name} API error (${status})`);
			expect(readCycleText(ws)).toBe(before);
		}
		const absent = await runCli(ws, "sync.ts", ["SKALD-9"]);
		expect(absent.exitCode).toBe(EXIT_CODES.not_found);
		expect(absent.stderr).toContain("Issue SKALD-9 not found.");
		expect(readCycleText(ws)).toBe(before);
	});

	test(`${name}: ttt sync of a number that is not a plain issue is refused and changes nothing`, async () => {
		const ws = fx.workspace(ISSUES, { localIds: ["SKALD-1"] });
		const before = readCycleText(ws);
		const run = await runCli(ws, "sync.ts", ["5"]);
		expect(run.exitCode).toBe(1);
		expect(run.stderr).toContain(fx.nonIssue.refusal);
		expect(readCycleText(ws)).toBe(before);
	});

	test(`${name}: ttt status without --set reads`, async () => {
		const ws = fx.workspace(ISSUES, { localIds: ["SKALD-1"] });
		const run = await runCli(ws, "status.ts", ["SKALD-1"]);
		expect(run.exitCode, run.stderr).toBe(0);
	});

	test(`${name}: ${fx.cli} not logged in names '${fx.cli} auth login --hostname <host>'`, async () => {
		const ws = fx.workspace(ISSUES);
		const run = await runCli(ws, "sync.ts", [], fx.loggedOut);
		expect(run.exitCode).toBe(EXIT_CODES.auth);
		expect(run.stderr).toContain(fx.loggedOutMessage);
	});

	test(`${name}: ${fx.cli} missing says how to install and log in`, async () => {
		const ws = fx.workspace(ISSUES);
		const bin = mkdtempSync(path.join(tmpdir(), "ttt-nocli-"));
		symlinkSync(process.execPath, path.join(bin, "bun"));
		// Isolate the missing forge CLI, not git: legacy settings require an index check.
		const git = Bun.which("git");
		if (!git) throw new Error("git is required for this fixture");
		symlinkSync(git, path.join(bin, "git"));
		try {
			const run = await runCli(ws, "sync.ts", [], { PATH: bin });
			expect(run.exitCode).toBe(EXIT_CODES.auth);
			expect(run.stderr).toContain(`(${fx.cli}) is not installed`);
			expect(run.stderr).toContain(
				`${fx.cli} auth login --hostname ${fx.host}`,
			);
		} finally {
			rmSync(bin, { recursive: true, force: true });
		}
	});

	test(`${name}: a repo the login cannot read fails the sync, never as 'not found'`, async () => {
		const ws = fx.workspace(ISSUES);
		const run = await runCli(ws, "sync.ts", [], {
			MOCK_FORGE_FAIL_REPO: "404",
		});
		expect(run.exitCode).toBe(EXIT_CODES.not_found);
		expect(run.stderr).toContain(
			`${name} API error (404) reading ${project} on ${fx.host}`,
		);
	});

	test(`${name}: ttt config teams refuses`, async () => {
		const ws = fx.workspace(ISSUES);
		const run = await runCli(ws, "config.ts", ["teams"]);
		expect(run.exitCode).toBe(EXIT_CODES.refused);
		expect(run.stderr).toContain(`${name} has none`);
	});

	test(`${name}: ttt init writes the repo, logins, and mapped labels, and creates no label`, async () => {
		const ws = fx.workspace(ISSUES, {
			bare: true,
			state: { assignable: ["wayne930242", "octocat"] },
		});
		const run = await runCli(
			ws,
			"init.ts",
			[...fx.initArgs, "--in-progress-label", "Status: In Progress", "-y"],
			{},
			undefined,
			ws.dir,
		);
		expect(run.exitCode, run.stdout + run.stderr).toBe(0);
		expect(
			run.requests.every((r) => (r as { method?: string }).method === "GET"),
		).toBe(true);
		const written = config(ws);
		expect(written.source).toEqual(
			fx.initSource({ in_progress: fx.mapped.in_progress }),
		);
		expect(written.users).toEqual({
			wayne930242: {
				id: expect.any(String),
				login: "wayne930242",
				email: "",
				displayName: "wayne930242",
			},
			octocat: {
				id: expect.any(String),
				login: "octocat",
				email: "",
				displayName: "octocat",
			},
		});
		expect(written.status_transitions).toEqual({
			todo: "Open",
			in_progress: fx.mapped.in_progress,
			done: "Closed",
		});
		// The written workspace syncs
		const sync = await runCli(ws, "sync.ts", []);
		expect(sync.exitCode, sync.stderr).toBe(0);
		expect(sync.stdout).toContain(`✅ Synced 2 issues from ${project}.`);
	});

	test(`${name}: ttt init refuses a label the repo lacks, listing its labels`, async () => {
		const ws = fx.workspace(ISSUES, { bare: true });
		const run = await runCli(
			ws,
			"init.ts",
			[...fx.initArgs, "--in-review-label", "nope", "-y"],
			{},
			undefined,
			ws.dir,
		);
		expect(run.exitCode).toBe(EXIT_CODES.usage);
		expect(run.stderr).toContain(
			'--in-review-label "nope" is not a label of this repo',
		);
		expect(run.stderr).toContain("--create-labels");
		expect(run.stderr).toContain(`"${fx.mapped.in_review}"`);
		expect(
			(run.requests as ForgeRequest[]).filter((r) => r.method !== "GET"),
		).toEqual([]);
	});

	for (const auth of ["cli", "token"]) {
		test(`${name}: ttt init creates missing labels via ${auth} and only binds on rerun`, async () => {
			const ws = fx.workspace({}, { bare: true, state: { labels: [] } });
			const defaults = auth === "cli";
			const progress = defaults ? MAPPED.in_progress : "狀態：開發";
			const review = defaults ? MAPPED.in_review : "狀態：審查";
			const flags = [
				...fx.initArgs,
				"--auth",
				auth,
				"--json",
				"--create-labels",
				...(defaults
					? []
					: [
							"--in-progress-label",
							progress,
							"--in-review-label",
							review,
							"--token-env",
							"TEST_FORGE_TOKEN",
							"--label-color",
							"a13456",
							"--label-description",
							"Team workflow",
						]),
			];
			const env = {
				TEST_FORGE_TOKEN: "test-only",
				MOCK_FORGE_TOKEN_API: "1",
				...(auth === "token" ? fx.loggedOut : {}),
			};
			for (const action of ["created", "bound"]) {
				const run = await runCli(
					ws,
					"init.ts",
					[...flags, "--force"],
					env,
					undefined,
					ws.dir,
				);
				expect(run.exitCode, run.stdout + run.stderr).toBe(0);
				const metadata =
					action === "created"
						? {
								color: defaults
									? expect.stringMatching(/^#[a-f0-9]{6}$/i)
									: "#a13456",
								description: defaults
									? expect.stringMatching(/\S/)
									: "Team workflow",
							}
						: {};
				expect(JSON.parse(run.stdout)).toEqual({
					source: fx.provider,
					host: fx.host,
					[fx.provider === "github" ? "repo" : "project"]: project,
					user: "wayne930242",
					labels: {
						in_progress: { name: progress, action, ...metadata },
						in_review: { name: review, action, ...metadata },
						...(fx.provider === "gitlab" ? { canceled: null } : {}),
					},
				});
				const writes = (run.requests as ForgeRequest[]).filter(
					(r) => r.method !== "GET",
				);
				expect(writes.map((r) => r.body)).toEqual(
					action === "created"
						? [progress, review].map((name) => ({
								name,
								color: expect.stringMatching(
									fx.provider === "github"
										? /^[a-f0-9]{6}$/i
										: /^#[a-f0-9]{6}$/i,
								),
								description: expect.stringMatching(/\S/),
							}))
						: [],
				);
				expect(fx.readForge(ws).labels).toEqual([progress, review]);
				const written = config(ws);
				expect(written.source).toEqual(
					fx.initSource({ in_progress: progress, in_review: review }),
				);
				expect(
					Object.values(
						(
							decode(readFileSync(path.join(ws.dir, "cache.toon"), "utf8")) as {
								labels: Record<string, unknown>;
							}
						).labels,
					),
				).toEqual(
					[progress, review].map((name) =>
						expect.objectContaining({ name, id: expect.any(String) }),
					),
				);
			}
		});
	}

	test(`${name}: ttt init -y without the repo fails naming the flag`, async () => {
		const ws = fx.workspace(ISSUES, { bare: true });
		const run = await runCli(
			ws,
			"init.ts",
			["--source", fx.provider, "-y"],
			{},
			undefined,
			ws.dir,
		);
		expect(run.exitCode).toBe(EXIT_CODES.usage);
		expect(run.stderr).toContain(fx.missingRepoMessage);
		expect(run.requests).toEqual([]);
	});

	test(`${name}: a shared issue closed at the source stays yours in its record`, async () => {
		const ws = fx.workspace({
			"1": { title: "Shared", assignees: ["alice", "Wayne930242"] },
		});
		expect((await runCli(ws, "sync.ts", [])).exitCode).toBe(0);
		const record = () =>
			workStore(ws)
				.list({ archived: true, reach: true })
				.records.find((r) => r.remote?.id === "SKALD-1");
		expect(record()?.remote?.cache?.mine).toBe(true);
		const data = cycle(ws);
		data.tasks[0].localStatus = "in-progress"; // else the sync drops it unread
		writeFileSync(path.join(ws.dir, "cycle.toon"), encode(data));
		fx.editForge(ws, (state) => {
			state.issues["1"].state = "closed";
		});
		const run = await runCli(ws, "sync.ts", []);
		expect(run.exitCode, run.stderr).toBe(0);
		expect(record()?.local.state).toBe("done");
		expect(record()?.remote?.cache).toMatchObject({
			assignee: "Wayne930242",
			mine: true,
		});
	});

	test(`${name}: a login is matched case-insensitively among several assignees`, async () => {
		const ws = fx.workspace(ISSUES);
		fx.editForge(ws, (state) => {
			state.issues["3"].assignees = ["octocat", "WAYNE930242"];
		});
		const run = await runCli(ws, "sync.ts", []);
		expect(run.exitCode, run.stderr).toBe(0);
		const three = cycle(ws).tasks.find((t) => t.id === "SKALD-3");
		expect(three?.assignee).toBe("WAYNE930242");
	});

	test(`${name}: ttt estimate 42 3 sets 3 hours on SKALD-42, not 42 hours on the current ticket (rv1-F003)`, async () => {
		const ws = fx.workspace(
			{ "1": {}, "42": {} },
			{
				localIds: ["SKALD-1", "SKALD-42"],
				cached: { "SKALD-1": { localStatus: "in-progress" } },
			},
		);
		const run = await runCli(ws, "estimate.ts", ["42", "3"]);
		expect(run.exitCode, run.stderr).toBe(0);
		expect(run.stdout).toContain("Local: SKALD-42 estimate → 3h");
		const estimates = Object.fromEntries(
			(
				decode(readCycleText(ws), { strict: false }) as unknown as {
					tasks: { id: string; estimate?: { hours: number } }[];
				}
			).tasks.map((t) => [t.id, t.estimate?.hours]),
		);
		expect(estimates).toEqual({ "SKALD-1": undefined, "SKALD-42": 3 });
		// One number alone is still the current ticket's hours
		const alone = await runCli(ws, "estimate.ts", ["2.5"]);
		expect(alone.exitCode, alone.stderr).toBe(0);
		expect(alone.stdout).toContain("Local: SKALD-1 estimate → 2.5h");
	});

	test(`${name}: ttt estimate 42 --clear clears SKALD-42, not the current ticket (rv1-F003)`, async () => {
		const ws = fx.workspace(
			{ "1": {}, "42": {} },
			{
				localIds: ["SKALD-1", "SKALD-42"],
				cached: { "SKALD-1": { localStatus: "in-progress" } },
			},
		);
		for (const args of [
			["1", "4"],
			["42", "3"],
			["42", "--clear"],
		]) {
			const run = await runCli(ws, "estimate.ts", args);
			expect(run.exitCode, run.stderr).toBe(0);
		}
		const tasks = (
			decode(readCycleText(ws), { strict: false }) as unknown as {
				tasks: { id: string; estimate?: { hours: number } }[];
			}
		).tasks;
		expect(tasks.map((t) => [t.id, t.estimate?.hours])).toEqual([
			["SKALD-1", 4],
			["SKALD-42", undefined],
		]);
	});
}
