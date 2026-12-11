import "../../test-support/personal-home.js";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { claimOp, isRefusal } from "@weihung1017/work-store/rules";
import { LocalAdapter } from "../adapters/local-adapter.js";
import {
	addNote,
	createIssue,
	editIssue,
	moveTo,
	type NewIssue,
	setAssignee,
} from "./moves.js";
import { type BoardStore, boardStore, initBoard } from "./store.js";
import type { LocalStatusDef } from "./types.js";

let previousDir: string | undefined;
let dir: string;
let bs: BoardStore;

const STATUSES: LocalStatusDef[] = [
	{ id: "backlog", name: "Backlog", type: "backlog" },
	{ id: "todo", name: "Todo", type: "unstarted" },
	{ id: "in-progress", name: "In Progress", type: "started" },
	{ id: "in-review", name: "In Review", type: "started" },
	{ id: "done", name: "Done", type: "completed" },
	{ id: "canceled", name: "Canceled", type: "canceled" },
];
const status = (name: string) =>
	STATUSES.find((s) => s.name === name) as LocalStatusDef;
const alice = { id: "alice", name: "Alice" };

beforeEach(async () => {
	previousDir = process.env.TOON_DIR;
	dir = path.join(mkdtempSync(path.join(tmpdir(), "ttt-local-store-")), ".ttt");
	mkdirSync(dir);
	process.env.TOON_DIR = dir;
	bs = boardStore(dir);
	await initBoard(
		{
			version: 1,
			team: { key: "MP", name: "MP" },
			next_number: 1,
			statuses: STATUSES,
			labels: [],
		},
		bs,
	);
});

afterEach(() => {
	if (previousDir === undefined) delete process.env.TOON_DIR;
	else process.env.TOON_DIR = previousDir;
});

const fields = (title: string, more: Partial<NewIssue> = {}): NewIssue => ({
	title,
	status: status("Todo"),
	priority: 0,
	labels: [],
	...more,
});
const adapter = () =>
	new LocalAdapter(
		{
			teams: { mp: { id: "MP", name: "MP" } },
			users: {
				alice: { id: "alice", email: "alice@local", displayName: "Alice" },
			},
			status_transitions: {
				todo: "Todo",
				in_progress: "In Progress",
				done: "Done",
			},
		},
		bs,
	);
/** sb claims a record for a session, as its pool does. */
async function sbClaim(uid: string) {
	await bs.store.transact(uid, "pool", (r) => {
		const out = claimOp(
			r,
			{ kind: "session", session: "01a253b4-0000", name: "api" },
			{ now: Date.now(), link: () => undefined },
		);
		if (isRefusal(out)) throw new Error(out.reason);
		return out;
	});
}

describe("the local board on the work store", () => {
	test("creates in one process get distinct aliases from the store's counter", async () => {
		const created = await Promise.all(
			Array.from({ length: 5 }, (_, i) =>
				createIssue(bs, fields(`T${i}`), alice),
			),
		);
		expect(created.map((r) => r.alias).sort()).toEqual([
			"MP-1",
			"MP-2",
			"MP-3",
			"MP-4",
			"MP-5",
		]);
		expect((await bs.board()).next_number).toBe(6);
	});

	test("text with newlines, quotes, and colons survives; any spelling finds it", async () => {
		const description = 'Steps:\n- open "login"\n- key: value, more';
		await createIssue(bs, fields("Text", { description, estimate: 3 }), alice);
		const issue = await bs.issue("mp-1");
		expect(issue?.description).toBe(description);
		expect(issue?.estimate).toBe(3);
		expect(await bs.issue("1")).toEqual(issue);
		expect(await bs.issue(`local:MP-1`)).toEqual(issue);
		expect(await bs.issue(issue?.uid as string)).toEqual(issue);
	});

	test("after an sb claim of a Todo record, ttt shows the board's started status", async () => {
		const r = await createIssue(bs, fields("Port the parser"), alice);
		expect((await bs.issue("MP-1"))?.state).toBe("Todo");
		await sbClaim(r.uid);
		const shown = await bs.issue("MP-1");
		expect(shown?.state).toBe("In Progress");
		expect(shown?.holder).toEqual({
			kind: "session",
			id: "01a253b4-0000",
			name: "api",
		});
		expect(shown?.assignee).toBeUndefined();
	});

	test("ttt cancels a record an sb session holds (B2), and may not edit or finish it", async () => {
		const r = await createIssue(bs, fields("Held by sb"), alice);
		await sbClaim(r.uid);
		const held = await bs.find("MP-1");
		if (!held) throw new Error("missing");
		await expect(editIssue(bs, held, { title: "Renamed" })).rejects.toThrow(
			"held by sb session api",
		);
		await expect(moveTo(bs, held, status("Done"), alice)).rejects.toThrow(
			"can only be canceled",
		);
		await moveTo(bs, held, status("Canceled"), alice);
		const after = await bs.store.get(r.uid);
		expect(after?.local.state).toBe("dropped");
		expect(after?.local.holder).toBeUndefined();
		expect((await bs.issue("MP-1"))?.state).toBe("Canceled");
	});

	test("a device-held record is dropped through ttt too (B2, widened)", async () => {
		const r = await createIssue(bs, fields("Pushed away"), alice);
		await bs.store.transact(r.uid, "pool", (rec) => {
			const out = claimOp(
				rec,
				{ kind: "device", device: "mini", label: "Mac mini" },
				{ now: Date.now(), who: { device: "mini" }, link: () => undefined },
			);
			if (isRefusal(out)) throw new Error(out.reason);
			return out;
		});
		const res = await adapter().cancelIssue("MP-1");
		expect(res).toEqual({ success: true });
		expect((await bs.store.get(r.uid))?.local.state).toBe("dropped");
	});

	test("Todo → Done ends the record in one write, keeping who did it", async () => {
		const r = await createIssue(bs, fields("Quick fix"), alice);
		const done = await moveTo(bs, r, status("Done"), alice);
		expect(done.local.state).toBe("done");
		expect(done.local.ended).toBeDefined();
		expect(done.ext?.ttt?.assignee).toBe("alice");
		expect((done.local.log ?? []).map((e) => e.what)).toEqual([
			"created",
			"done",
		]);
		expect((await bs.issue("MP-1"))?.state).toBe("Done");
	});

	test("Backlog → In Progress is one write: unshelve and claim under one lock", async () => {
		const r = await createIssue(
			bs,
			fields("Later", { status: status("Backlog") }),
			alice,
		);
		const moved = await moveTo(bs, r, status("In Progress"), alice);
		expect(moved.local.state).toBe("claimed");
		expect(moved.local.holder).toEqual({ kind: "user", user: "alice" });
		expect((moved.local.log ?? []).map((e) => e.what)).toEqual([
			"created",
			"unshelved",
			"claimed",
		]);
		expect(moved.ext?.ttt?.status).toBe("In Progress");
	});

	test("a chain whose later step is refused writes nothing and leaves nobody holding it", async () => {
		const blocker = await createIssue(bs, fields("First"), alice);
		const r = await createIssue(
			bs,
			fields("Second", { status: status("Backlog") }),
			alice,
		);
		await bs.store.transact(r.uid, "ttt", (rec) => {
			rec.local.waits = [`item:${blocker.uid}`];
			return rec;
		});
		const before = await bs.store.get(r.uid);

		const failing = moveTo(bs, r, status("In Progress"), alice);

		await expect(failing).rejects.toThrow(
			/MP-2 was not moved to In Progress: claim refused \(.*\)\. Nothing was written; it is still backlog\./,
		);
		const after = await bs.store.get(r.uid);
		expect(after?.local.state).toBe("backlog");
		expect(after?.local.holder).toBeUndefined();
		expect(after?.local.log).toEqual(before?.local.log);
	});

	test("Done → In Progress on a record that waits on an open one stays done", async () => {
		const blocker = await createIssue(bs, fields("First"), alice);
		const r = await createIssue(bs, fields("Second"), alice);
		await bs.store.transact(r.uid, "ttt", (rec) => {
			rec.local.waits = [`item:${blocker.uid}`];
			return rec;
		});
		const done = await moveTo(bs, r, status("Done"), alice);

		await expect(
			moveTo(bs, done, status("In Progress"), alice),
		).rejects.toThrow("Nothing was written; it is still done.");
		expect((await bs.store.get(r.uid, { archived: true }))?.local.state).toBe(
			"done",
		);
	});

	test("reassigning a started record hands it to the new assignee in one write", async () => {
		const r = await createIssue(bs, fields("Shared"), alice);
		const started = await moveTo(bs, r, status("In Progress"), alice);
		const handed = await setAssignee(bs, started, "bob");
		expect(handed.local.state).toBe("claimed");
		expect(handed.local.holder).toEqual({ kind: "user", user: "bob" });
		expect((handed.local.log ?? []).map((e) => e.what)).toEqual([
			"created",
			"claimed",
			"handed",
		]);
		expect((await bs.issue("MP-1"))?.assignee).toBe("bob");
	});

	test("comments go to local.notes with their author", async () => {
		const r = await createIssue(bs, fields("Talk"), alice);
		await addNote(bs, r, "Looked at it", alice);
		const issue = await bs.issue("MP-1");
		expect(issue?.comments).toEqual([
			expect.objectContaining({
				body: "Looked at it",
				user: "Alice",
				user_id: "alice",
			}),
		]);
	});
});

describe("claim next on the store", () => {
	test("skips a future until, a record directed at someone else, a session-held record, and a backlog record", async () => {
		const free = await createIssue(bs, fields("Free"), alice);
		const later = await createIssue(bs, fields("Later"), alice);
		await bs.store.transact(later.uid, "ttt", (r) => {
			r.local.until = new Date(Date.now() + 3600_000).toISOString();
			return r;
		});
		await createIssue(bs, fields("Bob's", { assignee: "bob" }), alice);
		const held = await createIssue(bs, fields("sb's"), alice);
		await sbClaim(held.uid);
		await createIssue(
			bs,
			fields("Someday", { status: status("Backlog") }),
			alice,
		);
		const waiting = await createIssue(bs, fields("Waits"), alice);
		await bs.store.transact(waiting.uid, "ttt", (r) => {
			r.local.waits = [`item:${later.uid}`];
			return r;
		});

		const ids = (await adapter().claimCandidates()).map((i) => i.id);

		expect(ids).toEqual([free.alias]);
	});

	test("skips a record sb offered to sessions (local.reach), which ttt never sees", async () => {
		const offered = await bs.store.create("pool", {
			local: { state: "open", title: "Offered", reach: "offered" },
		});
		const free = await createIssue(bs, fields("Free"), alice);

		const ids = (await adapter().claimCandidates()).map((i) => i.id);

		expect(ids).toEqual([free.alias]);
		expect(await bs.issue(offered.alias)).toBeUndefined();
	});

	test("a record waiting on offered work that ended is free to claim", async () => {
		const offered = await bs.store.create("pool", {
			local: {
				state: "done",
				ended: new Date().toISOString(),
				title: "Offered and done",
				reach: "offered",
			},
		});
		const waiting = await createIssue(bs, fields("Waits"), alice);
		await bs.store.transact(waiting.uid, "ttt", (r) => {
			r.local.waits = [`item:${offered.uid}`];
			return r;
		});

		const ids = (await adapter().claimCandidates()).map((i) => i.id);

		expect(ids).toEqual([waiting.alias]);
		const started = await moveTo(bs, waiting, status("In Progress"), alice);
		expect(started.local.state).toBe("claimed");
	});

	test("a wait on offered work shows as other work, never its uid", async () => {
		const offered = await bs.store.create("pool", {
			local: { state: "open", title: "Offered", reach: "offered" },
		});
		const waiting = await createIssue(bs, fields("Waits"), alice);
		await bs.store.transact(waiting.uid, "ttt", (r) => {
			r.local.waits = [`item:${offered.uid}`];
			return r;
		});

		const issue = await bs.issue(waiting.alias);

		expect(issue?.relations).toEqual([
			{ type: "blocked_by", issue: "other work" },
		]);
		expect(JSON.stringify(issue)).not.toContain(offered.uid);
	});

	test("the user's own records come first", async () => {
		const actor = process.env.TTT_ACTOR;
		process.env.TTT_ACTOR = "alice";
		try {
			await createIssue(bs, fields("Free"), alice);
			const mine = await createIssue(
				bs,
				fields("Mine", { assignee: "alice" }),
				alice,
			);
			expect((await adapter().claimCandidates()).map((i) => i.id)).toEqual([
				mine.alias,
			]);
		} finally {
			if (actor === undefined) delete process.env.TTT_ACTOR;
			else process.env.TTT_ACTOR = actor;
		}
	});
});

/** Run `fn` as TTT_ACTOR `name` (no local.toon here, so the actor is that name). */
async function as<T>(name: string, fn: () => Promise<T>): Promise<T> {
	const before = process.env.TTT_ACTOR;
	process.env.TTT_ACTOR = name;
	try {
		return await fn();
	} finally {
		if (before === undefined) delete process.env.TTT_ACTOR;
		else process.env.TTT_ACTOR = before;
	}
}

describe("ttt claim and status moves", () => {
	test("ttt claim takes a ticket for the actor: one assigned to someone else is refused as directed", async () => {
		const bobs = await createIssue(
			bs,
			fields("Bob's", { assignee: "bob" }),
			alice,
		);
		const free = await createIssue(bs, fields("Free"), alice);

		const refused = await as("alice", () =>
			adapter().claimIssue(
				{ id: bobs.alias, sourceId: bobs.alias },
				"alice@local",
			),
		);
		expect(refused).toMatchObject({ kind: "refused" });
		expect((refused as { reason: string }).reason).toContain("assigned to bob");
		expect((await bs.store.get(bobs.uid))?.local.state).toBe("open");

		const claimed = await as("alice", () =>
			adapter().claimIssue(
				{ id: free.alias, sourceId: free.alias },
				"alice@local",
			),
		);
		expect(claimed.kind).toBe("claimed");
		expect((await bs.store.get(free.uid))?.local.holder).toEqual({
			kind: "user",
			user: "alice",
		});
		const again = await as("alice", () =>
			adapter().claimIssue(
				{ id: free.alias, sourceId: free.alias },
				"alice@local",
			),
		);
		expect(again.kind).toBe("reclaimed");
	});

	test("ttt claim on a ticket someone else already holds is contested, and nothing is written", async () => {
		const bobs = await createIssue(bs, fields("Bob's"), alice);
		await moveTo(bs, bobs, status("In Progress"), alice, { claimFor: "bob" });
		const held = await createIssue(bs, fields("sb's"), alice);
		await sbClaim(held.uid);
		const before = await bs.store.get(bobs.uid);

		const one = await as("alice", () =>
			adapter().claimIssue(
				{ id: bobs.alias, sourceId: bobs.alias },
				"alice@local",
			),
		);
		const two = await as("alice", () =>
			adapter().claimIssue(
				{ id: held.alias, sourceId: held.alias },
				"alice@local",
			),
		);

		expect(one).toEqual({ kind: "contested", by: "user bob" });
		expect(two).toEqual({ kind: "contested", by: "sb session api" });
		expect(await bs.store.get(bobs.uid)).toEqual(before);
	});

	test("a status move to In Progress still starts the ticket for its assignee", async () => {
		const bobs = await createIssue(
			bs,
			fields("Bob's", { assignee: "bob" }),
			alice,
		);
		const res = await as("alice", () =>
			adapter().updateIssueStatus(bobs.alias, "in-progress"),
		);
		expect(res).toEqual({ success: true });
		expect((await bs.store.get(bobs.uid))?.local.holder).toEqual({
			kind: "user",
			user: "bob",
		});
	});

	test("an update whose status move fails names the fields it already applied", async () => {
		const r = await createIssue(bs, fields("Later"), alice);
		await bs.store.transact(r.uid, "ttt", (rec) => {
			rec.local.until = new Date(Date.now() + 3600_000).toISOString();
			return rec;
		});
		const res = await adapter().updateIssue(r.alias, {
			title: "Later, renamed",
			statusId: "in-progress",
		});
		expect(res.success).toBe(false);
		expect(res.error).toContain("already applied: title");
		expect((await bs.store.get(r.uid))?.local.title).toBe("Later, renamed");
	});
});

describe("refusals", () => {
	test("an unmigrated .ttt/local board is refused and the refusal names the command", async () => {
		mkdirSync(path.join(dir, "local"), { recursive: true });
		writeFileSync(path.join(dir, "local", "board.toon"), "version: 1\n");
		await expect(bs.board()).rejects.toThrow("ttt migrate --to-store");
		const res = await adapter()
			.getIssue("MP-1")
			.catch((e: Error) => e);
		expect(String(res)).toContain("ttt migrate --to-store");
		const comment = await adapter().addComment("MP-1", "hi");
		expect(comment.success).toBe(false);
		expect(String(comment.error)).toContain("ttt migrate --to-store");
	});

	test("a store holding only work sb offered to sessions keeps its prefix: a board with another key is refused", async () => {
		const d = path.join(
			mkdtempSync(path.join(tmpdir(), "ttt-offered-")),
			".ttt",
		);
		mkdirSync(d);
		const other = boardStore(d);
		await other.store.init({ root: other.root() });
		await other.store.create("pool", {
			local: { state: "open", title: "Offered", reach: "offered" },
		});

		await expect(
			initBoard(
				{
					version: 1,
					team: { key: "MP", name: "MP" },
					next_number: 1,
					statuses: STATUSES,
					labels: [],
				},
				other,
			),
		).rejects.toThrow("re-run with --team L");
		expect((await other.info())?.prefix).toBe("L");
	});

	test("a prefix equal to the workspace's Linear key is refused", async () => {
		await expect(bs.store.setRemoteKeys(["MP"])).rejects.toThrow(
			"equals a remote key",
		);
		await bs.store.setRemoteKeys(["ENG"]);
		await expect(bs.store.setPrefix("ENG")).rejects.toThrow(
			"equals a remote key",
		);
	});
});
