/**
 * `ttt done` and work orders (fix D1 of docs/state-models/order-close): a
 * ticket an unclosed local order holds is closed by the order's writer
 * (`ttt order close`), so `ttt done` refuses it unless `--force`.
 */
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { EXIT_CODES } from "./lib/machine/index.js";
import {
	type LinearWorkspace,
	makeLinearWorkspace,
	readRemote,
	runCli,
} from "./test-support/linear-workspace.js";

const today = (() => {
	const now = new Date();
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
})();
const ORDER = `app/${today}-a`;

async function claimedIntoOrder(): Promise<LinearWorkspace> {
	const ws = makeLinearWorkspace({
		"MP-1": { state: "s-todo" },
		"MP-2": { state: "s-todo" },
	});
	const claimed = await runCli(ws, "claim.ts", [
		"MP-1",
		"MP-2",
		"--order",
		"auto",
		"--project",
		"app",
	]);
	expect(claimed.exitCode, claimed.stderr).toBe(0);
	return ws;
}

test("ttt done refuses a ticket an unclosed local order holds, naming the order's close", async () => {
	const ws = await claimedIntoOrder();
	const refused = await runCli(ws, "done-job.ts", ["MP-1", "-m", "merged"]);
	expect(refused.exitCode).toBe(EXIT_CODES.refused);
	expect(refused.stderr).toContain(`work order ${ORDER} holds MP-1`);
	expect(refused.stderr).toContain(`ttt order close ${ORDER} --merged <sha>`);
	expect(refused.stderr).toContain("--force");
	expect(readRemote(ws)["MP-1"].status).toBe("In Progress");
	expect(readRemote(ws)["MP-1"].comments).toEqual([]);
});

test("ttt done on a handed-off copy's ticket names the order's writer", async () => {
	const ws = await claimedIntoOrder();
	const exported = await runCli(ws, "order.ts", ["export", ORDER, "--handoff"]);
	expect(exported.exitCode, exported.stderr).toBe(0);
	const refused = await runCli(ws, "done-job.ts", ["MP-1", "-m", "merged"]);
	expect(refused.exitCode).toBe(EXIT_CODES.refused);
	expect(refused.stderr).toContain("handed off");
	expect(refused.stderr).toContain("its writer closes MP-1");
	expect(readRemote(ws)["MP-1"].status).toBe("In Progress");
});

test("ttt done --force completes it; a ticket the order dropped is not held", async () => {
	const ws = await claimedIntoOrder();
	const dropped = await runCli(ws, "order.ts", [
		"drop",
		ORDER,
		"MP-2",
		"--reason",
		"not on this train",
	]);
	expect(dropped.exitCode, dropped.stderr).toBe(0);
	const free = await runCli(ws, "done-job.ts", ["MP-2", "-m", "standalone"]);
	expect(free.exitCode, free.stderr).toBe(0);
	expect(readRemote(ws)["MP-2"].status).toBe("Done");

	const forced = await runCli(ws, "done-job.ts", [
		"MP-1",
		"-m",
		"merged",
		"--force",
	]);
	expect(forced.exitCode, forced.stderr).toBe(0);
	expect(forced.stderr).toContain(`work order ${ORDER} holds MP-1`);
	expect(readRemote(ws)["MP-1"].status).toBe("Done");
});

/** A workspace whose order file holds MP-1 and cannot be read any more. */
async function brokenOrder(): Promise<{ ws: LinearWorkspace; file: string }> {
	const ws = await claimedIntoOrder();
	const file = path.join(ws.dir, "orders", `${ORDER}.toon`);
	writeFileSync(file, "id: [unfinished\n");
	return { ws, file };
}

test("ttt done refuses while an order file is unreadable, naming it, and writes nothing", async () => {
	const { ws, file } = await brokenOrder();
	const list = path.join(ws.dir, "list.json");
	writeFileSync(list, JSON.stringify([{ id: "MP-1", message: "merged" }]));
	for (const args of [
		["MP-1", "-m", "merged"],
		["MP-1", "-m", "merged", "--from-remote"],
		["--list", list],
	]) {
		const refused = await runCli(ws, "done-job.ts", args);
		expect(refused.exitCode, refused.stderr).toBe(EXIT_CODES.refused);
		expect(refused.stderr).toContain(file);
		expect(refused.stderr).toContain("--force");
		expect(readRemote(ws)["MP-1"].status).toBe("In Progress");
		expect(readRemote(ws)["MP-1"].comments).toEqual([]);
	}

	const forced = await runCli(ws, "done-job.ts", [
		"MP-1",
		"-m",
		"merged",
		"--force",
	]);
	expect(forced.exitCode, forced.stderr).toBe(0);
	expect(forced.stderr).toContain(file);
	expect(readRemote(ws)["MP-1"].status).toBe("Done");
});

test("ttt done refuses when the orders folder cannot be listed; a missing one holds nothing", async () => {
	const ws = makeLinearWorkspace({
		"MP-1": { state: "s-progress" },
		"MP-2": { state: "s-progress" },
	});
	const free = await runCli(ws, "done-job.ts", ["MP-1", "-m", "x"]);
	expect(free.exitCode, free.stderr).toBe(0);
	const orders = path.join(ws.dir, "orders");
	writeFileSync(orders, "");
	const refused = await runCli(ws, "done-job.ts", ["MP-2", "-m", "x"]);
	expect(refused.exitCode, refused.stderr).toBe(EXIT_CODES.refused);
	expect(refused.stderr).toContain(orders);
	expect(readRemote(ws)["MP-2"].status).toBe("In Progress");
});
