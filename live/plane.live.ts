/**
 * Plane Cloud live checks. Run `bun live/plane.live.ts --slice <1–10>` or
 * omit --slice to run all ten. Every run uses ttt-live-sandbox only; each
 * slice deletes its fresh projects even when a check fails.
 */
import { deepStrictEqual } from "node:assert";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decode } from "@toon-format/toon";
import { decodedHtml } from "../scripts/lib/adapters/plane/html.js";
import { mapComment } from "../scripts/lib/adapters/plane/map.js";
import type {
	PlaneMember,
	PlaneUser,
} from "../scripts/lib/adapters/plane/types.js";
import { EMPTY_URL_POLICY } from "../scripts/lib/adapters/plane/urls.js";
import {
	type Handoff,
	parseHandoffs,
	readsBack,
} from "../scripts/lib/handoff/block.js";
import {
	latestRisk,
	parseDeclaration,
} from "../scripts/lib/handoff/declaration.js";
import { check, fail } from "./harness.js";
import { completion, files, testing } from "./plane-live-slices-8-9.js";
import {
	addToCycle,
	comments,
	credentials,
	cycle,
	cycles,
	data,
	type Item,
	item,
	itemPath,
	items,
	localWorkspace,
	OWNER_EMAIL,
	ok,
	PERSON,
	pickState,
	projectPath,
	ROOT,
	readItem,
	Sandbox,
	SECOND_EMAIL,
	states,
	ticketId,
	type Workspace,
} from "./plane-live-support.js";
import { SANDBOX } from "./plane-live-trace.js";

async function auth(s: Sandbox) {
	const p = await s.project();
	const ws = s.workspace();
	const doc = ws.ready(p);
	check(
		doc.source === "plane" &&
			doc.workspace === SANDBOX &&
			doc.project.id === p.id &&
			doc.project.identifier === p.identifier &&
			doc.signer === OWNER_EMAIL &&
			doc.user === OWNER_EMAIL,
		"init JSON identifies the sandbox, project, and signer",
	);
	const [config, local] = [ws.config(), ws.local()];
	const key = p.identifier.toLowerCase();
	check(
		config.source?.type === "plane" &&
			config.source.plane?.workspace === SANDBOX &&
			config.teams[key]?.id === p.id &&
			local.team === key &&
			config.users[local.current_user[0]]?.email === doc.signer,
		"personal config pins the project and signer",
	);
	const badKey = `ttt-live-invalid-${randomUUID()}`;
	const denied = localWorkspace(s.scratch, badKey);
	const run = denied.init(p);
	check(
		run.status === 5 && !(run.stdout + run.stderr).includes(badKey),
		`bad key is hidden (exit ${run.status}, expected 5)`,
	);
	check(
		readdirSync(denied.dir).length === 0 &&
			readdirSync(denied.home).length === 0,
		"bad key wrote nothing locally",
	);
}

async function syncCycles(s: Sandbox) {
	const p = await s.project();
	const api = s.owner;
	const me = await api.json<PlaneUser>("GET", PERSON);
	const eligible = {
		state_id: pickState(await states(api, p), "unstarted").id,
	};
	const now = Date.now();
	const at = (minutes: number) =>
		new Date(now + minutes * 60_000).toISOString();
	const first = await cycle(api, p, "Live current", at(-60), at(30));
	const next = await cycle(api, p, "Live next", at(60), at(120));
	const mine = { ...eligible, assignee_ids: [me.id] };
	const inside = await item(api, p, "Assigned in cycle", mine);
	const unassigned = await item(api, p, "Unassigned in cycle", eligible);
	await item(api, p, "Assigned outside cycle", mine);
	const future = await item(api, p, "Assigned in next cycle", mine);
	await addToCycle(api, p, first, [inside, unassigned]);
	await addToCycle(api, p, next, [future]);
	const ws = s.workspace();
	ws.ready(p);
	const compare = async () => {
		const response = await api.request(
			"GET",
			cycles(p).replace("/v2/", "/v1/"),
			{ cycle_view: "current" },
		);
		const body = (await response.json().catch(() => null)) as {
			results?: { id: string }[];
		} | null;
		const v1Rows = Array.isArray(body) ? body : body?.results;
		const names = [first, next]
			.filter(({ id }) => v1Rows?.some((row) => row.id === id))
			.map(({ name }) => name);
		console.log(
			`v1 cycle_view=current (comparison): HTTP ${response.status}; ${names.join(", ") || "no fixture cycle reported"}`,
		);
	};
	await compare();
	const initial = ws.ttt("sync");
	ok(initial, "sync with the first active cycle");
	const actual = ws.cache().tasks.map(({ id }) => id);
	check(
		ws.config().current_cycle?.id === first.id,
		"the seeded first cycle is active",
		initial,
	);
	check(
		actual.join() === ticketId(p, inside),
		`first sync contains exactly ${ticketId(p, inside)} (actual: ${actual.join(", ") || "none"})`,
		initial,
	);
	await api.json("PATCH", `${cycles(p)}${first.id}/`, { end_date: at(-20) });
	await compare();
	ok(ws.ttt("sync"), "sync between cycles");
	check(
		!ws.config().current_cycle &&
			ws.config().cycle_history?.some(({ id }) => id === first.id) === true,
		"current_cycle cleared into history",
	);
	await api.json("PATCH", `${cycles(p)}${next.id}/`, { start_date: at(-10) });
	await compare();
	ok(ws.ttt("sync"), "sync with the second cycle active");
	check(
		ws.config().current_cycle?.id === next.id,
		"the second cycle became current",
	);
}

async function claim(s: Sandbox) {
	const p = await s.project();
	const api = s.owner;
	const me = await api.json<PlaneUser>("GET", PERSON);
	const rows = await states(api, p);
	const open = pickState(rows, "unstarted");
	const started = pickState(rows, "started");
	const review = await testing(api, p);
	const a = await item(api, p, "Unassigned", { state_id: open.id });
	const ws = s.workspace();
	const other = s.workspace();
	ws.ready(p);
	other.ready(p);
	const idA = ticketId(p, a);
	ok(ws.ttt("sync", idA), "seed A in the first cache");
	ok(other.ttt("sync"), "initialize the second cache without A");
	ok(ws.ttt("claim", idA), "claim unassigned item");
	const gotA = await readItem(api, p, a);
	check(
		gotA.state?.group === "started" && gotA.assignee_ids?.length === 0,
		"Plane shows A started and still unassigned",
	);
	const refused = other.ttt("claim", idA);
	ok(
		refused,
		"same identity from a cold directory cannot reclaim unassigned A",
		8,
	);
	check(
		/not assigned|assign.*another|unassigned/i.test(
			refused.stdout + refused.stderr,
		) && other.attempts().every(({ method }) => method !== "PATCH"),
		"refusal explains ownership and made no PATCH",
	);
	const b = await item(api, p, "Already assigned and started", {
		state_id: started.id,
		assignee_ids: [me.id],
	});
	const idB = ticketId(p, b);
	ok(ws.ttt("claim", idB), "reclaim your own started item");
	check(
		ws.attempts().every(({ method }) => method !== "PATCH") &&
			(await readItem(api, p, b)).state_id === started.id,
		"B reclaim made no PATCH and kept its Plane state",
	);
	ws.configure({ status_source: "remote", dev_testing_status: review.name });
	ok(ws.ttt("status", idB, "--set", "in-review"), "set B in review");
	check(
		(await readItem(api, p, b)).state_id === review.id,
		"Plane shows B in the configured review state",
	);
}

function localHead(
	ws: Workspace,
	scratch: string,
): { branch: string; head: string } {
	const git = (cwd: string, ...args: string[]) =>
		execFileSync("git", args, {
			cwd,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
			env: {
				PATH: process.env.PATH,
				GIT_CONFIG_NOSYSTEM: "1",
				GIT_CONFIG_GLOBAL: "/dev/null",
			},
		}).trim();
	const origin = path.join(scratch, "origin.git");
	const branch = "feat/plane-live";
	git(scratch, "init", "--quiet", "--bare", origin);
	git(ws.dir, "init", "--quiet", "-b", branch);
	git(
		ws.dir,
		"-c",
		"user.name=ttt live",
		"-c",
		"user.email=ttt-live@example.test",
		"commit",
		"--quiet",
		"--no-gpg-sign",
		"--allow-empty",
		"-m",
		"Plane live evidence",
	);
	git(ws.dir, "remote", "add", "origin", origin);
	git(ws.dir, "push", "--quiet", "origin", branch);
	return { branch, head: git(ws.dir, "rev-parse", "HEAD") };
}

interface Preview {
	at: string;
	digest: string;
	body?: string;
	comment?: { body: string }[];
}
function prepare(ws: Workspace, args: string[]) {
	const run = ws.ttt(...args, "--dry-run", "--json");
	ok(run, `${args[0]} preview`);
	const doc = data<Preview>(run);
	return {
		body: doc.body ?? doc.comment?.[0]?.body,
		submit: [...args, "--digest", doc.digest, "--at", doc.at],
	};
}
const fence = (body: string) =>
	body.match(/^```toon ttt-handoff\n[\s\S]*?^```$/m)?.[0];

async function handoff(s: Sandbox) {
	const p = await s.project();
	const row = await item(s.owner, p, "Handoff round-trip");
	const ws = s.workspace();
	const { head, branch } = localHead(ws, s.scratch);
	ws.ready(p);
	const id = ticketId(p, row);
	const base = ["handoff", id, "--branch", branch, "--head", head, "--next"];
	ok(
		ws.ttt(...base, "https://example.test/inadmissible?live=yes", "--dry-run"),
		"inadmissible next URL is refused",
		3,
	);
	check(
		(await comments(s.owner, p, row)).length === 0,
		"inadmissible URL posted nothing",
	);
	const good = prepare(ws, [
		...base,
		`Review < & " ' : 字 https://github.com/wayne930242/team-toon-tack`,
		"--blocker",
		"First: 檢查",
		"--blocker",
		"Second: compare & confirm",
	]);
	const written = good.body ?? fail("handoff preview did not provide its body");
	const expected = parseHandoffs(written);
	check(
		expected.length === 1 && readsBack(expected[0]),
		"handoff candidate passes readsBack",
	);
	ok(ws.ttt(...good.submit), "post handoff");
	const raw = await comments(s.owner, p, row);
	check(raw.length === 1, "one handoff is present on Plane");
	const decoded = decodedHtml(
		raw[0].comment_html ?? "",
		SANDBOX,
		EMPTY_URL_POLICY,
	);
	check(
		!!fence(written) && fence(written) === fence(decoded),
		"Plane HTML preserves the exact decoded fence bytes",
	);
	deepStrictEqual(parseHandoffs(decoded), expected);
	check(true, "parsed Plane handoff deep-equals the preview block");
	const pickup = ws.ttt("pickup", id, "--toon");
	ok(pickup, "pickup reads the handoff");
	check(
		(decode(pickup.stdout) as unknown as { handoffs: Handoff[] }).handoffs.some(
			(entry) => entry.head === head && entry.by === OWNER_EMAIL,
		),
		"pickup lists the handoff signed by the owner",
	);
	ok(ws.ttt(...good.submit), "handoff rerun");
	check(
		(await comments(s.owner, p, row)).length === 1,
		"handoff rerun posted nothing",
	);
	const risk = `light @ ${head} | scope: Plane Cloud live sandbox | signals: round-trip`;
	const declaration = prepare(ws, ["declare", id, "--risk", risk]);
	ok(ws.ttt(...declaration.submit), "post declaration");
	ok(ws.ttt(...declaration.submit), "declaration rerun");
	const final = await comments(s.owner, p, row);
	check(final.length === 2, "declaration rerun posted nothing");
	const me = await s.owner.json<PlaneUser>("GET", PERSON);
	check(
		latestRisk(
			id,
			final.map((c) => mapComment(c, SANDBOX, EMPTY_URL_POLICY)),
			(c) => (c.authorId === me.id ? OWNER_EMAIL : undefined),
		) === risk,
		"latestRisk reads the Plane declaration",
	);
}

async function createEdit(s: Sandbox) {
	const p = await s.project();
	const foreign = await s.project();
	const api = s.owner;
	const me = await api.json<PlaneUser>("GET", PERSON);
	const proj = projectPath(p);
	const label = await api.json<{ id: string; name: string }>(
		"POST",
		`${proj}labels/`,
		{ name: "Live Label", color: "#ff0000" },
	);
	const estimate = await api.json<{ id: string }>("POST", `${proj}estimates/`, {
		name: "Live numeric",
		type: "points",
	});
	const point = await api.json<{ id: string }>(
		"POST",
		`${proj}estimates/${estimate.id}/points/`,
		{ value: "2" },
	);
	await api.json("PATCH", proj, { estimate_id: estimate.id });
	const [selected, points] = await Promise.all([
		api.json<{ estimate_id?: string }>("GET", proj, undefined, {
			fields: "estimate_id",
		}),
		api.list<{ value: string }>(`${proj}estimates/${estimate.id}/points/`),
	]);
	check(
		selected.estimate_id === estimate.id,
		"active estimate scale reads back from Plane",
	);
	check(
		points.filter(({ value }) => value === "2").length === 1,
		`active estimate scale has one value 2 (actual: ${points.filter(({ value }) => value === "2").length})`,
	);
	const sprint = await cycle(
		api,
		p,
		"Live cycle",
		new Date(Date.now() - 3_600_000).toISOString(),
		new Date(Date.now() + 3_600_000).toISOString(),
	);
	const [parent, blocking, related, cancel] = await Promise.all([
		item(api, p, "Parent"),
		item(api, p, "Blocked target"),
		item(api, p, "Related target"),
		item(api, foreign, "Cancel from cold cache"),
	]);
	const ws = s.workspace();
	ws.ready(p);
	const created = ws.ttt(
		"create",
		"-t",
		"Live created",
		"--parent",
		ticketId(p, parent),
		"-p",
		"2",
		"-l",
		label.name,
		"--estimate",
		"2",
		"--json",
	);
	const validation = ws
		.attempts()
		.flatMap(({ invalidFields }) => invalidFields ?? []);
	if (created.status !== 0 && validation.includes("estimate")) {
		for (const [field, value] of [
			["estimate", "2"],
			["estimate_point_id", point.id],
		] as const) {
			const probe = await api.request(
				"POST",
				items(p),
				{},
				{ name: `Live probe ${field}`, [field]: value },
			);
			console.log(
				`Independent Plane create with ${field}: HTTP ${probe.status}`,
			);
			await probe.body?.cancel();
		}
	}
	ok(
		created,
		`create with parent, priority, label, and estimate (validation fields: ${validation.join(", ") || "none"})`,
	);
	const row =
		(await api.list<Item>(items(p))).find(
			({ name }) => name === "Live created",
		) ?? fail("Created item not found in Plane");
	const live = await readItem(api, p, row);
	check(
		live.parent_id === parent.id &&
			live.priority === "high" &&
			live.label_ids?.includes(label.id) === true &&
			live.estimate_point?.value === "2" &&
			live.cycle_id === sprint.id,
		"Plane persisted parent, priority, label, estimate, and cycle",
	);
	const id = ticketId(p, row);
	ok(
		ws.ttt(
			"edit",
			id,
			"--title",
			"Live edited",
			"--blocks",
			ticketId(p, blocking),
			"--related",
			ticketId(p, related),
		),
		"edit title, blocks, and related",
	);
	const base = itemPath(p, row);
	const relations = await api.json<Record<string, string[]>>(
		"GET",
		`${base}relations/`,
	);
	const dependencies = await api.json<unknown>("GET", `${base}dependencies/`);
	check(
		Object.entries(relations).some(
			([label, ids]) => /^relates to$/i.test(label) && ids.includes(related.id),
		) && JSON.stringify(dependencies).includes(blocking.id),
		"Plane stores both changed relationships",
	);
	const owner =
		Object.entries(ws.config().users).find(([, { id }]) => id === me.id)?.[0] ??
		fail("Owner not in config");
	ok(ws.ttt("assign", id, "-a", owner), "assign to the signed-in user");
	const assigned = await readItem(api, p, row);
	check(
		assigned.name === "Live edited" && assigned.assignee_ids?.join() === me.id,
		"edit and assignee read back from Plane",
	);
	const cold = s.workspace();
	cold.ready(p);
	ok(
		cold.ttt("sync"),
		"initialize a cache containing no second-project ticket",
	);
	ok(
		cold.ttt("cancel", ticketId(foreign, cancel), "--yes"),
		"cancel the second-project ticket from a cold cache",
	);
	check(
		(await readItem(api, foreign, cancel)).state?.group === "cancelled",
		"the second project’s cancelled-group state was used",
	);
}

async function rate(s: Sandbox) {
	const count = 70;
	const p = await s.project();
	const me = await s.owner.json<PlaneUser>("GET", PERSON);
	const eligible = pickState(await states(s.owner, p), "unstarted");
	const ids: string[] = [];
	for (const size of [50, count - 50]) {
		const bulk = await s.owner.json<{
			failed: number;
			succeeded: number;
			results: { id: string }[];
		}>("POST", `${items(p)}bulk-create/`, {
			all_or_none: true,
			items: Array.from({ length: size }, (_, i) => ({
				name: `Live rate ${ids.length + i + 1}`,
				state_id: eligible.id,
				assignee_ids: [me.id],
			})),
		});
		check(
			bulk.failed === 0 && bulk.succeeded === size,
			`seeded ${size} assigned commentless work items`,
		);
		ids.push(...bulk.results.map(({ id }) => id));
	}
	const ws = s.workspace();
	ws.ready(p);
	const run = ws.ttt("sync");
	const trace = ws.attempts();
	const first = trace.filter((row, i) => {
		const previous = trace[i - 1];
		return (
			row.request &&
			!(
				previous?.request === row.request &&
				(previous.status === 0 ||
					previous.status === 429 ||
					previous.status >= 500)
			)
		);
	});
	const endpoints = new Map<string, number>();
	for (const entry of first) {
		const endpoint = entry.path?.split("/").filter(Boolean).at(-1) ?? "?";
		endpoints.set(endpoint, (endpoints.get(endpoint) ?? 0) + 1);
	}
	console.log(
		`Sync first attempts by endpoint: ${Array.from(endpoints, ([endpoint, n]) => `${endpoint}=${n}`).join(", ")}`,
	);
	const waits = trace.flatMap((row, i) => {
		if (row.status !== 429) return [];
		const retry = trace
			.slice(i + 1)
			.find((next) => next.request === row.request);
		return [
			`${row.retryAfter ?? "default"} (${retry ? `${retry.at - row.at} ms between starts` : "no retry"})`,
		];
	});
	console.log(
		`Sync API: ${first.length} first attempts; ${trace.length - first.length} retries; 429 Retry-After: ${waits.join(", ") || "none"}`,
	);
	ok(run, "70-ticket sync exits 0");
	check(
		first.length === 5 + 2 * count,
		"145 first-attempt requests: 5 base, 70 comment pages, 70 attachment pages",
	);
	const actual = ws
		.cache()
		.tasks.map(({ sourceId }) => sourceId)
		.sort();
	check(
		actual.length === count &&
			new Set(actual).size === count &&
			actual.join() ===
				ids
					.map((id) => `${p.id}:${id}`)
					.sort()
					.join(),
		"cache contains all 70 seeded tickets with no duplicates",
	);
}

async function identity(s: Sandbox) {
	const p = await s.project();
	const row = await item(s.owner, p, "Comment identity");
	const id = ticketId(p, row);
	const ws = s.workspace();
	ws.ready(p);
	const risk = `light @ ${"a".repeat(40)} | scope: Plane live identity | signals: owner evidence`;
	const posted = prepare(ws, ["declare", id, "--risk", risk]);
	ok(ws.ttt(...posted.submit), "owner posts an evidence block");
	const [me, members, rows] = await Promise.all([
		s.owner.json<PlaneUser>("GET", PERSON),
		s.owner.list<PlaneMember>(`${ROOT}members/`, { expand: "member" }),
		comments(s.owner, p, row),
	]);
	check(rows.length === 1, "one evidence comment exists on Plane");
	const [c] = rows;
	const roster = members.find(({ member_id }) => member_id === me.id);
	const owner = Object.values(ws.config().users).find(({ id }) => id === me.id);
	check(c.actor_id === me.id, "comment actor_id matches /users/me");
	check(
		roster?.member_id === me.id &&
			(roster.member?.email ?? roster.email) === OWNER_EMAIL &&
			owner?.email === OWNER_EMAIL,
		"roster member_id maps to the configured owner email",
	);
	const block = parseDeclaration(decodedHtml(c.comment_html ?? "", SANDBOX));
	check(
		block?.by === OWNER_EMAIL,
		"stored evidence block by matches the configured owner email",
	);
	const latest = (row: typeof c) =>
		latestRisk(id, [mapComment(row, SANDBOX, EMPTY_URL_POLICY)], (c) =>
			c.authorId === me.id ? owner?.email : undefined,
		);
	check(latest(c) === risk, "unmodified marker is trusted");
	const second =
		s.second ??
		fail("PLANE_LIVE_SECOND_KEY is required to edit another member’s comment");
	const peer = await second.json<PlaneUser>("GET", PERSON);
	check(
		peer.email === SECOND_EMAIL && peer.id !== me.id,
		"editor is the independent second member",
	);
	await second.json("PATCH", `${itemPath(p, row)}comments/${c.id}/`, {
		comment_html: `${c.comment_html}<p>Second member edited this.</p>`,
	});
	const [edited] = await comments(s.owner, p, row);
	check(
		!!edited.edited_at && edited.actor_id === me.id && !latest(edited),
		"edited_at is present and the block is no longer trusted",
	);
}

async function search(s: Sandbox) {
	const p = await s.project();
	const term = `needle${randomUUID().replaceAll("-", "").slice(0, 10)}`;
	const title = await item(s.owner, p, `Term in title ${term}`);
	const description = await item(s.owner, p, "Term in body", {
		description_html: `<p>Look for ${term}</p>`,
	});
	await item(s.owner, p, "No matching term");
	const ws = s.workspace();
	ws.ready(p);
	const run = ws.ttt("show", "--query", term, "--json");
	ok(run, "search by title and decoded description");
	const found = data<{ tickets: { id: string }[] }>(run)
		.tickets.map(({ id }) => id)
		.sort();
	check(
		found.join() ===
			[ticketId(p, title), ticketId(p, description)].sort().join(),
		"exactly the title match and description-only match were returned",
	);
}

const slices = [
	auth,
	syncCycles,
	claim,
	handoff,
	createEdit,
	rate,
	identity,
	completion,
	files,
	search,
];

async function main() {
	const args = process.argv.slice(2);
	if (
		args.length > 0 &&
		(args.length !== 2 ||
			args[0] !== "--slice" ||
			!/^(?:[1-9]|10)$/.test(args[1]))
	)
		fail("Usage: bun live/plane.live.ts [--slice <1–10>]");
	const keys = await credentials();
	const selected = args.length
		? [Number(args[1])]
		: slices.map((_, i) => i + 1);
	for (const n of selected) {
		console.log(`\nPlane live slice ${n}`);
		const scratch = mkdtempSync(path.join(tmpdir(), "ttt-live-plane-"));
		const sandbox = new Sandbox(n, scratch, keys);
		let passed = true;
		const report = (error: unknown) => {
			passed = false;
			let msg = error instanceof Error ? error.message : String(error);
			for (const key of [keys.owner, keys.second])
				if (key) msg = msg.replaceAll(key, "[key hidden]");
			console.error(msg);
		};
		try {
			await slices[n - 1](sandbox);
		} catch (error) {
			report(error);
		} finally {
			try {
				await sandbox.cleanup();
			} catch (error) {
				report(error);
			}
			rmSync(scratch, { recursive: true, force: true });
		}
		try {
			await sandbox.checkLeftovers();
		} catch (error) {
			report(error);
		}
		console.log(`Plane live slice ${n}: ${passed ? "PASS" : "FAIL"}`);
		if (!passed) process.exitCode = 1;
	}
}

// Do not emit stack traces or raw HTTP responses (they can include credentials).
try {
	await main();
} catch (error) {
	console.error(error instanceof Error ? error.message : String(error));
	process.exitCode = 1;
}
