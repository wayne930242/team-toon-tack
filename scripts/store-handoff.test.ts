/**
 * Work-store spec phase 4: the handoff points write the store. Each test
 * seeds a workspace's store (bound to the Linear team MP) and runs the
 * command against the fake Linear.
 */
import { describe, expect, test } from "bun:test";
import { openStore, type WorkRecord } from "@weihung1017/work-store";
import { storeDir } from "./lib/personal-paths.js";
import {
	GITHUB_REPO,
	makeGitHubWorkspace,
} from "./test-support/github-workspace.js";
import {
	type LinearWorkspace,
	makeLinearWorkspace,
	readRemote,
	runCli,
} from "./test-support/linear-workspace.js";

/** The workspace's store, bound to Linear team MP (as `ttt sync` leaves it). */
function seedStore(ws: LinearWorkspace, targets = ["MP"]) {
	const store = openStore(storeDir(ws.dir), { waitMs: 2000 });
	store.init({ root: ws.dir });
	store.setBinding({ source: "linear", targets });
	store.setRemoteKeys(targets);
	return store;
}

const bound = (
	id: string,
	over: Partial<WorkRecord["local"]> = {},
	remote: Partial<NonNullable<WorkRecord["remote"]>> = {},
) => ({
	local: { state: "open" as const, title: `Task ${id}`, ...over },
	remote: {
		source: "linear" as const,
		target: id.split("-")[0],
		id,
		cache: { status: "Todo", type: "unstarted" },
		...remote,
	},
});

const recordOf = (ws: LinearWorkspace, id: string) =>
	openStore(storeDir(ws.dir))
		.list({ reach: true })
		.records.filter((r) => r.remote?.id === id);

describe("ttt done closes the bound record", () => {
	test("close MP-1 sets the bound record done and remote.cache.type completed", async () => {
		const ws = makeLinearWorkspace({
			"MP-1": { state: "s-progress", assigneeId: "u1" },
		});
		const store = seedStore(ws);
		const made = store.create(
			"sync",
			bound(
				"MP-1",
				{ state: "claimed", holder: { kind: "user", user: "u1" } },
				{ cache: { status: "In Progress", type: "started" } },
			),
		);

		const run = await runCli(ws, "done-job.ts", ["MP-1", "-m", "fixed"]);
		expect(run.exitCode).toBe(0);

		const [r] = recordOf(ws, "MP-1");
		expect(r.uid).toBe(made.uid);
		expect(r.local.state).toBe("done");
		expect(r.local.holder).toBeUndefined();
		expect(r.local.ended).toBeString();
		expect(r.remote?.cache?.type).toBe("completed");
		expect(r.remote?.cache?.status).toBe("Done");
	});

	test("a close of a record bound to another source is refused, and nothing changes", async () => {
		const ws = makeLinearWorkspace({
			"MP-1": { state: "s-progress", assigneeId: "u1" },
		});
		const store = seedStore(ws);
		store.create("sync", {
			local: { state: "open", title: "Task MP-1" },
			remote: { source: "github", target: "o/app", id: "MP-1" },
		});

		const run = await runCli(ws, "done-job.ts", ["MP-1", "-m", "fixed"]);
		expect(run.exitCode).toBe(3);
		expect(run.stderr).toContain("github");
		expect(run.requests.some((r) => r.name === "updateIssue")).toBe(false);
		expect(readRemote(ws)["MP-1"].status).toBe("In Progress");
		const [r] = recordOf(ws, "MP-1");
		expect(r.local.state).toBe("open");
	});
});

describe("the other handoff points write the store", () => {
	test("ttt sync makes a record for the user's Todo ticket and ends one whose ticket closed outside the filter", async () => {
		const ws = makeLinearWorkspace({
			"MP-1": { state: "s-todo", assigneeId: "u1" },
			"MP-2": { state: "s-done", assigneeId: "u1" },
		});
		const store = seedStore(ws);
		const old = store.create("sync", bound("MP-2"));

		const run = await runCli(ws, "../bin/cli.ts", ["sync", "--json"], {
			MOCK_LINEAR_TEAM_KEY: "MP",
		});
		expect(run.exitCode).toBe(0);

		const [one] = recordOf(ws, "MP-1");
		expect(one.local.state).toBe("open");
		expect(one.remote).toMatchObject({
			source: "linear",
			target: "MP",
			created: "2026-10-01T00:00:00.000Z",
			cache: { status: "Todo", type: "unstarted", assignee: "me@example.com" },
		});
		const [two] = recordOf(ws, "MP-2");
		expect(two.uid).toBe(old.uid);
		expect(two.local.state).toBe("done");
		expect(two.remote?.cache?.type).toBe("completed");
		const out = JSON.parse(run.stdout);
		expect(out.data.store).toMatchObject({ created: 1, ended: 1 });
	});

	test("ttt claim records the user's claim on the ticket's record", async () => {
		const ws = makeLinearWorkspace({ "MP-1": { state: "s-todo" } });
		seedStore(ws);

		const run = await runCli(ws, "claim.ts", ["MP-1"]);
		expect(run.exitCode).toBe(0);

		const [r] = recordOf(ws, "MP-1");
		expect(r.local).toMatchObject({
			state: "claimed",
			holder: { kind: "user", user: "u1" },
		});
		expect(r.remote).toMatchObject({
			created: "2026-10-01T00:00:00.000Z",
			cache: { status: "In Progress", type: "started" },
		});
	});

	test("ttt create --item binds the record to the new ticket, keeping its uid and title", async () => {
		const ws = makeLinearWorkspace({});
		const store = seedStore(ws);
		const item = store.create("pool", {
			local: { state: "open", title: "Promote me", body: "the text" },
		});

		const run = await runCli(
			ws,
			"../bin/cli.ts",
			["create", "--item", item.alias, "--json"],
			{ MOCK_LINEAR_TEAM_KEY: "MP" },
		);
		expect(run.exitCode).toBe(0);
		const id = JSON.parse(run.stdout).data.ticket.id as string;
		expect(id).toMatch(/^MP-\d+$/);
		const [r] = recordOf(ws, id);
		expect(r.uid).toBe(item.uid);
		expect(r.local.title).toBe("Promote me");
		expect(r.remote).toMatchObject({ source: "linear", target: "MP" });
		const created = run.requests.find((q) => q.name === "createIssue");
		expect(JSON.stringify(created?.variables)).toContain("Promote me");
	});

	test("ttt create --item refuses a bound record before creating anything", async () => {
		const ws = makeLinearWorkspace({});
		const store = seedStore(ws);
		const item = store.create("sync", bound("MP-1"));

		const run = await runCli(ws, "create.ts", ["--item", item.alias]);
		expect(run.exitCode).toBe(3);
		expect(run.stderr).toContain("already bound");
		expect(run.requests.some((q) => q.name === "createIssue")).toBe(false);
	});

	test("ttt cancel drops the record an sb session holds (B2)", async () => {
		const ws = makeLinearWorkspace({ "MP-1": { state: "s-progress" } });
		const store = seedStore(ws);
		const held = store.create(
			"sync",
			bound("MP-1", {
				state: "claimed",
				holder: { kind: "session", session: "01a2b3c4-x" },
			}),
		);

		const run = await runCli(ws, "cancel.ts", ["MP-1", "--yes"]);
		expect(run.exitCode).toBe(0);

		const [r] = recordOf(ws, "MP-1");
		expect(r.uid).toBe(held.uid);
		expect(r.local.state).toBe("dropped");
		expect(r.local.holder).toBeUndefined();
		expect(r.remote?.cache?.type).toBe("canceled");
	});

	test("a GitHub sync binds the store and makes a record for an open issue of the login's, by the repo", async () => {
		const ws = makeGitHubWorkspace(
			{
				"1": { title: "Open one", assignees: ["wayne930242"] },
				"2": {
					title: "Taken",
					assignees: ["wayne930242"],
					labels: ["status: in progress"],
				},
			},
			{ labels: { in_progress: "status: in progress" } },
		);

		const run = await runCli(ws, "sync.ts", []);
		expect(run.exitCode, run.stderr).toBe(0);

		const [one] = recordOf(ws, "SKALD-1");
		expect(one.local.state).toBe("open");
		expect(one.remote).toMatchObject({
			source: "github",
			target: GITHUB_REPO,
			cache: {
				status: "Open",
				type: "unstarted",
				assignee: "wayne930242",
				mine: true,
			},
		});
		expect(recordOf(ws, "SKALD-2")).toHaveLength(0);
	});

	test("ttt cancel on GitHub drops the record with the forge's Not planned status", async () => {
		const ws = makeGitHubWorkspace({
			"1": { title: "Open one", assignees: ["wayne930242"] },
		});
		const store = openStore(storeDir(ws.dir), { waitMs: 2000 });
		store.init({ root: ws.dir });
		store.setBinding({ source: "github", targets: [GITHUB_REPO] });
		store.setRemoteKeys(["SKALD"]);
		store.create("sync", {
			local: { state: "open", title: "Open one" },
			remote: { source: "github", target: GITHUB_REPO, id: "SKALD-1" },
		});

		const run = await runCli(ws, "cancel.ts", ["SKALD-1", "--yes"]);
		expect(run.exitCode, run.stderr).toBe(0);

		const [r] = recordOf(ws, "SKALD-1");
		expect(r.local.state).toBe("dropped");
		expect(r.remote?.cache).toMatchObject({
			status: "Not planned",
			type: "canceled",
			assignee: "wayne930242",
			mine: true,
		});
	});

	test("ttt cancel refuses a ticket whose record is bound to another source, before cancelling (P4-F006)", async () => {
		const ws = makeLinearWorkspace({ "MP-1": { state: "s-progress" } });
		const store = seedStore(ws);
		store.create("sync", {
			local: { state: "open", title: "Task MP-1" },
			remote: { source: "github", target: "o/app", id: "MP-1" },
		});

		const run = await runCli(ws, "cancel.ts", ["MP-1", "--yes"]);
		expect(run.exitCode).toBe(3);
		expect(run.stderr).toContain("github");
		expect(readRemote(ws)["MP-1"].status).toBe("In Progress");
		expect(recordOf(ws, "MP-1")[0].local.state).toBe("open");
	});
});
