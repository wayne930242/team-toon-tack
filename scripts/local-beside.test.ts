/**
 * The local board beside a remote source: a record of the work store (sb's
 * pool posted it) is read, commented, assigned, edited, and canceled by
 * its alias, `local:<alias>`, or uid in a Linear workspace, while the
 * source's own tickets stay the source's.
 */
import { describe, expect, test } from "bun:test";
import { openStore } from "@weihung1017/work-store";
import { storeDir } from "./lib/personal-paths.js";
import { makeGitHubWorkspace } from "./test-support/github-workspace.js";
import {
	type LinearWorkspace,
	makeLinearWorkspace,
	runCli,
} from "./test-support/linear-workspace.js";

/** sb's pool posts a record into the workspace's store. */
function poolPost(ws: LinearWorkspace, title: string) {
	const store = openStore(storeDir(ws.dir));
	store.init({ root: ws.dir });
	return store.create("pool", {
		by: { session: "01a253b4-0000", name: "api" },
		local: { state: "open", title, body: "posted by sb" },
	});
}

describe("local records in a Linear workspace", () => {
	test("show, comment, assign, edit, and cancel reach the store; MP-1 stays Linear's", async () => {
		const ws = makeLinearWorkspace({ "MP-1": { state: "s-todo" } });
		const posted = poolPost(ws, "Port the parser");
		expect(posted.alias).toBe("L-1");

		for (const id of ["L-1", "l-1", "local:L-1", posted.uid]) {
			const shown = await runCli(ws, "show.ts", [id, "--remote"]);
			expect(shown.exitCode, `${id}: ${shown.stderr}`).toBe(0);
			expect(shown.stdout).toContain("Port the parser");
		}
		const json = await runCli(ws, "../bin/cli.ts", [
			"show",
			"L-1",
			"--remote",
			"--json",
		]);
		expect(JSON.parse(json.stdout).data.ticket).toMatchObject({
			id: "L-1",
			link: `item:${posted.uid}`,
			status: "Todo",
		});

		const commented = await runCli(ws, "comment.ts", [
			"L-1",
			"-m",
			"Looked at it",
		]);
		expect(commented.exitCode, commented.stderr).toBe(0);
		const edited = await runCli(ws, "edit.ts", [
			"L-1",
			"-t",
			"Port the parser v2",
		]);
		expect(edited.exitCode, edited.stderr).toBe(0);
		const assigned = await runCli(ws, "assign.ts", ["L-1", "-a", "me"]);
		expect(assigned.exitCode, assigned.stderr).toBe(0);

		const store = openStore(storeDir(ws.dir));
		const record = store.get("L-1");
		expect(record?.local.title).toBe("Port the parser v2");
		expect(record?.local.for).toEqual({ user: "u1" });
		expect(record?.local.notes?.map((n) => n.text)).toEqual(["Looked at it"]);

		const canceled = await runCli(ws, "cancel.ts", ["L-1", "-y"]);
		expect(canceled.exitCode, canceled.stderr).toBe(0);
		expect(store.get("L-1")?.local.state).toBe("dropped");

		// The source's own ticket is still read at Linear
		const linear = await runCli(ws, "show.ts", ["MP-1", "--remote"]);
		expect(linear.exitCode, linear.stderr).toBe(0);
		expect(
			linear.requests.some((r) => r.name === "issue" || r.name === "issues"),
		).toBe(true);
	}, 60_000);

	test("assignment: a local record never takes a Linear assignment", async () => {
		const ws = makeLinearWorkspace({}, { localConfig: { current_user: [] } });
		const item = poolPost(ws, "Local");
		const r = await runCli(ws, "claim.ts", [item.alias]);
		expect(r.stderr).not.toContain("current_user");
		expect(
			r.requests.some(
				(q) => q.name === "updateIssue" || q.name === "claimState",
			),
		).toBe(false);
	});

	test("a GitHub workspace reaches a local record that its key-checking parser would refuse", async () => {
		const ws = makeGitHubWorkspace({
			3: { title: "Three", state: "open", labels: [] },
		});
		poolPost(ws, "Local work");
		const shown = await runCli(ws, "show.ts", ["L-1", "--remote"]);
		expect(shown.exitCode, shown.stderr).toBe(0);
		expect(shown.stdout).toContain("Local work");
		const ticket = await runCli(ws, "show.ts", ["3", "--remote"]);
		expect(ticket.exitCode, ticket.stderr).toBe(0);
		expect(ticket.stdout).toContain("Three");
	}, 60_000);
});
