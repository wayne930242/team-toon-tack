/**
 * Work orders in pull and merge request descriptions, through the fake gh
 * and glab: `ttt order export --to-pr` and `import --from-pr`, fix P1 of
 * docs/state-models/order-transfer, and the train from claim on one machine
 * to close on another.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { decode } from "@toon-format/toon";
import { EXIT_CODES } from "./lib/machine/index.js";
import { PR_END, PR_START } from "./lib/order/pr-store.js";
import { renderOrderBlock } from "./lib/order/transfer.js";
import type { WorkOrder } from "./lib/order/types.js";
import type { ForgeIssueSeed } from "./test-support/forge-mock.js";
import {
	editForge,
	makeGitHubWorkspace,
	readForge,
} from "./test-support/github-workspace.js";
import { makeGitLabWorkspace } from "./test-support/gitlab-workspace.js";
import { runCli } from "./test-support/linear-workspace.js";
import {
	type LinearWorkspace,
	makeLocalWorkspace,
	runLocal,
} from "./test-support/local-workspace.js";

// Each test runs ttt a dozen times on two machines
setDefaultTimeout(60_000);

const today = (() => {
	const now = new Date();
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
})();
const ORDER = `app/${today}-a`;
const LABELS = {
	in_progress: "status: in progress",
	in_review: "status: in review",
};
const DESCRIPTION = "## Plan\r\nRoll the dice.\n\n- [ ] merge\n";
const COORD = { TTT_ACTOR: "coord@box" };
const INTEG = { TTT_ACTOR: "integ@mac" };

const seeds = (): Record<string, ForgeIssueSeed> => ({
	"3": {},
	"4": {},
	"7": { pull: true, head: "feat/x", body: DESCRIPTION },
});

/** A second machine's workspace on the same forge. */
function secondMachine(
	a: LinearWorkspace,
	make: () => LinearWorkspace,
): LinearWorkspace {
	const b = make();
	return {
		...b,
		statePath: a.statePath,
		env: { ...b.env, MOCK_FORGE_STATE: a.statePath },
	};
}

const order = (
	ws: LinearWorkspace,
	args: string[],
	env: Record<string, string> = COORD,
) => runCli(ws, "order.ts", args, env);

function readOrder(ws: LinearWorkspace): WorkOrder {
	const file = path.join(ws.dir, "orders", `${ORDER}.toon`);
	return decode(readFileSync(file, "utf8"), {
		strict: false,
	}) as unknown as WorkOrder;
}

const pullBody = (ws: LinearWorkspace) => readForge(ws).issues["7"].body ?? "";

async function claimed(ws: LinearWorkspace): Promise<void> {
	const run = await runCli(
		ws,
		"claim.ts",
		["SKALD-3", "SKALD-4", "--order", "auto", "--project", "app"],
		COORD,
	);
	expect(run.exitCode, run.stderr).toBe(0);
}

test("a writer exports declarations posted from a different checkout, to file or PR", async () => {
	const make = () => makeGitHubWorkspace(seeds(), { labels: LABELS });
	const writer = make();
	await claimed(writer);
	const worker = secondMachine(writer, make);
	const risk = `medium @ ${"a".repeat(40)} | scope: both callers | signals: shared interface`;
	const args = ["SKALD-3", "--risk", risk];
	const preview = await runCli(worker, "declare.ts", [
		...args,
		"--dry-run",
		"--toon",
	]);
	const { at, digest } = decode(preview.stdout) as {
		at: string;
		digest: string;
	};
	const post = await runCli(worker, "declare.ts", [
		...args,
		"--digest",
		digest,
		"--at",
		at,
	]);
	expect(post.exitCode, post.stderr).toBe(0);
	const exported = await order(writer, ["export", ORDER]);
	expect(exported.stdout).toContain(risk);
	expect(
		(await order(writer, ["export", ORDER, "--handoff", "--to-pr", "7"]))
			.exitCode,
	).toBe(0);
	expect(pullBody(writer)).toContain(risk);
});

test("export, close and post retries preserve the writer's declaration for the current head", async () => {
	const ws = makeGitHubWorkspace(seeds(), { labels: LABELS });
	const id = "SKALD-3";
	const head = "b".repeat(40);
	const old = `light @ ${"a".repeat(40)} | scope: one view | signals: one route`;
	const current = `heavy @ ${head} | scope: review widened to all writers | signals: migration`;
	const claim = await runCli(
		ws,
		"claim.ts",
		[id, "--order", "auto", "--project", "app"],
		COORD,
	);
	expect(claim.exitCode, claim.stderr).toBe(0);
	const args = [id, "--risk", old];
	const shown = await runCli(ws, "declare.ts", [
		...args,
		"--dry-run",
		"--toon",
	]);
	const { at, digest } = decode(shown.stdout) as { at: string; digest: string };
	const post = () =>
		runCli(ws, "declare.ts", [...args, "--at", at, "--digest", digest]);
	expect((await post()).exitCode).toBe(0);
	const set = await order(ws, [
		"set",
		ORDER,
		id,
		"--head",
		head,
		"--risk",
		current,
		"--review",
		"P0/P1=0",
	]);
	expect(set.exitCode, set.stderr).toBe(0);
	const exported = await order(ws, ["export", ORDER]);
	expect(exported.exitCode, exported.stderr).toBe(0);
	expect(exported.stdout).toContain(current);
	expect(readOrder(ws).tickets[0].risk).toBe(current);
	expect((await post()).exitCode).toBe(0);
	expect(readOrder(ws).tickets[0].risk).toBe(current);
	for (const argv of [
		["review", ORDER, id],
		["seal", ORDER, "--gated-head", head],
		["close", ORDER, "--merged", head],
	]) {
		const result = await order(ws, argv);
		expect(result.exitCode, result.stderr).toBe(0);
	}
	expect(readOrder(ws).tickets[0].risk).toBe(current);
	const comments = readForge(ws).issues["3"].comments;
	expect(Array.isArray(comments) && comments.at(-1)).toContain(
		`risk: ${current}`,
	);
});

test("a train rides a PR description from claim on one machine to close on another", async () => {
	const make = () => makeGitHubWorkspace(seeds(), { labels: LABELS });
	const a = make();
	const b = secondMachine(a, make);
	await claimed(a);

	const exported = await order(a, [
		"export",
		ORDER,
		"--handoff",
		"--to-pr",
		"7",
	]);
	expect(exported.exitCode, exported.stderr).toBe(0);
	expect(exported.stderr).toContain("import --from-pr 7");
	const body = pullBody(a);
	expect(body.startsWith(`${DESCRIPTION}\n${PR_START}\n`)).toBe(true);
	expect(body.trimEnd().endsWith(PR_END)).toBe(true);
	expect(readOrder(a).handed_off).toBeDefined();

	// The handed-off copy can no longer replace the PR's block (P1)
	const stale = await order(a, ["export", ORDER, "--to-pr", "7"]);
	expect(stale.exitCode).toBe(EXIT_CODES.refused);
	expect(stale.stderr).toContain("handed off");
	expect(pullBody(a)).toBe(body);

	const imported = await order(b, ["import", "--from-pr", "#7"], INTEG);
	expect(imported.exitCode, imported.stderr).toBe(0);
	expect(imported.stdout).toContain("You (integ@mac) are now its writer");

	const reviewed = await order(
		b,
		["review", ORDER, "SKALD-3", "SKALD-4"],
		INTEG,
	);
	expect(reviewed.exitCode, reviewed.stderr).toBe(0);
	for (const id of ["SKALD-3", "SKALD-4"]) {
		const set = await order(
			b,
			["set", ORDER, id, "--head", "1a2b3c4", "--review", "P0/P1=0"],
			INTEG,
		);
		expect(set.exitCode, set.stderr).toBe(0);
	}
	const sealed = await order(
		b,
		["seal", ORDER, "--gated-head", "5d6e7f8"],
		INTEG,
	);
	expect(sealed.exitCode, sealed.stderr).toBe(0);
	// The writer keeps the PR's block current
	const sync = await order(b, ["export", ORDER, "--to-pr", "7"], INTEG);
	expect(sync.exitCode, sync.stderr).toBe(0);
	expect(pullBody(a).startsWith(`${DESCRIPTION}\n${PR_START}\n`)).toBe(true);
	expect(pullBody(a)).toContain("stage: sealed");

	const closed = await order(b, ["close", ORDER, "--merged", "9a8b7c6"], INTEG);
	expect(closed.exitCode, closed.stderr).toBe(0);
	const forge = readForge(a);
	for (const n of ["3", "4"]) {
		expect(forge.issues[n].state).toBe("closed");
		const comments = forge.issues[n].comments;
		expect(Array.isArray(comments) ? comments.length : 0).toBe(1);
	}
	expect(readOrder(b).stage).toBe("closed");

	// The coordinator's copy still holds the tickets; ttt done leaves them to the writer
	const done = await runCli(a, "done-job.ts", ["SKALD-3", "-m", "x"], COORD);
	expect(done.exitCode).toBe(EXIT_CODES.refused);
	expect(done.stderr).toContain(`work order ${ORDER} holds SKALD-3`);
});

test("export --to-pr refuses a newer block of the order, another order's block, and a PR elsewhere", async () => {
	const a = makeGitHubWorkspace(seeds(), { labels: LABELS });
	await claimed(a);
	const local = readOrder(a);

	editForge(a, (state) => {
		state.issues["7"].body =
			`${PR_START}\n${renderOrderBlock({ ...local, rev: local.rev + 5 })}\n${PR_END}\n`;
	});
	const newer = await order(a, ["export", ORDER, "--to-pr", "7"]);
	expect(newer.exitCode).toBe(EXIT_CODES.conflict);
	expect(newer.stderr).toContain(`newer copy of ${ORDER}`);

	editForge(a, (state) => {
		state.issues["7"].body =
			`${PR_START}\n${renderOrderBlock({ ...local, id: "app/2026-01-01-a" })}\n${PR_END}\n`;
	});
	const other = await order(a, ["export", ORDER, "--to-pr", "7"]);
	expect(other.exitCode).toBe(EXIT_CODES.refused);
	expect(other.stderr).toContain("holds work order app/2026-01-01-a");

	const elsewhere = await order(a, [
		"export",
		ORDER,
		"--to-pr",
		"someone/fork#7",
	]);
	expect(elsewhere.exitCode).toBe(EXIT_CODES.usage);
	expect(elsewhere.stderr).toContain("is in another repo");

	const issue = await order(a, ["export", ORDER, "--to-pr", "3"]);
	expect(issue.exitCode).toBe(EXIT_CODES.not_found);
	expect(issue.stderr).toContain("no pull request #3");
	// Nothing above handed the copy off
	expect(readOrder(a).handed_off).toBeUndefined();
});

test("import --from-pr refuses a description without the block, and a plain export", async () => {
	const make = () => makeGitHubWorkspace(seeds(), { labels: LABELS });
	const a = make();
	const b = secondMachine(a, make);
	await claimed(a);
	const none = await order(b, ["import", "--from-pr", "7"], INTEG);
	expect(none.exitCode).toBe(EXIT_CODES.not_found);
	expect(none.stderr).toContain("holds no work order");

	const plain = await order(a, ["export", ORDER, "--to-pr", "7"]);
	expect(plain.exitCode, plain.stderr).toBe(0);
	const refused = await order(b, ["import", "--from-pr", "7"], INTEG);
	expect(refused.exitCode).toBe(EXIT_CODES.refused);
	expect(refused.stderr).toContain("was not handed off");
});

test("on GitLab the order rides a merge request description", async () => {
	const make = () => makeGitLabWorkspace(seeds(), { labels: LABELS });
	const a = make();
	const b = secondMachine(a, make);
	await claimed(a);
	const exported = await order(a, [
		"export",
		ORDER,
		"--handoff",
		"--to-pr",
		"!7",
	]);
	expect(exported.exitCode, exported.stderr).toBe(0);
	expect(pullBody(a).startsWith(`${DESCRIPTION}\n${PR_START}\n`)).toBe(true);
	const imported = await order(b, ["import", "--from-pr", "!7"], INTEG);
	expect(imported.exitCode, imported.stderr).toBe(0);
	expect(readOrder(b).owner).toBe("integ@mac");
});

test("a source without pull requests refuses --to-pr and --from-pr", async () => {
	const ws = await makeLocalWorkspace();
	const opened = await runLocal(ws, "order.ts", ["open", ORDER]);
	expect(opened.exitCode, opened.stderr).toBe(0);
	const out = await runLocal(ws, "order.ts", ["export", ORDER, "--to-pr", "7"]);
	expect(out.exitCode).toBe(EXIT_CODES.refused);
	expect(out.stderr).toContain("GitHub and GitLab only");
	const into = await runLocal(ws, "order.ts", ["import", "--from-pr", "7"]);
	expect(into.exitCode).toBe(EXIT_CODES.refused);
	expect(into.stderr).toContain("GitHub and GitLab only");
});
