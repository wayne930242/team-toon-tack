import { test } from "bun:test";
import assert from "node:assert/strict";
import {
	addTickets,
	adoptCarried,
	adoptImported,
	applyReturnNotice,
	assertReturnable,
	buildReturnNotice,
	closeIfComplete,
	dropTicket,
	handOff,
	markCarriedAway,
	markInReview,
	markTicketDone,
	newOrder,
	nextCode,
	parseOrderId,
	parseTestRun,
	reclaim,
	recordMerge,
	returnTickets,
	reviewStaleness,
	reworkTicket,
	sealOrder,
	setTicket,
	setTrain,
	validateOrder,
} from "./model.js";
import { OrderError, type WorkOrder } from "./types.js";

/**
 * Record a passing review for the current head on every in-review ticket
 * without one, as `ttt order set --head --review` does: seal needs both.
 */
function approved<
	T extends {
		tickets: {
			state: string;
			review?: string;
			head?: string;
			review_head?: string;
		}[];
	},
>(order: T): T {
	for (const ticket of order.tickets) {
		if (ticket.state !== "in-review" || ticket.review) continue;
		ticket.review = "P0/P1=0";
		ticket.head ??= "0a1b2c3";
		ticket.review_head = ticket.head;
	}
	return order;
}

const box = { by: "coord@box", at: "2026-11-11T01:00:00.000Z" };
const mac = { by: "integ@mac", at: "2026-11-11T05:00:00.000Z" };

/** An order with MP-1 and MP-2 in review, sealed at `gated`. */
function sealedOrder(): WorkOrder {
	const order = newOrder("app/2026-11-11-a", box);
	addTickets(order, ["MP-1", "MP-2"], box);
	markInReview(order, ["MP-1", "MP-2"], box);
	sealOrder(approved(order), "5d6e7f8", box);
	return order;
}

test("nextCode walks a, b, ... z, aa for the given date only", () => {
	assert.equal(nextCode([], "2026-11-11"), "2026-11-11-a");
	assert.equal(
		nextCode(["2026-11-10-a", "2026-11-11-a", "2026-11-11-b"], "2026-11-11"),
		"2026-11-11-c",
	);
	const letters = [..."abcdefghijklmnopqrstuvwxyz"].map(
		(l) => `2026-11-11-${l}`,
	);
	assert.equal(nextCode(letters, "2026-11-11"), "2026-11-11-aa");
});

test("an order id is <project>/<code> and cannot leave the orders directory", () => {
	assert.deepEqual(parseOrderId("app/2026-11-11-a"), {
		project: "app",
		code: "2026-11-11-a",
	});
	for (const bad of ["app", "a/b/c", "../x", "app/..", "app/.hidden", "/x"]) {
		assert.throws(() => parseOrderId(bad), OrderError, bad);
	}
});

test("parseTestRun reads command, sha and result, with defaults from the ticket", () => {
	assert.deepEqual(
		parseTestRun(
			"bun test scripts/x --filter=a @ 1a2b3c4 = 12 pass",
			"ffffff0",
			"t",
		),
		{
			command: "bun test scripts/x --filter=a",
			sha: "1a2b3c4",
			result: "12 pass",
			at: "t",
		},
	);
	assert.deepEqual(parseTestRun("npm run lint", "ffffff0", "t"), {
		command: "npm run lint",
		sha: "ffffff0",
		result: "pass",
		at: "t",
	});
	assert.throws(
		() => parseTestRun("npm run lint", undefined, "t"),
		/names no commit/,
	);
	assert.throws(
		() => parseTestRun("x @ not-a-sha", undefined, "t"),
		/commit SHA/,
	);
});

test("setTicket checks a standalone risk against the already recorded head", () => {
	const order = newOrder("app/2026-11-11-a", box);
	addTickets(order, ["MP-1"], box);
	const head = "b".repeat(40);
	const risk = `heavy @ ${head} | scope: writers | signals: migration`;
	setTicket(order, "MP-1", { head }, box);
	assert.throws(
		() =>
			setTicket(
				order,
				"MP-1",
				{ risk: risk.replace(head, "a".repeat(40)) },
				box,
			),
		/same full SHA/,
	);
	assert.equal(order.tickets[0].risk, undefined);
	assert.equal(setTicket(order, "MP-1", { risk }, box).risk, risk);
});

test("setTicket records fields and appends test runs; a bad run changes nothing", () => {
	const order = newOrder("app/2026-11-11-a", box);
	addTickets(order, ["MP-1"], box);

	setTicket(
		order,
		"MP-1",
		{ mr: "!812", head: "1a2b3c4", tests: ["bun test = pass"] },
		box,
	);
	setTicket(order, "MP-1", { tests: ["npm run lint @ 2b3c4d5 = fail"] }, box);

	const [ticket] = order.tickets;
	assert.equal(ticket.mr, "!812");
	assert.deepEqual(
		ticket.tests.map((r) => `${r.command}@${r.sha}=${r.result}`),
		["bun test@1a2b3c4=pass", "npm run lint@2b3c4d5=fail"],
	);

	assert.throws(
		() => setTicket(order, "MP-1", { branch: "x", tests: ["t @ zzz"] }, box),
		OrderError,
	);
	assert.equal(
		ticket.branch,
		undefined,
		"a refused set leaves the ticket as it was",
	);
	assert.throws(
		() => setTicket(order, "MP-9", { mr: "!1" }, box),
		/ttt claim MP-9 --order/,
	);
	assert.throws(() => setTicket(order, "MP-1", {}, box), /Nothing to record/);
});

test("seal needs every ticket in review or dropped, then takes no more tickets", () => {
	const order = newOrder("app/2026-11-11-a", box);
	addTickets(order, ["MP-1", "MP-2"], box);
	markInReview(order, ["MP-1"], box);

	assert.throws(
		() => sealOrder(approved(order), "5d6e7f8", box),
		/MP-2 still in progress.*ttt order review.*ttt order drop/,
	);
	dropTicket(order, "MP-2", "not ready", box);
	sealOrder(approved(order), "5d6e7f8", box);

	assert.equal(order.stage, "sealed");
	assert.equal(order.train.gated_head, "5d6e7f8");
	assert.throws(
		() => addTickets(order, ["MP-3"], box),
		/takes no more tickets.*--order auto/,
	);
	assert.throws(
		() => markInReview(order, ["MP-3"], box),
		/takes no more tickets/,
	);

	// A reworked ticket stays in its order: new head, new review, new gate
	setTicket(order, "MP-1", { head: "2b3c4d5", review: "P0/P1=0" }, box);
	sealOrder(order, "6e7f8a9", box);
	assert.equal(order.train.gated_head, "6e7f8a9");
});

test("a dropped ticket comes back when it is claimed into the open order again", () => {
	const order = newOrder("app/2026-11-11-a", box);
	addTickets(order, ["MP-1"], box);
	dropTicket(order, "MP-1", "blocked", box);

	assert.deepEqual(addTickets(order, ["MP-1"], box), ["MP-1"]);
	assert.equal(order.tickets[0].state, "in-progress");
	assert.equal(order.tickets[0].reason, undefined);
	assert.deepEqual(addTickets(order, ["MP-1"], box), [], "already there");
});

test("a handed-off copy refuses every write and says how to get it back", () => {
	const order = sealedOrder();
	handOff(order, box);

	const writes: (() => void)[] = [
		() => setTicket(order, "MP-1", { mr: "!1" }, box),
		() => markInReview(order, ["MP-1"], box),
		() => setTrain(order, { mr: "!900" }, box),
		() => sealOrder(approved(order), "5d6e7f8", box),
		() => dropTicket(order, "MP-1", "x", box),
		() => handOff(order, box),
		() => recordMerge(order, "9a8b7c6", undefined, box),
	];
	for (const write of writes) {
		assert.throws(
			write,
			/read-only.*ttt order import.*ttt order reclaim app\/2026-11-11-a/,
		);
	}

	reclaim(order, box);
	assert.equal(order.handed_off, undefined);
	setTrain(order, { mr: "!900" }, box);
	assert.throws(() => reclaim(order, box), /not handed off/);
});

test("the importer becomes the writer; a writable or newer local copy is kept", () => {
	const exported = sealedOrder();
	handOff(exported, box);
	exported.rev = 7;

	const imported = adoptImported(exported, undefined, mac, false);
	assert.equal(imported.owner, "integ@mac");
	assert.equal(imported.handed_off, undefined);
	assert.equal(imported.log.at(-1)?.event, "imported from coord@box");

	const writableLocal = { ...sealedOrder(), rev: 3 };
	assert.throws(
		() => adoptImported(exported, writableLocal, mac, false),
		/writable copy.*--force/,
	);
	adoptImported(exported, writableLocal, mac, true);

	const newerLocal = { ...sealedOrder(), rev: 9 };
	handOff(newerLocal, box);
	assert.throws(
		() => adoptImported(exported, newerLocal, mac, false),
		/rev 7\) is not newer than the one this machine handed off \(rev 9\)/,
	);
});

test("import takes only a handoff, and a handed-off copy only a newer one written after it", () => {
	// A plain export leaves its sender writing: refused unless --force
	const plain = { ...sealedOrder(), rev: 4 };
	assert.throws(
		() => adoptImported(plain, undefined, mac, false),
		/not handed off.*export app\/2026-11-11-a --handoff.*--force/,
	);
	assert.equal(adoptImported(plain, undefined, mac, true).owner, "integ@mac");

	// The sender's own block back: same revision, refused
	const local = { ...sealedOrder(), rev: 4 };
	handOff(local, box);
	const block = structuredClone(local);
	assert.throws(
		() => adoptImported(block, local, box, false),
		/not newer than the one this machine handed off/,
	);

	// The receiver's later handoff descends from ours: taken
	const back = adoptImported(structuredClone(block), undefined, mac, false);
	back.rev = 6;
	handOff(back, mac);
	assert.equal(adoptImported(back, local, box, false).owner, "coord@box");

	// A copy forked before the handoff, however high its rev: refused, and
	// the message says it was not written after the handoff, not that it is old
	const fork = { ...sealedOrder(), rev: 9 };
	handOff(fork, mac);
	assert.throws(
		() => adoptImported(fork, local, box, false),
		/rev 9\) was not written after this machine handed off its copy \(rev 4\)/,
	);
	adoptImported(fork, local, box, true);
});

test("merge is recorded once: a rerun is a no-op, another commit is refused", () => {
	const open = newOrder("app/2026-11-11-a", box);
	assert.throws(
		() => recordMerge(open, "9a8b7c6", undefined, mac),
		/not sealed.*ttt order seal/,
	);

	const order = sealedOrder();
	assert.throws(
		() => recordMerge(order, undefined, undefined, mac),
		/--merged <sha>/,
	);
	assert.throws(() => recordMerge(order, "nope", undefined, mac), /commit SHA/);

	assert.equal(recordMerge(order, "9a8b7c6", "v1.2.0", mac), true);
	assert.equal(order.stage, "merged");
	assert.equal(recordMerge(order, "9a8b7c6", "v1.2.0", mac), false);
	assert.equal(recordMerge(order, undefined, undefined, mac), false);
	assert.throws(
		() => recordMerge(order, "0000000", undefined, mac),
		/already records merge commit 9a8b7c6/,
	);
	assert.throws(
		() => recordMerge(order, undefined, "v9", mac),
		/already records version v1.2.0/,
	);
});

test("the order closes when its last in-review ticket is done; dropped ones do not hold it", () => {
	const order = sealedOrder();
	dropTicket(order, "MP-2", "returned", box);
	// The drop reopened the order: it is gated and sealed again without MP-2
	assert.equal(order.stage, "open");
	sealOrder(approved(order), "6e7f8a9", box);
	recordMerge(order, "9a8b7c6", undefined, mac);

	assert.equal(closeIfComplete(order, mac), false);
	markTicketDone(order, "MP-1", "Done", mac);
	assert.equal(closeIfComplete(order, mac), true);
	assert.equal(order.stage, "closed");
	assert.deepEqual(
		order.tickets.map((t) => t.state),
		["done", "dropped"],
	);
	assert.throws(
		() => setTicket(order, "MP-1", { mr: "!1" }, mac),
		/is closed.*ttt order open/,
	);
});

test("validateOrder rejects text that is not a work order", () => {
	const good = JSON.parse(JSON.stringify(sealedOrder()));
	assert.deepEqual(validateOrder(good), sealedOrder());

	const first = good.tickets[0];
	const broken: [string, Record<string, unknown>][] = [
		["id", { ...good, id: "../../etc/passwd" }],
		["stage", { ...good, stage: "shipped" }],
		["owner", { ...good, owner: undefined }],
		["tickets", { ...good, tickets: "MP-1" }],
		["state", { ...good, tickets: [{ ...first, state: "merged" }] }],
		["listed twice", { ...good, tickets: [first, first] }],
	];
	for (const [what, value] of broken) {
		assert.throws(() => validateOrder(value), OrderError, what);
	}
	assert.throws(() => validateOrder("just text"), OrderError);
});

test("a returned ticket keeps its record, never blocks seal or close, and returns only once", () => {
	const order = newOrder("app/2026-11-11-a", box);
	addTickets(order, ["MP-1", "MP-2"], box);
	setTicket(order, "MP-2", { mr: "!813", head: "1a2b3c4" }, box);
	markInReview(order, ["MP-1", "MP-2"], box);
	sealOrder(approved(order), "5d6e7f8", box);

	assert.deepEqual(returnTickets(order, ["MP-2"], "pair not ready", mac), [
		"MP-2",
	]);
	const later = { by: "integ@mac", at: "2026-11-11T06:00:00.000Z" };
	assert.deepEqual(returnTickets(order, ["MP-2"], "again", later), []);
	const returned = order.tickets[1];
	assert.equal(returned.state, "returned");
	assert.deepEqual(returned.returned, { ...mac, reason: "pair not ready" });
	assert.equal(returned.mr, "!813");
	assert.throws(() => returnTickets(order, ["MP-9"], "x", mac), /not in order/);
	assert.throws(() => returnTickets(order, ["MP-1"], " ", mac), /--reason/);
	assert.throws(
		() => setTicket(order, "MP-2", { mr: "!1" }, mac),
		/was returned.*ttt order carry/,
	);
	assert.throws(
		() => markInReview(order, ["MP-2"], mac),
		/returned.*cannot go to review/,
	);

	// Sealing again accepts it like a dropped ticket
	sealOrder(approved(order), "6e7f8a9", mac);
	recordMerge(order, "9a8b7c6", undefined, mac);
	markTicketDone(order, "MP-1", "Done", mac);
	assert.equal(closeIfComplete(order, mac), true);
	assert.equal(returned.state, "returned");
	assert.throws(
		() => returnTickets(sealedDone(), ["MP-1"], "x", mac),
		/already done/,
	);
});

function sealedDone(): WorkOrder {
	const order = sealedOrder();
	recordMerge(order, "9a8b7c6", undefined, mac);
	markTicketDone(order, "MP-1", "Done", mac);
	return order;
}

test("rework reopens a sealed order and clears its gated head; a merged order refuses", () => {
	const order = sealedOrder();

	assert.equal(reworkTicket(order, "MP-1", "gate red", mac), true);
	assert.equal(order.stage, "open");
	assert.equal(order.train.gated_head, undefined);
	assert.equal(order.tickets[0].state, "in-progress");
	assert.deepEqual(order.tickets[0].reworked, { ...mac, reason: "gate red" });
	assert.match(order.log.at(-1)?.event ?? "", /gated head 5d6e7f8 cleared/);
	// Asking again changes nothing
	assert.equal(reworkTicket(order, "MP-1", "gate red", mac), false);
	assert.throws(
		() => sealOrder(approved(order), "6e7f8a9", mac),
		/still in progress/,
	);

	// In an open order only the ticket moves
	assert.equal(reworkTicket(order, "MP-2", "review fix", mac), true);
	assert.equal(order.stage, "open");

	const merged = sealedOrder();
	recordMerge(merged, "9a8b7c6", undefined, mac);
	assert.throws(
		() => reworkTicket(merged, "MP-1", "late", mac),
		/already merged.*ttt order return/,
	);
	const dropped = sealedOrder();
	dropTicket(dropped, "MP-2", "x", mac);
	assert.throws(
		() => reworkTicket(dropped, "MP-2", "x", mac),
		/only a ticket in review/,
	);
});

test("a review is stale once the head it was recorded on moves, however the SHAs are abbreviated", () => {
	const order = newOrder("app/2026-11-11-a", box);
	addTickets(order, ["MP-1"], box);
	const ticket = setTicket(
		order,
		"MP-1",
		{ head: "1a2b3c4d5e6f", review: "P0/P1=0" },
		box,
	);
	assert.equal(ticket.review_head, "1a2b3c4d5e6f");
	assert.equal(reviewStaleness(ticket), undefined);

	setTicket(order, "MP-1", { head: "1a2b3c4" }, box);
	assert.equal(reviewStaleness(ticket), undefined, "the same commit, shorter");

	setTicket(order, "MP-1", { head: "2b3c4d5" }, box);
	assert.deepEqual(reviewStaleness(ticket), {
		reviewed: "1a2b3c4d5e6f",
		head: "2b3c4d5",
	});
	assert.match(order.log.at(-1)?.event ?? "", /review stale/);

	setTicket(order, "MP-1", { review: "P0/P1=0 again" }, box);
	assert.equal(reviewStaleness(ticket), undefined);
});

test("carry fills in a ticket claimed without its history, revives one that left, and refuses a done one", () => {
	const source = newOrder("app/2026-11-11-a", box);
	addTickets(source, ["MP-1", "MP-2", "MP-3"], box);
	for (const id of ["MP-1", "MP-2", "MP-3"]) {
		setTicket(
			source,
			id,
			{
				branch: `agent/${id}`,
				mr: "!812",
				head: "1a2b3c4",
				review: "P0/P1=0",
				tests: ["bun test = pass"],
			},
			box,
		);
	}
	const dest = newOrder("app/2026-11-11-b", box);
	// MP-1 was claimed again without history and got a new head since;
	// MP-2 was here before and dropped
	addTickets(dest, ["MP-1", "MP-2"], box);
	setTicket(dest, "MP-1", { head: "2b3c4d5", tests: ["bun test = pass"] }, mac);
	dropTicket(dest, "MP-2", "later", box);

	const carried = adoptCarried(dest, source.id, source.tickets, mac);

	assert.deepEqual(carried, ["MP-1", "MP-2", "MP-3"]);
	const [one, two, three] = dest.tickets;
	assert.equal(one.head, "2b3c4d5", "its own head stays");
	assert.equal(one.mr, "!812");
	assert.deepEqual(reviewStaleness(one), {
		reviewed: "1a2b3c4",
		head: "2b3c4d5",
	});
	assert.deepEqual(
		one.tests.map((r) => r.sha),
		["1a2b3c4", "2b3c4d5"],
	);
	assert.equal(two.state, "in-progress");
	assert.equal(two.reason, undefined);
	assert.equal(two.branch, "agent/MP-2");
	assert.equal(three.carried_from?.order, source.id);
	// A second carry from the same source changes nothing
	assert.deepEqual(adoptCarried(dest, source.id, source.tickets, mac), []);

	assert.deepEqual(markCarriedAway(source, ["MP-1", "MP-2"], dest.id, mac), [
		"MP-1",
		"MP-2",
	]);
	assert.equal(source.tickets[0].reason, `carried to ${dest.id}`);
	assert.deepEqual(markCarriedAway(source, ["MP-1"], dest.id, mac), []);

	markInReview(dest, ["MP-1", "MP-2", "MP-3"], mac);
	// MP-1's carried review is stale: only a forced seal takes it
	assert.throws(() => sealOrder(approved(dest), "5d6e7f8", mac), /--force/);
	sealOrder(approved(dest), "5d6e7f8", mac, true);
	assert.throws(
		() => adoptCarried(dest, source.id, source.tickets, mac),
		/takes no more tickets/,
	);
	assert.throws(
		() => adoptCarried(source, source.id, source.tickets, mac),
		/from itself/,
	);
});

test("a return notice lands on a handed-off copy once, and does not undo a carry made since", () => {
	const coordinator = sealedOrder();
	handOff(coordinator, box);
	const integrator = adoptImported(
		structuredClone(coordinator),
		undefined,
		mac,
		false,
	);
	setTicket(integrator, "MP-2", { head: "1a2b3c4" }, mac);
	returnTickets(integrator, ["MP-2"], "pair not ready", mac);
	const notice = buildReturnNotice(integrator, ["MP-1", "MP-2"], mac);
	assert.deepEqual(
		notice.tickets.map((t) => t.id),
		["MP-2"],
		"only returned tickets travel",
	);

	assert.deepEqual(applyReturnNotice(coordinator, notice, box), ["MP-2"]);
	assert.equal(coordinator.tickets[1].state, "returned");
	assert.equal(coordinator.tickets[1].head, "1a2b3c4", "the writer's record");
	assert.ok(coordinator.handed_off);
	assert.deepEqual(applyReturnNotice(coordinator, notice, box), []);

	reclaim(coordinator, box);
	markCarriedAway(coordinator, ["MP-2"], "app/2026-11-11-b", box);
	assert.deepEqual(applyReturnNotice(coordinator, notice, box), []);
	assert.equal(coordinator.tickets[1].state, "dropped");

	assert.throws(
		() => applyReturnNotice(newOrder("app/other", box), notice, box),
		/is for order app\/2026-11-11-a/,
	);
});

test("carrying a ticket back keeps this order's own history where the source has none", () => {
	const dest = newOrder("app/2026-11-12-a", box);
	addTickets(dest, ["MP-1"], box);
	setTicket(
		dest,
		"MP-1",
		{
			branch: "agent/MP-1",
			mr: "!900",
			head: "1a2b3c4",
			review: "P0/P1=0",
			tests: ["bun test = pass"],
		},
		box,
	);
	dropTicket(dest, "MP-1", "later", box);
	const source = newOrder("app/2026-11-12-b", box);
	addTickets(source, ["MP-1"], box);
	setTicket(source, "MP-1", { head: "2b3c4d5" }, box);

	assert.deepEqual(adoptCarried(dest, source.id, source.tickets, mac), [
		"MP-1",
	]);
	const back = dest.tickets[0];
	assert.equal(back.state, "in-progress");
	assert.equal(back.head, "2b3c4d5", "the source's newer head wins");
	assert.equal(back.branch, "agent/MP-1");
	assert.equal(back.mr, "!900");
	assert.equal(back.review, "P0/P1=0");
	assert.deepEqual(
		back.tests.map((r) => r.sha),
		["1a2b3c4"],
	);
	assert.equal(back.carried_from?.order, source.id);
});

test("return refuses a dropped ticket and names why it left", () => {
	const order = newOrder("app/2026-11-12-c", box);
	addTickets(order, ["MP-1"], box);
	dropTicket(order, "MP-1", "carried to app/2026-11-12-d", box);
	assert.throws(
		() => assertReturnable(order, ["MP-1"]),
		/dropped .*carried to app\/2026-11-12-d/,
	);
});

test("a new head or verdict, a drop, or a return reopens a sealed order; branch and tests do not", () => {
	const reopenedBy = (change: (order: WorkOrder) => void) => {
		const order = sealedOrder();
		change(order);
		return [order.stage, order.train.gated_head];
	};
	assert.deepEqual(
		reopenedBy((o) => setTicket(o, "MP-1", { head: "1a2b3c4" }, box)),
		["open", undefined],
	);
	assert.deepEqual(
		reopenedBy((o) => setTicket(o, "MP-1", { review: "P0/P1=0" }, box)),
		["open", undefined],
	);
	assert.deepEqual(
		reopenedBy((o) => dropTicket(o, "MP-2", "gate red", box)),
		["open", undefined],
	);
	assert.deepEqual(
		reopenedBy((o) => returnTickets(o, ["MP-2"], "waits", box)),
		["open", undefined],
	);
	assert.deepEqual(
		reopenedBy((o) =>
			setTicket(o, "MP-1", { branch: "b", tests: ["bun test @ 1a2b3c4"] }, box),
		),
		["sealed", "5d6e7f8"],
	);
});

test("a merged order refuses set and drop, and still takes a return", () => {
	const order = sealedOrder();
	recordMerge(order, "9a8b7c6", undefined, mac);
	assert.throws(
		() => setTicket(order, "MP-1", { head: "1a2b3c4" }, mac),
		/already merged/,
	);
	assert.throws(() => dropTicket(order, "MP-2", "late", mac), /already merged/);
	assert.deepEqual(returnTickets(order, ["MP-2"], "reverted", mac), ["MP-2"]);
	assert.equal(order.stage, "merged");
});

test("seal refuses a ticket in review with no review or a stale one, unless forced", () => {
	const order = newOrder("app/2026-11-11-a", box);
	addTickets(order, ["MP-1", "MP-2"], box);
	setTicket(order, "MP-1", { head: "1a2b3c4", review: "P0/P1=0" }, box);
	setTicket(order, "MP-1", { head: "2b3c4d5" }, box);
	markInReview(order, ["MP-1", "MP-2"], box);
	assert.throws(
		() => sealOrder(order, "5d6e7f8", box),
		/MP-1 \(reviewed 1a2b3c4, head now 2b3c4d5\), MP-2 \(no review\)/,
	);
	assert.equal(order.stage, "open");
	sealOrder(order, "5d6e7f8", box, true);
	assert.equal(order.stage, "sealed");
	assert.match(order.log.at(-1)?.event ?? "", /forced over MP-1/);
});

test("seal refuses a review recorded before the ticket had a head, unless forced (A-F003)", () => {
	const order = newOrder("app/2026-11-11-a", box);
	addTickets(order, ["MP-1"], box);
	setTicket(order, "MP-1", { review: "P0/P1=0" }, box);
	setTicket(order, "MP-1", { head: "2b3c4d5" }, box);
	markInReview(order, ["MP-1"], box);
	assert.deepEqual(reviewStaleness(order.tickets[0]), {
		reviewed: undefined,
		head: "2b3c4d5",
	});
	assert.throws(
		() => sealOrder(order, "5d6e7f8", box),
		/MP-1 \(review not recorded for a head, head now 2b3c4d5\)/,
	);
	assert.equal(order.stage, "open");

	// An older order's verdict with no review_head is not bound either
	const legacy = newOrder("app/2026-11-11-b", box);
	addTickets(legacy, ["MP-2"], box);
	setTicket(legacy, "MP-2", { head: "1a2b3c4", review: "P0/P1=0" }, box);
	delete legacy.tickets[0].review_head;
	markInReview(legacy, ["MP-2"], box);
	assert.throws(() => sealOrder(legacy, "5d6e7f8", box), /--force/);

	// Carrying it does not bind it to the head either
	const dest = newOrder("app/2026-11-11-c", mac);
	adoptCarried(dest, legacy.id, legacy.tickets, mac);
	assert.equal(dest.tickets[0].review_head, undefined);

	sealOrder(order, "5d6e7f8", box, true);
	assert.match(order.log.at(-1)?.event ?? "", /forced over MP-1/);
});

test("seal refuses a reviewed ticket that has no head, unless forced (A-F003)", () => {
	const order = newOrder("app/2026-11-11-a", box);
	addTickets(order, ["MP-1"], box);
	setTicket(order, "MP-1", { review: "P0/P1=0" }, box);
	markInReview(order, ["MP-1"], box);
	assert.equal(order.tickets[0].head, undefined);
	assert.throws(
		() => sealOrder(order, "5d6e7f8", box),
		/MP-1 \(review not recorded for a head, no head\).*--force/,
	);
	assert.equal(order.stage, "open");
	sealOrder(order, "5d6e7f8", box, true);
	assert.equal(order.stage, "sealed");
	assert.match(order.log.at(-1)?.event ?? "", /forced over MP-1/);
});

test("an import keeps a return this handed-off copy recorded that the imported copy does not know (A-F011)", () => {
	const linuxBox = { by: "dev@linux", at: "2026-11-11T07:00:00.000Z" };
	// box hands off to mac; mac hands off to linux
	const local = { ...sealedOrder(), rev: 4 };
	handOff(local, box);
	const atMac = adoptImported(structuredClone(local), undefined, mac, false);
	atMac.rev = 6;
	handOff(atMac, mac);
	const macExport = structuredClone(atMac);
	const atLinux = adoptImported(
		structuredClone(macExport),
		undefined,
		linuxBox,
		false,
	);
	atLinux.rev = 7;
	// linux returns MP-2; its notice lands on box's read-only copy
	returnTickets(atLinux, ["MP-2"], "pair not ready", linuxBox);
	applyReturnNotice(local, buildReturnNotice(atLinux, ["MP-2"], linuxBox), box);

	// mac's older handoff reaches box: the return must not be dropped
	const imported = adoptImported(structuredClone(macExport), local, box, false);
	const mp2 = imported.tickets.find((t) => t.id === "MP-2");
	assert.equal(mp2?.state, "returned");
	assert.equal(mp2?.returned?.reason, "pair not ready");
	assert.match(imported.log.at(-1)?.event ?? "", /kept the return of MP-2/);
	// mac's copy was sealed over MP-2 in review: that gate no longer holds (A-F013)
	assert.equal(macExport.stage, "sealed");
	assert.equal(imported.stage, "open");
	assert.equal(imported.train.gated_head, undefined);
	assert.match(
		imported.log.at(-1)?.event ?? "",
		/order reopened, gated head 5d6e7f8 cleared/,
	);

	// A copy that knows the return (and claimed it back since) is taken as it is
	const known = structuredClone(atLinux);
	known.tickets = known.tickets.map((t) =>
		t.id === "MP-2" ? { id: "MP-2", state: "in-progress", tests: [] } : t,
	);
	handOff(known, linuxBox);
	const later = adoptImported(known, local, box, false);
	assert.equal(
		later.tickets.find((t) => t.id === "MP-2")?.state,
		"in-progress",
	);

	// One done in the imported copy cannot take the return: refused
	const done = structuredClone(macExport);
	for (const t of done.tickets) if (t.id === "MP-2") t.state = "done";
	assert.throws(
		() => adoptImported(done, local, box, false),
		/MP-2.*done.*--force/,
	);
});
