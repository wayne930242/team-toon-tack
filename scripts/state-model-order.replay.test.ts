/**
 * Replays of the work-order bug paths (docs/state-models/order-*) against
 * the real CLI and the fake Linear. Red on main d313895 for the modeled
 * reason. Each replay is skipped until the fix named above it lands.
 */
import { test } from "bun:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { decode } from "@toon-format/toon";
import { EXIT_CODES } from "./lib/machine/index.js";
import type { WorkOrder } from "./lib/order/types.js";
import {
	type LinearWorkspace,
	makeLinearWorkspace,
	readLocalStatuses,
	readRemote,
	runCli,
} from "./test-support/linear-workspace.js";

const today = (() => {
	const now = new Date();
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
})();
const ORDER = `app/${today}-a`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function readOrder(ws: LinearWorkspace, id = ORDER): WorkOrder {
	return decode(
		readFileSync(path.join(ws.dir, "orders", `${id}.toon`), "utf8"),
		{ strict: false },
	) as unknown as WorkOrder;
}
const order = (
	ws: LinearWorkspace,
	args: string[],
	env: Record<string, string> = {},
	stdin?: string,
) => runCli(ws, "order.ts", args, env, stdin);

async function openWith(ws: LinearWorkspace, ids: string[]): Promise<void> {
	const r = await runCli(ws, "claim.ts", [
		...ids,
		"--order",
		"auto",
		"--project",
		"app",
	]);
	assert.equal(r.exitCode, 0, r.stderr);
}

async function sealedWithTwo(
	localConfig?: Record<string, unknown>,
): Promise<LinearWorkspace> {
	const ws = makeLinearWorkspace(
		{ "MP-1": { state: "s-todo" }, "MP-2": { state: "s-todo" } },
		localConfig ? { localConfig } : {},
	);
	await openWith(ws, ["MP-1", "MP-2"]);
	await order(ws, [
		"set",
		ORDER,
		"MP-1",
		"--head",
		"1111111",
		"--review",
		"P0/P1=0",
	]);
	await order(ws, [
		"set",
		ORDER,
		"MP-2",
		"--head",
		"2222222",
		"--review",
		"P0/P1=0",
	]);
	const rv = await order(ws, ["review", ORDER, "MP-1", "MP-2"]);
	assert.equal(rv.exitCode, 0, rv.stderr);
	const s = await order(ws, ["seal", ORDER, "--gated-head", "aaaaaaa"]);
	assert.equal(s.exitCode, 0, s.stderr);
	return ws;
}

const writable = async (ws: LinearWorkspace) =>
	(await order(ws, ["set", ORDER, "MP-1", "--branch", "probe"])).exitCode === 0;

// --- OrderTransfer: SingleWriter -------------------------------------------------

test("control: after export --handoff and import, only the receiver writes", async () => {
	const box = makeLinearWorkspace({ "MP-1": { state: "s-todo" } });
	await openWith(box, ["MP-1"]);
	const block = await order(box, ["export", ORDER, "--handoff"]);
	const mac = makeLinearWorkspace(
		{ "MP-1": { state: "s-todo" } },
		{ sameRemoteAs: box },
	);
	assert.equal(
		(await order(mac, ["import", "-"], {}, block.stdout)).exitCode,
		0,
	);
	assert.deepEqual([await writable(box), await writable(mac)], [false, true]);
});

test("OrderTransfer#1 SingleWriter: importing a block exported without --handoff leaves two writers", async () => {
	const box = makeLinearWorkspace({ "MP-1": { state: "s-todo" } });
	await openWith(box, ["MP-1"]);
	const block = await order(box, ["export", ORDER]);
	const mac = makeLinearWorkspace(
		{ "MP-1": { state: "s-todo" } },
		{ sameRemoteAs: box },
	);
	const imported = await order(mac, ["import", "-"], {}, block.stdout);
	// W1: a block exported without --handoff is refused (--force aside)
	assert.notEqual(imported.exitCode, 0, "the plain export was imported");
	assert.match(imported.stderr, /not handed off/);
	// Rule: only one side writes the order at a time
	assert.deepEqual(
		[await writable(box), await writable(mac)].filter(Boolean).length,
		1,
		`box and mac both accept writes; import said: ${imported.stderr.trim().split("\n")[0]}`,
	);
});

test("OrderTransfer#2 SingleWriter: the sender importing its own handoff block becomes a second writer", async () => {
	const box = makeLinearWorkspace({ "MP-1": { state: "s-todo" } });
	await openWith(box, ["MP-1"]);
	const block = await order(box, ["export", ORDER, "--handoff"]);
	const mac = makeLinearWorkspace(
		{ "MP-1": { state: "s-todo" } },
		{ sameRemoteAs: box },
	);
	await order(mac, ["import", "-"], {}, block.stdout);
	// The box imports the block it pasted into the MR description
	const self = await order(box, ["import", "-"], {}, block.stdout);
	// W2: a handed-off copy takes only a newer version, not its own block
	assert.notEqual(self.exitCode, 0, "the sender took its own block back");
	assert.equal(
		[await writable(box), await writable(mac)].filter(Boolean).length,
		1,
		"box and mac both accept writes",
	);
});

// --- OrderTransfer: NoLostWrite -----------------------------------------------------

test("OrderTransfer#3 NoLostWrite: an old block from the MR description comes back and erases a recorded head", async () => {
	const box = makeLinearWorkspace({ "MP-1": { state: "s-todo" } });
	await openWith(box, ["MP-1"]);
	const old = await order(box, ["export", ORDER]); // pasted into the MR description
	await order(box, ["set", ORDER, "MP-1", "--head", "1234567"]);
	await order(box, ["export", ORDER, "--handoff"]); // this one went elsewhere
	const mac = makeLinearWorkspace(
		{ "MP-1": { state: "s-todo" } },
		{ sameRemoteAs: box },
	);
	// the integrator takes the MR's block; W1 refuses it, so it forces it
	const plain = await order(mac, ["import", "-"], {}, old.stdout);
	assert.notEqual(plain.exitCode, 0, "the plain export was imported");
	await order(mac, ["import", "-", "--force"], {}, old.stdout);
	const back = await order(mac, ["export", ORDER, "--handoff"]);
	const imported = await order(box, ["import", "-"], {}, back.stdout);
	// W2: the box's handed-off copy refuses a copy forked before its handoff
	assert.notEqual(
		imported.exitCode,
		0,
		"the fork replaced the handed-off copy",
	);
	// Rule: an import never drops a write the replaced copy held
	assert.equal(readOrder(box).tickets[0].head, "1234567");
});

// --- OrderSeal ------------------------------------------------------------------------

test("OrderSeal#1 SealMatchesHeads: set --head on a sealed order leaves it sealed on the old gate", async () => {
	const ws = await sealedWithTwo();
	const set = await order(ws, ["set", ORDER, "MP-1", "--head", "3333333"]);
	assert.equal(set.exitCode, 0, set.stderr);
	const o = readOrder(ws);
	// Rule (proposed): while sealed, every ticket in review has the head the gate checked
	assert.notEqual(
		o.stage,
		"sealed",
		`still sealed at ${o.train.gated_head} with MP-1 head ${o.tickets[0].head}`,
	);
});

test("OrderSeal#2 SealMatchesBatch: drop after the seal keeps the seal that gated the dropped ticket", async () => {
	const ws = await sealedWithTwo();
	const drop = await order(ws, ["drop", ORDER, "MP-2", "--reason", "gate red"]);
	assert.equal(drop.exitCode, 0, drop.stderr);
	const o = readOrder(ws);
	// Rule (proposed): while sealed, the gate checked exactly the tickets in review
	assert.notEqual(
		o.stage,
		"sealed",
		`still sealed at ${o.train.gated_head} without MP-2`,
	);
});

// --- OrderClose -------------------------------------------------------------------------

test("control: close in remote mode leaves every done ticket Done at the source", async () => {
	const ws = await sealedWithTwo();
	const c = await order(ws, ["close", ORDER, "--merged", "bbbbbbb"]);
	assert.equal(c.exitCode, 0, c.stderr);
	assert.equal(readOrder(ws).stage, "closed");
	assert.deepEqual(
		[readRemote(ws)["MP-1"].status, readRemote(ws)["MP-2"].status],
		["Done", "Done"],
	);
});

test("OrderClose#1 DoneInOrderIsDoneAtSource: close in local mode, then sync --update", async () => {
	const ws = await sealedWithTwo({ status_source: "local" });
	const c = await order(ws, ["close", ORDER, "--merged", "bbbbbbb"]);
	assert.equal(c.exitCode, 0, c.stderr);
	assert.equal(readOrder(ws).stage, "closed");
	// Rule: a ticket the order marks done is Done at the source. (Since F4
	// sync --update also pushes a local completion to Done, so the source is
	// checked before it too.)
	assert.deepEqual(
		[readRemote(ws)["MP-1"].status, readRemote(ws)["MP-2"].status],
		["Done", "Done"],
	);
	await runCli(ws, "sync.ts", ["--update"]);
	// Rule: a ticket the order marks done is Done at the source
	assert.deepEqual(
		[readRemote(ws)["MP-1"].status, readRemote(ws)["MP-2"].status],
		["Done", "Done"],
	);
});

test("OrderClose local mode: a ticket the source sent back after its review was pushed is not closed (A-F008)", async () => {
	const ws = await sealedWithTwo({ status_source: "local" });
	// The review goes up with sync --update; then MP-1 is sent back to work
	const up = await runCli(ws, "sync.ts", ["--update"]);
	assert.equal(up.exitCode, 0, up.stderr);
	assert.equal(readRemote(ws)["MP-1"].status, "In Review");
	const remote = JSON.parse(readFileSync(ws.statePath, "utf8"));
	remote.issues["MP-1"].state = "s-progress";
	writeFileSync(ws.statePath, JSON.stringify(remote));

	const c = await order(ws, ["close", ORDER, "--merged", "bbbbbbb"]);
	assert.equal(c.exitCode, EXIT_CODES.refused, c.stdout);
	assert.match(c.stdout + c.stderr, /MP-1.*In Progress at the source/);
	assert.deepEqual(
		[readRemote(ws)["MP-1"].status, readRemote(ws)["MP-2"].status],
		["In Progress", "Done"],
	);
	assert.notEqual(readOrder(ws).stage, "closed");
});

test("OrderClose local mode: a send-back stays refused after a plain sync pulled it into cycle.toon (A-F008)", async () => {
	const ws = await sealedWithTwo({ status_source: "local" });
	const up = await runCli(ws, "sync.ts", ["--update"]);
	assert.equal(up.exitCode, 0, up.stderr);
	assert.equal(readRemote(ws)["MP-1"].status, "In Review");
	const remote = JSON.parse(readFileSync(ws.statePath, "utf8"));
	remote.issues["MP-1"].state = "s-progress";
	writeFileSync(ws.statePath, JSON.stringify(remote));
	// A read-only sync: cycle.toon now shows In Progress, as the source does
	const pull = await runCli(ws, "sync.ts", []);
	assert.equal(pull.exitCode, 0, pull.stderr);
	assert.equal(readLocalStatuses(ws)["MP-1"], "in-progress");

	const c = await order(ws, ["close", ORDER, "--merged", "bbbbbbb"]);
	assert.equal(c.exitCode, EXIT_CODES.refused, c.stdout);
	assert.match(c.stdout + c.stderr, /MP-1.*In Progress at the source/);
	assert.deepEqual(
		[readRemote(ws)["MP-1"].status, readRemote(ws)["MP-2"].status],
		["In Progress", "Done"],
	);
	assert.notEqual(readOrder(ws).stage, "closed");
});

test("OrderClose local mode: a review never pushed, then a plain sync, still closes (A-F008)", async () => {
	const ws = await sealedWithTwo({ status_source: "local" });
	// The reviews stay local; a read-only sync runs before the merge
	const pull = await runCli(ws, "sync.ts", []);
	assert.equal(pull.exitCode, 0, pull.stderr);
	const cycle = readFileSync(path.join(ws.dir, "cycle.toon"), "utf8");
	assert.doesNotMatch(cycle, /reviewPushedAt/);

	const c = await order(ws, ["close", ORDER, "--merged", "bbbbbbb"]);
	assert.equal(c.exitCode, 0, c.stdout + c.stderr);
	assert.deepEqual(
		[readRemote(ws)["MP-1"].status, readRemote(ws)["MP-2"].status],
		["Done", "Done"],
	);
	assert.equal(readOrder(ws).stage, "closed");
});

test(
	"OrderClose local mode: a review pushed whose re-read failed, then sent back, is not closed (F009)",
	{ timeout: 20000 },
	async () => {
		const ws = await sealedWithTwo({ status_source: "local" });
		// The reviews go up; in review they leave the filter, and the re-read
		// of their state fails, so the sync keeps them as they were
		const up = await runCli(ws, "sync.ts", ["--update"], {
			MOCK_LINEAR_FAIL_QUERY: "workflowState",
		});
		assert.equal(up.exitCode, 0, up.stdout + up.stderr);
		assert.match(up.stderr, /could not read MP-1/);
		assert.equal(readRemote(ws)["MP-1"].status, "In Review");
		// The source sends MP-1 back to Todo, the status cycle.toon last saw
		const remote = JSON.parse(readFileSync(ws.statePath, "utf8"));
		remote.issues["MP-1"].state = "s-todo";
		writeFileSync(ws.statePath, JSON.stringify(remote));
		assert.equal((await runCli(ws, "sync.ts", [])).exitCode, 0);

		const c = await order(ws, ["close", ORDER, "--merged", "bbbbbbb"]);
		assert.equal(c.exitCode, EXIT_CODES.refused, c.stdout);
		assert.match(c.stdout + c.stderr, /MP-1.*Todo at the source/);
		assert.deepEqual(
			[readRemote(ws)["MP-1"].status, readRemote(ws)["MP-2"].status],
			["Todo", "Done"],
		);
		assert.notEqual(readOrder(ws).stage, "closed");
	},
);

test(
	"OrderClose local mode: a ticket reviewed again here after a send-back closes, its new review not pushed yet (A-F008)",
	{ timeout: 20000 },
	async () => {
		const ws = await sealedWithTwo({ status_source: "local" });
		assert.equal((await runCli(ws, "sync.ts", ["--update"])).exitCode, 0);
		const remote = JSON.parse(readFileSync(ws.statePath, "utf8"));
		remote.issues["MP-1"].state = "s-progress";
		writeFileSync(ws.statePath, JSON.stringify(remote));
		assert.equal((await runCli(ws, "sync.ts", [])).exitCode, 0);
		// Reworked and reviewed again on this machine, then gated and sealed
		const rw = await order(ws, ["rework", ORDER, "MP-1", "--reason", "fix"]);
		assert.equal(rw.exitCode, 0, rw.stdout + rw.stderr);
		await order(ws, [
			"set",
			ORDER,
			"MP-1",
			"--head",
			"3333333",
			"--review",
			"ok",
		]);
		assert.equal((await order(ws, ["review", ORDER, "MP-1"])).exitCode, 0);
		const s = await order(ws, ["seal", ORDER, "--gated-head", "ccccccc"]);
		assert.equal(s.exitCode, 0, s.stdout + s.stderr);

		const c = await order(ws, ["close", ORDER, "--merged", "bbbbbbb"]);
		assert.equal(c.exitCode, 0, c.stdout + c.stderr);
		assert.deepEqual(
			[readRemote(ws)["MP-1"].status, readRemote(ws)["MP-2"].status],
			["Done", "Done"],
		);
	},
);

test(
	"OrderClose#2 OneOrderComment: two close runs at once comment twice",
	{ timeout: 20000 },
	async () => {
		const ws = await sealedWithTwo();
		// Run 1 looks the tickets up, finds no marker, and is held before it comments
		const r1 = order(ws, ["close", ORDER, "--merged", "bbbbbbb"], {
			MOCK_LINEAR_DELAY: "createComment=2500",
		});
		await sleep(1200);
		const r2 = await order(ws, ["close", ORDER, "--merged", "bbbbbbb"]);
		await r1;
		assert.equal(r2.exitCode, 0, r2.stderr);
		// Rule: each completed ticket gets one comment
		assert.equal(readRemote(ws)["MP-1"].comments.length, 1);
	},
);

// --- OrderClaim -------------------------------------------------------------------------

test(
	"OrderClaim#1 RefusedClaimTouchesNothing: a seal landing during claim --order leaves the ticket claimed outside the order",
	{ timeout: 20000 },
	async () => {
		const ws = makeLinearWorkspace({
			"MP-1": { state: "s-todo" },
			"MP-4": { state: "s-todo" },
		});
		await openWith(ws, ["MP-1"]);
		await order(ws, ["review", ORDER, "MP-1"]);
		await order(ws, ["set", ORDER, "MP-1", "--review", "P0/P1=0"]);
		// claim checks the order, then is held on the source (workflowStates)
		const claim = runCli(ws, "claim.ts", ["MP-4", "--order", ORDER], {
			MOCK_LINEAR_DELAY: "workflowStates=2500",
		});
		await sleep(1200);
		const seal = await order(ws, ["seal", ORDER, "--gated-head", "aaaaaaa"]);
		const c = await claim;
		const held = readOrder(ws).tickets.find((t) => t.id === "MP-4");
		// Until O1 the seal landed and the claim failed after moving MP-4. With
		// O1, MP-4 is in the order before the source moves, so the seal is
		// refused. Either way the rules hold:
		// a refused claim changed nothing, and a claim that exits 0 put the
		// ticket in the order and in progress at the source
		if (c.exitCode !== 0) {
			assert.equal(readRemote(ws)["MP-4"].status, "Todo");
			assert.equal(held, undefined);
		} else {
			assert.equal(readRemote(ws)["MP-4"].status, "In Progress");
			assert.equal(held?.state, "in-progress");
			assert.notEqual(seal.exitCode, 0, "the seal saw MP-4 in progress");
			assert.notEqual(readOrder(ws).stage, "sealed");
		}
	},
);

test("OrderClaim: a claim --order the source refuses is withdrawn from the order", async () => {
	const ws = makeLinearWorkspace({
		"MP-1": { state: "s-todo" },
		"MP-4": { state: "s-todo" },
	});
	await openWith(ws, ["MP-1"]);
	const c = await runCli(ws, "claim.ts", ["MP-4", "--order", ORDER], {
		MOCK_LINEAR_FAIL_UPDATE: "MP-4",
	});
	assert.equal(c.exitCode, EXIT_CODES.refused);
	assert.match(c.stderr, /withdrew MP-4/);
	assert.equal(readRemote(ws)["MP-4"].status, "Todo");
	assert.deepEqual(
		readOrder(ws).tickets.map((t) => t.id),
		["MP-1"],
	);
});
