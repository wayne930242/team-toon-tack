import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { WorkRecord } from "@weihung1017/work-store";
import { releaseOp } from "@weihung1017/work-store/rules";
import { boardStore } from "../local/store.js";
import type { TicketFacts } from "./facts.js";
import {
	type BoundContext,
	BoundRecords,
	crossSourceRefusal,
	syncBound,
} from "./records.js";

/** A workspace whose store is bound to Linear team MP; `me` is user u1 (me@example.com). */
async function workspace(binding = true) {
	const project = mkdtempSync(path.join(tmpdir(), "ttt-bound-"));
	const dir = path.join(project, ".ttt");
	mkdirSync(dir);
	const bs = boardStore(dir);
	await bs.store.init({ root: project });
	if (binding) {
		await bs.store.setBinding({ source: "linear", targets: ["MP"] });
		await bs.store.setRemoteKeys(["MP"]);
	}
	const lines: string[] = [];
	const ctx: BoundContext = {
		bs,
		user: "u1",
		identities: ["me@example.com"],
		log: (l) => lines.push(l),
	};
	return { bs, ctx, lines };
}

const facts = (
	id: string,
	status: string,
	type: string,
	over: Partial<TicketFacts> = {},
): TicketFacts => ({
	id,
	title: `Task ${id}`,
	status,
	type,
	priority: 2,
	created: "2026-10-01T00:00:00.000Z",
	...over,
});
const todo = (id: string, over: Partial<TicketFacts> = {}) =>
	facts(id, "Todo", "unstarted", over);
const done = (id: string) => facts(id, "Done", "completed");

const boundTo = (
	id: string,
	local: Partial<WorkRecord["local"]> = {},
	extra: Record<string, unknown> = {},
) => ({
	local: { state: "open" as const, title: `Task ${id}`, ...local },
	remote: {
		source: "linear" as const,
		target: "MP",
		id,
		cache: { status: "Todo", type: "unstarted" },
	},
	...extra,
});

/** A record ended because its ticket was read closed. */
const closedTo = (id: string, local: Partial<WorkRecord["local"]> = {}) => {
	const r = boundTo(id, local);
	return {
		...r,
		remote: {
			...r.remote,
			cache: {
				status: "Done",
				type: "completed",
				read: "2026-12-01T00:00:00.000Z",
			},
		},
	};
};

async function byTicket(ctx: BoundContext, id: string) {
	const { records } = await ctx.bs.store.list({ reach: true });
	return records.filter((r) => r.remote?.id === id);
}

describe("ttt sync writes the bound records", () => {
	test("a Todo ticket of the user's or nobody's gets a bound record; others get none", async () => {
		const { ctx } = await workspace();

		const summary = await syncBound(
			ctx,
			[
				{ facts: todo("MP-1") },
				{ facts: todo("MP-2", { assignee: "me@example.com" }) },
				{ facts: todo("MP-3", { assignee: "other@example.com" }) },
				{ facts: facts("MP-4", "In Progress", "started") },
				{ facts: todo("MP-5"), hidden: true },
				{ facts: done("MP-6") },
			],
			{ full: false },
		);

		expect(summary?.created).toBe(2);
		const [one] = await byTicket(ctx, "MP-1");
		expect(one.local).toMatchObject({ state: "open", title: "Task MP-1" });
		expect(one.local.for).toBeUndefined();
		expect(one.remote).toMatchObject({
			source: "linear",
			target: "MP",
			id: "MP-1",
			created: "2026-10-01T00:00:00.000Z",
			cache: { status: "Todo", type: "unstarted", priority: 2 },
		});
		expect(one.remote?.bound).toBeString();
		expect(one.remote?.cache?.read).toBeString();
		expect(await byTicket(ctx, "MP-2")).toHaveLength(1);
		for (const id of ["MP-3", "MP-4", "MP-5", "MP-6"]) {
			expect(await byTicket(ctx, id)).toHaveLength(0);
		}
		// A second sync makes no second record
		await syncBound(ctx, [{ facts: todo("MP-1") }], { full: false });
		expect(await byTicket(ctx, "MP-1")).toHaveLength(1);
	});

	test("a closed ticket ends its record (done or dropped), a held one included; a reopened ticket reopens it", async () => {
		const { ctx } = await workspace();
		const s = ctx.bs.store;
		const a = await s.create("sync", boundTo("MP-1"));
		const b = await s.create(
			"sync",
			boundTo("MP-2", {
				state: "claimed",
				holder: { kind: "session", session: "01a2b3c4-x", name: "api" },
			}),
		);
		const c = await s.create("sync", boundTo("MP-3"));
		const d = await s.create(
			"sync",
			closedTo("MP-4", { state: "done", ended: "2026-12-01T00:00:00.000Z" }),
		);

		const summary = await syncBound(
			ctx,
			[
				{ facts: done("MP-1") },
				{ facts: done("MP-2") },
				{ facts: facts("MP-3", "Canceled", "canceled") },
				{ facts: todo("MP-4") },
			],
			{ full: false },
		);

		expect(summary).toMatchObject({ ended: 3, reopened: 1, failed: 0 });
		expect((await s.get(a.uid))?.local).toMatchObject({ state: "done" });
		expect((await s.get(a.uid))?.remote?.cache).toMatchObject({
			status: "Done",
			type: "completed",
		});
		const held = await s.get(b.uid);
		expect(held?.local.state).toBe("done");
		expect(held?.local.holder).toBeUndefined();
		expect((await s.get(c.uid))?.local.state).toBe("dropped");
		const back = await s.get(d.uid);
		expect(back?.local.state).toBe("open");
		expect(back?.local.ended).toBeUndefined();
	});

	test("a record sb ended while its ticket is open stays done after a sync reads the ticket open (P4-F001)", async () => {
		const { ctx } = await workspace();
		const s = ctx.bs.store;
		const r = await s.create(
			"sync",
			boundTo(
				"MP-1",
				{
					state: "claimed",
					holder: { kind: "session", session: "01a2b3c4-x" },
				},
				{},
			),
		);
		await s.transactSteps(r.uid, "pool", [
			(x) => releaseOp(x, { now: Date.now(), why: "", outcome: "done" }),
		]);

		const summary = await syncBound(
			ctx,
			[{ facts: facts("MP-1", "In Review", "started") }],
			{ full: false },
		);

		expect((await s.get(r.uid))?.local.state).toBe("done");
		expect(summary?.reopened).toBe(0);
		expect((await s.get(r.uid))?.remote?.cache?.status).toBe("In Review");
	});

	test("a read older than the record's last read changes nothing: a stale concurrent read never wins (P4-F001)", async () => {
		const { ctx } = await workspace();
		const s = ctx.bs.store;
		const read = "2026-12-11T10:00:00.000Z";
		const r = await s.create(
			"sync",
			closedTo("MP-1", { state: "done", ended: read }),
		);
		await s.transactSteps(r.uid, "sync", [
			(x) => ({
				...x,
				remote: {
					...(x.remote as NonNullable<typeof x.remote>),
					cache: { status: "Done", type: "completed", read },
				},
			}),
		]);
		const before = await s.get(r.uid);

		await syncBound(
			ctx,
			[
				{
					facts: todo("MP-1", {
						readAt: Date.parse("2026-12-11T09:59:00.000Z"),
					}),
				},
			],
			{ full: false },
		);

		expect(await s.get(r.uid)).toEqual(before);
	});

	test("an sb record carrying ext.sb.ticket is bound, keeping its uid and ext.sb; a closed ticket then ends it", async () => {
		const { ctx } = await workspace();
		const s = ctx.bs.store;
		const sbExt = { ticket: "MP-6", task: { graph: "single-loop" } };
		const open = await s.create("pool", {
			local: { state: "open", title: "sb item" },
			ext: { sb: sbExt },
		});
		const closing = await s.create("pool", {
			local: { state: "open", title: "sb item 2" },
			ext: { sb: { ticket: "MP-7" } },
		});

		await syncBound(ctx, [{ facts: todo("MP-6") }, { facts: done("MP-7") }], {
			full: false,
		});

		const bound = await s.get(open.uid);
		expect(bound?.remote).toMatchObject({ source: "linear", id: "MP-6" });
		expect(bound?.local.title).toBe("sb item");
		expect(JSON.stringify(bound?.ext?.sb)).toBe(JSON.stringify(sbExt));
		expect(await byTicket(ctx, "MP-6")).toHaveLength(1);
		const ended = await s.get(closing.uid);
		expect(ended?.remote?.id).toBe("MP-7");
		expect(ended?.local.state).toBe("done");
	});

	test("a full sync reads each live record's ticket it did not read, and ends the closed ones", async () => {
		const { ctx, lines } = await workspace();
		const s = ctx.bs.store;
		const gone = await s.create("sync", boundTo("MP-9"));
		const missing = await s.create("sync", boundTo("MP-10"));
		const sb = await s.create("pool", {
			local: { state: "open", title: "sb" },
			ext: { sb: { ticket: "MP-11" } },
		});
		await s.create(
			"sync",
			boundTo("MP-12", { state: "done", ended: "2026-12-01T00:00:00.000Z" }),
		);
		const read: string[] = [];

		await syncBound(ctx, [{ facts: todo("MP-1") }], {
			full: true,
			read: async (id) => {
				read.push(id);
				if (id === "MP-10") return null;
				return id === "MP-11" ? todo(id) : done(id);
			},
		});

		expect(read.sort()).toEqual(["MP-10", "MP-11", "MP-9"]);
		expect((await s.get(gone.uid))?.local.state).toBe("done");
		expect((await s.get(missing.uid))?.local.state).toBe("open");
		expect(lines.join("\n")).toContain("MP-10 is not at the source");
		expect((await s.get(sb.uid))?.remote?.id).toBe("MP-11");
		// A single-ticket sync reads nothing more
		read.length = 0;
		await syncBound(ctx, [], { full: false, read: async () => null });
		expect(read).toEqual([]);
	});

	test("a full sync re-reads only records last read over 6 h ago, oldest first, at most 20, and stamps a missing ticket's read (P4-F002)", async () => {
		const { ctx } = await workspace();
		const s = ctx.bs.store;
		const hoursAgo = (h: number) =>
			new Date(Date.now() - h * 3_600_000).toISOString();
		for (let n = 1; n <= 22; n++) {
			await s.create("sync", {
				...boundTo(`MP-${n}`),
				remote: {
					...boundTo(`MP-${n}`).remote,
					cache: { status: "Todo", type: "unstarted", read: hoursAgo(100 - n) },
				},
			});
		}
		await s.create("sync", {
			...boundTo("MP-50"),
			remote: {
				...boundTo("MP-50").remote,
				cache: { status: "Todo", type: "unstarted", read: hoursAgo(1) },
			},
		});
		const read: string[] = [];

		await syncBound(ctx, [], {
			full: true,
			read: async (id) => {
				read.push(id);
				return null;
			},
		});

		expect(read).toHaveLength(20);
		expect(read.slice(0, 3)).toEqual(["MP-1", "MP-2", "MP-3"]);
		expect(read).not.toContain("MP-21");
		expect(read).not.toContain("MP-50");
		// Missing at the source: stamped, so the next sync reads the two left
		read.length = 0;
		await syncBound(ctx, [], {
			full: true,
			read: async (id) => {
				read.push(id);
				return null;
			},
		});
		expect(read.sort()).toEqual(["MP-21", "MP-22"]);
	});

	test("a re-read that answers under another id or throws is stamped, so the next sync within 6 h skips it (P4-F009)", async () => {
		const { ctx } = await workspace();
		const s = ctx.bs.store;
		await s.create("sync", boundTo("MP-5"));
		await s.create("sync", boundTo("MP-6"));
		const read: string[] = [];
		const reader = async (id: string) => {
			read.push(id);
			// MP-5 moved to another team; MP-6's read fails every time
			if (id === "MP-5") return todo("QA-7");
			throw new Error("503 from the source");
		};

		await syncBound(ctx, [], { full: true, read: reader });
		expect(read.sort()).toEqual(["MP-5", "MP-6"]);
		read.length = 0;
		await syncBound(ctx, [], { full: true, read: reader });

		expect(read).toEqual([]);
	});

	test("work offered to sessions is absent: neither bound nor ended", async () => {
		const { ctx } = await workspace();
		const s = ctx.bs.store;
		const offered = await s.create("pool", {
			local: { state: "open", title: "offered", reach: "offered" },
			ext: { sb: { ticket: "MP-6" } },
		});
		const file = path.join(ctx.bs.dir, "records", `${offered.uid}.json`);
		const before = readFileSync(file, "utf8");

		await syncBound(ctx, [{ facts: done("MP-6") }], { full: false });

		expect(readFileSync(file, "utf8")).toBe(before);
	});

	test("without a binding nothing is written", async () => {
		const { ctx } = await workspace(false);
		expect(
			await syncBound(ctx, [{ facts: todo("MP-1") }], { full: false }),
		).toBeUndefined();
		expect((await ctx.bs.store.list()).records).toHaveLength(0);
	});
});

describe("claim, handoff, close and create write the bound record", () => {
	test("a claim binds and claims for the user; a session's claim keeps its holder; another user's is handed over", async () => {
		const { ctx, lines } = await workspace();
		const s = ctx.bs.store;
		const session = await s.create(
			"sync",
			boundTo("MP-2", {
				state: "claimed",
				holder: { kind: "session", session: "01a2b3c4-x" },
			}),
		);
		const other = await s.create(
			"sync",
			boundTo("MP-3", {
				state: "claimed",
				holder: { kind: "user", user: "u9" },
			}),
		);
		const closed = await s.create(
			"sync",
			boundTo("MP-4", { state: "done", ended: "2026-12-01T00:00:00.000Z" }),
		);
		const br = (await BoundRecords.open(ctx)) as BoundRecords;
		const started = (id: string) =>
			facts(id, "In Progress", "started", { assignee: "me@example.com" });

		const made = await br.claim(started("MP-1"));
		await br.claim(started("MP-2"));
		await br.claim(started("MP-3"));
		await br.claim(started("MP-4"));

		expect(made?.local).toMatchObject({
			state: "claimed",
			holder: { kind: "user", user: "u1" },
		});
		expect(made?.remote?.cache).toMatchObject({
			type: "started",
			assignee: "me@example.com",
		});
		expect((await s.get(session.uid))?.local.holder).toMatchObject({
			kind: "session",
			session: "01a2b3c4-x",
		});
		expect(lines.join("\n")).toContain("sb session");
		expect((await s.get(other.uid))?.local.holder).toMatchObject({
			kind: "user",
			user: "u1",
		});
		expect((await s.get(closed.uid))?.local).toMatchObject({
			state: "claimed",
			holder: { kind: "user", user: "u1" },
		});
	});

	test("a claim the record's blocks refuse is reported, and the record stays bound and open", async () => {
		const { ctx, lines } = await workspace();
		const s = ctx.bs.store;
		const r = await s.create(
			"sync",
			boundTo("MP-1", { until: "2099-01-01T00:00:00.000Z" }),
		);
		const br = (await BoundRecords.open(ctx)) as BoundRecords;

		await br.claim(facts("MP-1", "In Progress", "started"));

		expect((await s.get(r.uid))?.local.state).toBe("open");
		expect((await s.get(r.uid))?.remote?.cache?.type).toBe("started");
		expect(lines.join("\n")).toContain("not recorded");
	});

	test("a released handoff returns the user's claim; without --release the claim stays", async () => {
		const { ctx } = await workspace();
		const s = ctx.bs.store;
		const mine = (id: string) =>
			s.create(
				"sync",
				boundTo(id, {
					state: "claimed",
					holder: { kind: "user", user: "u1" },
				}),
			);
		const kept = await mine("MP-1");
		const back = await mine("MP-2");
		const br = (await BoundRecords.open(ctx)) as BoundRecords;
		const review = (id: string) => facts(id, "In Review", "started");

		await br.handoff(review("MP-1"), false);
		await br.handoff(review("MP-2"), true);

		expect((await s.get(kept.uid))?.local.state).toBe("claimed");
		expect((await s.get(kept.uid))?.remote?.cache?.status).toBe("In Review");
		expect((await s.get(back.uid))?.local).toMatchObject({ state: "open" });
		expect((await s.get(back.uid))?.local.holder).toBeUndefined();
	});

	test("a close of a ticket with no record leaves an ended bound record, so ticket: waiters are reached", async () => {
		const { ctx } = await workspace();
		const s = ctx.bs.store;
		const waiter = await s.create("ttt", {
			local: { state: "open", title: "after MP-5", waits: ["ticket:MP-5"] },
		});
		const br = (await BoundRecords.open(ctx)) as BoundRecords;

		await br.close(done("MP-5"));
		await br.close(facts("MP-6", "In Review", "started"));

		const [r] = await byTicket(ctx, "MP-5");
		expect(r.local.state).toBe("done");
		expect(r.remote?.cache?.type).toBe("completed");
		expect((await s.linkStates())("ticket:MP-5")).toBe("landed");
		expect(await byTicket(ctx, "MP-6")).toHaveLength(0);
		expect((await s.get(waiter.uid))?.local.state).toBe("open");
	});

	test("create binds the record it promotes, keeping its uid; a ticket created in progress for the user is claimed", async () => {
		const { ctx } = await workspace();
		const s = ctx.bs.store;
		const item = await s.create("pool", {
			local: { state: "open", title: "promote me" },
		});
		const waiter = await s.create("pool", {
			local: { state: "open", title: "waits", waits: [`item:${item.uid}`] },
		});
		const br = (await BoundRecords.open(ctx)) as BoundRecords;

		await br.created(todo("MP-20"), item);
		await br.created(
			facts("MP-21", "In Progress", "started", {
				assignee: "me@example.com",
			}),
		);

		const promoted = await s.get(item.uid);
		expect(promoted?.remote).toMatchObject({ id: "MP-20", target: "MP" });
		expect(promoted?.alias).toBe(item.alias);
		expect((await s.get(waiter.uid))?.local.waits).toEqual([
			`item:${item.uid}`,
		]);
		const [own] = await byTicket(ctx, "MP-21");
		expect(own.local).toMatchObject({
			state: "claimed",
			holder: { kind: "user", user: "u1" },
		});
	});

	test("a ticket created for someone else gets no record; one for the user or nobody does (P4-F005)", async () => {
		const { ctx } = await workspace();
		const br = (await BoundRecords.open(ctx)) as BoundRecords;

		await br.created(todo("MP-30", { assignee: "bob@example.com" }));
		await br.created(todo("MP-31"));
		await br.created(todo("MP-32", { assignee: "me@example.com" }));

		expect(await byTicket(ctx, "MP-30")).toHaveLength(0);
		expect(await byTicket(ctx, "MP-31")).toHaveLength(1);
		expect(await byTicket(ctx, "MP-32")).toHaveLength(1);
	});

	test("a store read failing during a claim is reported, not thrown (P4-F007)", async () => {
		const { ctx, lines } = await workspace();
		const br = (await BoundRecords.open(ctx)) as BoundRecords;
		ctx.bs.store.linkStates = async () => {
			throw new Error("EIO: store unreadable");
		};

		await br.claim(facts("MP-1", "In Progress", "started"));

		expect(lines.join("\n")).toContain("EIO");
	});

	test("a Trello card binds to its own board in the binding; one outside it is skipped (P4-F003)", async () => {
		const { ctx } = await workspace(false);
		await ctx.bs.store.setBinding({ source: "trello", targets: ["b1", "b2"] });
		const br = (await BoundRecords.open(ctx)) as BoundRecords;

		await br.created(todo("qaCard01", { board: "b2" }));
		await br.created(todo("farCard1", { board: "b9" }));

		const [qa] = await byTicket(ctx, "qaCard01");
		expect(qa.remote?.target).toBe("b2");
		expect(await byTicket(ctx, "farCard1")).toHaveLength(0);
	});

	test("crossSourceRefusal names a record bound to another source, and passes one within the binding", async () => {
		const { ctx } = await workspace();
		const s = ctx.bs.store;
		await s.create("sync", {
			local: { state: "open", title: "gh" },
			remote: { source: "github", target: "o/app", id: "MP-1" },
		});
		await s.create("sync", {
			local: { state: "open", title: "qa" },
			remote: { source: "linear", target: "QA", id: "QA-1" },
		});
		await s.create("sync", boundTo("MP-2"));

		expect(await crossSourceRefusal(ctx.bs, "MP-1", "close")).toContain(
			"github",
		);
		expect(await crossSourceRefusal(ctx.bs, "QA-1", "handoff")).toContain("QA");
		expect(await crossSourceRefusal(ctx.bs, "MP-2", "close")).toBeUndefined();
		expect(await crossSourceRefusal(ctx.bs, "MP-3", "close")).toBeUndefined();
	});
});
