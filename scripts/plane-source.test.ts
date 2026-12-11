import { expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import path from "node:path";
import { decode } from "@toon-format/toon";
import { textToHtml } from "./lib/adapters/plane/html.js";
import { buildCompletionComment } from "./lib/git.js";
import { declarationBody } from "./lib/handoff/declaration.js";
import { type ProjectSettings, targetPin } from "./lib/project-settings.js";
import { makeGitRemote } from "./test-support/git-remote.js";
import {
	ARCHIVED,
	active,
	asset,
	attachment,
	CYCLE,
	ENG,
	ENG_ESTIMATE,
	ENG_TWO,
	editState,
	eng,
	item,
	ME,
	makePlaneWorkspace,
	PEER,
	type PlaneRequest,
	planeComment,
	planeItem,
	planeTask,
	QA,
	QA_ESTIMATE,
	QA_TWO,
	qa,
	readToon,
	runPlane,
	uuid,
	writeToon,
} from "./test-support/plane-workspace.js";
import type { Config } from "./utils.js";

const patches = (entries: PlaneRequest[]) =>
	entries.filter(({ method }) => method === "PATCH");
const posts = (entries: PlaneRequest[]) =>
	entries.filter(({ method }) => method === "POST");
const api = (entries: PlaneRequest[]) =>
	entries.filter(({ origin }) => origin === "https://api.plane.so");
const yes = ["-y", "--source", "plane", "--workspace", "test"];
const result = (
	run: { stdout: string; stderr: string; exitCode: number | null },
	code = 0,
) => expect(run.exitCode, `${run.stderr}\n${run.stdout}`).toBe(code);
const rawCache = (ws: { dir: string }) =>
	readFileSync(path.join(ws.dir, "cycle.toon"), "utf8");
const noSentinel = (run: { stdout: string; stderr: string }) =>
	expect(run.stdout + run.stderr).not.toContain("SENTINEL");

test("Plane init pins stable projects and member ids; validation leaves files untouched", async () => {
	const ws = makePlaneWorkspace({ fresh: true });
	const initialized = await runPlane(ws, [
		"init",
		...yes,
		"--team",
		"QA",
		"--share-project",
		"--json",
	]);
	result(initialized);
	expect(JSON.parse(initialized.stdout)).toEqual({
		source: "plane",
		workspace: "test",
		project: { id: QA, identifier: "QA", name: "Quality" },
		user: "me@example.test",
		signer: "me@example.test",
		cycle: null,
	});
	expect(initialized.stderr).toContain("No email");
	expect(readToon<ProjectSettings>(ws, "project.toon")).toMatchObject({
		source: { type: "plane", plane: { workspace: "test" } },
		team: "qa",
	});
	const caps = await runPlane(ws, ["capabilities", "--toon"]);
	result(caps);
	expect(caps.requests).toEqual([]);
	expect(decode(caps.stdout)).toMatchObject({
		workspace: { source: "plane", name: "Plane", project: "QA", key: "QA" },
	});
	expect((await runPlane(ws, ["capabilities"])).stdout).toContain(
		"Source: Plane (QA)",
	);
	const other = makePlaneWorkspace({ fresh: true, sameRemoteAs: ws });
	mkdirSync(other.dir);
	const original = readToon<ProjectSettings>(ws, "project.toon");
	writeToon(other, "project.toon", original);
	const personal = await runPlane(other, ["init", "-y", "--json"]);
	result(personal);
	expect(JSON.parse(personal.stdout).project.identifier).toBe("QA");
	for (const extra of [
		["--workspace", "elsewhere"],
		["--team", "ENG"],
	]) {
		const refused = await runPlane(other, ["init", "-y", ...extra]);
		result(refused, 2);
		expect(refused.requests).toEqual([]);
	}
	writeToon(other, "project.toon", {
		...original,
		teams: { qa: { ...original.teams.qa, id: ENG } },
	});
	const changed = await runPlane(other, ["init", "-y"]);
	result(changed, 2);
	expect(changed.stderr).toContain("Project target changed");
	expect(changed.requests).toEqual([]);
	expect(targetPin(original)).not.toBe(
		targetPin({
			...original,
			source: { type: "plane", plane: { workspace: "elsewhere" } },
		}),
	);
	const empty = makePlaneWorkspace({ fresh: true });
	for (const [args, code, env] of [
		[["--team", "missing"], 7, {}],
		[["--user", "missing@example.test"], 7, {}],
		[["-k", "inert"], 2, {}],
		[["--trello-key=inert"], 2, {}],
		[[], 5, { PLANE_API_KEY: "bad-inert-key", MOCK_PLANE_ECHO_KEY: "true" }],
		[[], 5, { PLANE_API_KEY: "" }],
	] as [string[], number, Record<string, string>][]) {
		const refused = await runPlane(
			empty,
			["init", ...yes, ...args, "--json"],
			env,
		);
		result(refused, code);
		expect(refused.stdout + refused.stderr).not.toContain("bad-inert-key");
		expect(existsSync(empty.dir)).toBe(false);
		expect(readdirSync(empty.env.TTT_CONFIG_HOME)).toEqual([]);
	}
});

test("invalid Plane values are never printed in init, config show, or capabilities", async () => {
	const start = makePlaneWorkspace({
		fresh: true,
		configure(state) {
			state.states[ENG][3].name = "Review https://x.test/?q=SENTINEL-I7";
		},
	});
	const invalid = await runPlane(start, ["init", ...yes]);
	result(invalid, 3);
	noSentinel(invalid);
	expect(existsSync(start.dir)).toBe(false);
	const ws = makePlaneWorkspace({
		local: { dev_testing_status: "<unnamed: SENTINEL-PLACEHOLDER>" },
	});
	const badConfig = await runPlane(ws, ["config", "show", "--json"]);
	result(badConfig, 2);
	expect(badConfig.stdout).toContain("dev_testing_status");
	noSentinel(badConfig);
	for (const options of [[], ["--toon"]]) {
		const caps = await runPlane(ws, ["capabilities", ...options]);
		result(caps);
		expect(caps.stdout).toContain("invalid config: dev_testing_status");
		expect(caps.requests).toEqual([]);
		noSentinel(caps);
	}
});

test("Plane full sync records cycle transitions and exact empty-page budgets", async () => {
	const ws = makePlaneWorkspace({
		configure(state) {
			state.cycles = [active("Sprint https://storage.test/SENTINEL-C12")];
			state.cycleItems = [item(1)];
		},
	});
	const first = await runPlane(ws, ["sync"]);
	result(first);
	noSentinel(first);
	expect(
		api(first.requests).map(({ path }) =>
			path.split("/").filter(Boolean).at(-1),
		),
	).toEqual([
		"me",
		"cycles",
		"states",
		"members",
		"work-items",
		"comments",
		"attachments",
	]);
	const config = () => readToon<Config>(ws, "config.toon");
	expect(config().current_cycle?.name).toBe("Sprint https://storage.test/");
	editState(ws, (state) => {
		state.cycles = [];
	});
	const none = await runPlane(ws, ["sync"]);
	result(none);
	expect(config().current_cycle).toBeUndefined();
	expect(config().cycle_history?.map(({ id }) => id)).toEqual([CYCLE]);
	editState(ws, (state) => {
		state.cycles = [{ ...active("Next"), id: uuid(70) }];
	});
	result(await runPlane(ws, ["sync"]));
	expect(config().current_cycle?.name).toBe("Next");
});

test("Plane single sync reuses the post-write read and never merges a vanished or unauthorized read", async () => {
	for (const [env, exit] of [
		[{}, 0],
		[{ MOCK_PLANE_VANISH_AFTER_PATCH: "true" }, 7],
		[{ MOCK_PLANE_REREAD_401: "true" }, 5],
	] as [Record<string, string>, number][]) {
		const row = planeItem(1);
		const ws = makePlaneWorkspace({
			rows: [row],
			cache: [planeTask(row, { localStatus: "in-progress" })],
			local: { status_source: "local" },
		});
		const before = rawCache(ws);
		const synced = await runPlane(ws, ["sync", " eng-1 ", "--update"], env);
		result(synced, exit);
		expect(patches(synced.requests)).toHaveLength(1);
		const request = api(synced.requests);
		const patch = request.findIndex(({ method }) => method === "PATCH");
		expect(request[1].path).toEndWith("/ENG-1/");
		expect(request[patch + 1].path).toEndWith(`/${item(1)}/`);
		if (exit) expect(rawCache(ws)).toBe(before);
		else {
			expect(
				request.filter(({ path }) => path.endsWith("/comments/")),
			).toHaveLength(2);
			expect(readToon(ws).tasks[0].status).toBe("In Progress");
		}
	}
});

test("Plane warm and cold claims read twice before writing and once after, without touching assignees", async () => {
	for (const cold of [false, true]) {
		const ws = makePlaneWorkspace({ ...(cold ? { cache: [] } : {}) });
		const claimed = await runPlane(ws, ["claim", "ENG-1"]);
		result(claimed);
		const rows = api(claimed.requests);
		const at = rows.findIndex(({ method }) => method === "PATCH");
		expect(at).toBe(5);
		expect(
			rows
				.slice(at + 1)
				.map(({ path }) => path.split("/").filter(Boolean).at(-1)),
		).toEqual(["ENG-1", "comments"]);
		expect(rows[at].body).toEqual({ state_id: eng(2) });
		expect(readToon(ws).tasks[0].localStatus).toBe("in-progress");
	}
});

test("Plane's terminal groups resolve foreign states; cross-project writes refuse a wrong group", async () => {
	for (const [state, name, group] of [
		[qa(5), "In Progress", "cancelled"],
		[qa(5), "Won't fix", "cancelled"],
		[qa(1), "In Progress", "cancelled"],
	] as const) {
		const foreign = planeItem(7, {
			identifier: "QA-7",
			project_id: QA,
			state_id: state,
		});
		const ws = makePlaneWorkspace({
			rows: [foreign],
			configure(s) {
				s.states[QA][5].name = name;
				s.states[QA][5].group = group;
				if (name === "In Progress") s.states[QA][2].name = "Doing";
			},
		});
		const before = rawCache(ws);
		const refused = await runPlane(ws, ["claim", "QA-7"]);
		result(refused, 3);
		expect(patches(refused.requests)).toEqual([]);
		expect(rawCache(ws)).toBe(before);
	}
	const canceled = planeItem(1, { state_id: eng(5) });
	const ws = makePlaneWorkspace({
		rows: [canceled],
		cache: [
			planeTask(canceled, { status: "Todo", localStatus: "in-progress" }),
		],
		local: { status_source: "local" },
	});
	const sync = await runPlane(ws, ["sync", "--update"]);
	result(sync);
	expect(patches(sync.requests)).toEqual([]);
});

test("Plane order gates use foreign state types even when names collide", async () => {
	const foreign = planeItem(7, {
		identifier: "QA-7",
		project_id: QA,
		state_id: qa(1),
	});
	for (const mode of [
		"canceled-name",
		"canceled-unknown",
		"open-done",
		"shipped",
	] as const) {
		const ws = makePlaneWorkspace({
			rows: [foreign],
			configure(state) {
				if (mode === "shipped") {
					state.states[ENG][4].name = "Shipped";
					state.states[QA][4].name = "Shipped";
				}
			},
		});
		if (mode === "shipped") {
			const config = readToon<Config>(ws, "config.toon");
			writeToon(ws, "config.toon", {
				...config,
				status_transitions: { ...config.status_transitions, done: "Shipped" },
			});
		}
		result(
			await runPlane(ws, [
				"claim",
				"QA-7",
				"--order",
				"auto",
				"--project",
				"plane",
			]),
		);
		const orders = path.join(ws.dir, "orders", "plane");
		const order = `plane/${readdirSync(orders)
			.find((name) => name.endsWith(".toon"))
			?.slice(0, -5)}`;
		result(await runPlane(ws, ["order", "review", order, "QA-7"]));
		result(
			await runPlane(ws, [
				"order",
				"set",
				order,
				"QA-7",
				"--head",
				"1a2b3c4",
				"--review",
				"P0/P1=0",
			]),
		);
		result(
			await runPlane(ws, ["order", "seal", order, "--gated-head", "5d6e7f8"]),
		);
		editState(ws, (state) => {
			if (mode === "open-done") {
				state.states[QA][4].name = "Finished";
				state.states[QA][3].name = "Done";
			} else if (mode !== "shipped") {
				state.rows[0].state_id = qa(5);
				if (mode === "canceled-name") state.states[QA][2].name = "Doing";
				state.states[QA][5].name =
					mode === "canceled-name" ? "In Progress" : "Won't fix";
			}
		});
		const orderFile = path.join(ws.dir, "orders", `${order}.toon`);
		const before = decode(readFileSync(orderFile, "utf8")) as {
			tickets: unknown[];
		};
		const closed = await runPlane(ws, [
			"order",
			"close",
			order,
			"--merged",
			"9a8b7c6",
		]);
		result(closed, mode === "shipped" ? 0 : 3);
		if (mode === "shipped") {
			expect(patches(closed.requests)[0]?.body).toEqual({ state_id: qa(4) });
		} else {
			expect(patches(closed.requests)).toEqual([]);
			expect(posts(closed.requests)).toEqual([]);
			// Existing close records the merge before checking any ticket. A
			// refusal leaves the tickets as-is and never closes the order.
			expect(decode(readFileSync(orderFile, "utf8"))).toMatchObject({
				stage: "merged",
				tickets: before.tickets,
			});
		}
	}
});

test("Plane status names are omitted after an unsafe rename and writes do not read back", async () => {
	const ws = makePlaneWorkspace();
	const status = await runPlane(ws, ["status", "ENG-1", "--set", "in-review"]);
	result(status);
	expect(patches(status.requests)).toHaveLength(1);
	expect(api(status.requests).at(-1)?.method).toBe("PATCH");
	editState(ws, (state) => {
		state.states[ENG][3].name = "In Review https://x.test/?q=SENTINEL-N14";
		state.labels[0].name = "New https://x.test/?q=SENTINEL-L15";
	});
	const refused = await runPlane(ws, ["status", "ENG-1", "--set", "in-review"]);
	result(refused, 7);
	expect(patches(refused.requests)).toEqual([]);
	noSentinel(refused);
	result(await runPlane(ws, ["sync", "ENG-1"]));
	expect(readToon(ws).tasks[0].labels).toEqual([]);
	expect(readToon(ws).tasks[0].status).toBe(`<unnamed: ${eng(3)}>`);
});

test("Plane files use guarded storage hops and sanitize every source field", async () => {
	const row = planeItem(1, {
		description_html:
			'<p>https://files.example.test/f?temp_url_sig=SENTINEL-SW1&amp;temp_url_expires=1 https://uploads.plane.so/ws/SENTINEL-P4.png</p><img src="https://docs.example.test/x.png?a=kept"><img src="https://uploads.plane.test/x.png?X-Amz-Signature=SENTINEL-V14">',
	});
	const ws = makePlaneWorkspace({
		rows: [row],
		local: { plane_trusted_hosts: ["docs.example.test", "uploads.plane.so"] },
		configure(state) {
			state.comments[row.id] = [
				planeComment(
					1,
					`<image-component src="${asset}"/><p>https://example.test/p?q=SENTINEL-Q2#SENTINEL-F3</p>`,
				),
				planeComment(
					2,
					'<img src="https://img.example.test/x.png?SENTINEL"/>',
					{ hidden_at: "2026-12-11" },
				),
			];
			state.attachments[row.id] = [
				{
					id: attachment,
					attributes: { name: "https://img.example.test/a.png?k=SENTINEL-T5" },
				},
			];
		},
	});
	for (const [target, accepted, failReason] of [
		["hop-in", true, ""],
		["hop-out", false, "not a known Plane Cloud host"],
		["hop-private", false, "public addresses"],
		["big", false, "25 MiB"],
	] as const) {
		const synced = await runPlane(ws, ["sync", "ENG-1"], {
			MOCK_PLANE_STORAGE_TARGET: `https://uploads.plane.so/${target}`,
		});
		result(synced);
		noSentinel(synced);
		expect(rawCache(ws)).not.toContain("SENTINEL");
		const files = readToon(ws).tasks[0].attachments ?? [];
		const direct = files.find(({ id }) => id === attachment);
		expect(!!direct?.localPath).toBe(accepted);
		if (!accepted) expect(synced.stderr).toContain(failReason);
		expect(
			files.find(({ url }) => url === `plane-asset:${asset}`)?.localPath,
		).toBeDefined();
		expect(
			files.find(({ url }) => url === "https://docs.example.test/x.png?a=kept")
				?.localPath,
		).toBeUndefined();
		const storage = synced.requests.filter(
			({ method }) => method === "STORAGE" || method === "DNS",
		);
		expect(
			storage.some(
				({ origin, headers }) =>
					headers.xApiKey ||
					/(?:img|docs)\.example\.test|uploads\.plane\.test/.test(origin),
			),
		).toBe(false);
		expect(
			storage
				.filter(({ method }) => method === "STORAGE")
				.every(({ address }) => address === "142.250.1.1"),
		).toBe(true);
		if (target === "hop-private")
			expect(
				storage
					.filter(({ origin }) => origin.includes("b.s3"))
					.map(({ method }) => method),
			).toEqual(["DNS"]);
		if (target === "big") {
			expect(storage.some(({ path }) => path === "/big")).toBe(true);
			expect(
				readdirSync(path.join(ws.dir, "output")).some((name) =>
					name.includes(attachment),
				),
			).toBe(false);
		}
	}
	const unlisted = await runPlane(ws, ["sync", "ENG-1"], {
		MOCK_PLANE_STORAGE_TARGET: "https://storage.test/inert",
	});
	result(unlisted);
	expect(
		unlisted.requests.some(({ origin }) => origin === "https://storage.test"),
	).toBe(false);
	expect(existsSync(path.join(ws.dir, "plane-hosts.toon"))).toBe(false);
});

test("every cache write projects Plane source text with current trust, after a stale writer resumes", async () => {
	const row = planeItem(1, {
		state_id: eng(2),
		description_html: "<p>https://docs.example.test/x?k=SENTINEL-T10</p>",
	});
	const ws = makePlaneWorkspace({
		rows: [row],
		local: { plane_trusted_hosts: ["docs.example.test"] },
	});
	result(await runPlane(ws, ["sync"]));
	expect(rawCache(ws)).toContain("SENTINEL-T10");
	const gate = path.join(ws.cwd, "release");
	editState(ws, (state) => {
		state.rows.push(
			planeItem(2, {
				description_html: "<p>https://docs.example.test/f?k=SENTINEL-T18</p>",
			}),
		);
	});
	const stale = runPlane(ws, ["sync"], { MOCK_PLANE_HOLD: gate });
	try {
		for (let i = 0; i < 100 && !existsSync(`${gate}.held`); i++)
			await Bun.sleep(20);
		expect(existsSync(`${gate}.held`)).toBe(true);
		writeToon(ws, "local.toon", {
			current_user: "me",
			team: "eng",
			status_source: "remote",
		});
		for (const args of [
			["show", "ENG-1"],
			["show", "ENG-1", "--json"],
		]) {
			const output = await runPlane(ws, args);
			result(output);
			noSentinel(output);
			expect(output.requests).toEqual([]);
		}
		result(await runPlane(ws, ["estimate", "3"]));
		expect(rawCache(ws)).not.toContain("SENTINEL");
	} finally {
		writeFileSync(gate, "");
	}
	result(await stale);
	expect(readToon(ws).tasks.find(({ id }) => id === "ENG-2")?.description).toBe(
		"https://docs.example.test/f",
	);
	expect(
		readToon(ws).tasks.find(({ id }) => id === "ENG-1")?.estimate?.hours,
	).toBe(3);
	expect(rawCache(ws)).not.toContain("SENTINEL");
});

test("Plane projects retained rows on failure writes and the next unrelated cache write", async () => {
	const first = planeItem(1, { state_id: eng(2) });
	const third = planeItem(3, { state_id: eng(2) });
	for (const shouldUpdate of [false, true]) {
		const ws = makePlaneWorkspace({
			rows: [first, third],
			cache: [
				planeTask(first, {
					localStatus: "in-review",
					reviewPushedAt: "2026-01-01",
					description: "https://uploads.plane.so/ws/SENTINEL-W16",
				}),
			],
			local: { status_source: "local" },
		});
		const failure = await runPlane(
			ws,
			["sync", ...(shouldUpdate ? ["--update"] : [])],
			{ MOCK_PLANE_FAIL_DETAIL: "ENG-3" },
		);
		result(failure, 3);
		const wroteReview = patches(failure.requests).length > 0;
		if (wroteReview) {
			expect(rawCache(ws)).not.toContain("SENTINEL");
			expect(readToon(ws).tasks[0].reviewPushedAt).toBeDefined();
		} else expect(rawCache(ws)).toContain("SENTINEL");
		result(await runPlane(ws, ["estimate", "ENG-1", "3"]));
		const retained = readToon(ws).tasks[0];
		expect(retained.description).toBe("https://uploads.plane.so/");
		expect(retained.localStatus).toBe("in-review");
		expect(retained.estimate?.hours).toBe(3);
	}
});

test("Plane done checks complete children with its own project state and preserves downloaded attachments", async () => {
	const parent = planeItem(7, {
		identifier: "QA-7",
		project_id: QA,
		state_id: qa(1),
	});
	const child = planeItem(1, {
		state_id: eng(2),
		parent_id: parent.id,
		parent: { id: parent.id, sequence_id: 7 },
	});
	const outside = planeItem(8, {
		identifier: "OLD-8",
		project_id: ARCHIVED,
		parent_id: parent.id,
	});
	for (const [switches, movesParent] of [
		[{}, true],
		[{ MOCK_PLANE_RELATION: "owner" }, true],
		[{ MOCK_PLANE_RELATION: "member" }, false],
		[{ MOCK_PLANE_COND_VIEW: QA }, false],
		[{ MOCK_PLANE_CHILDREN_FAIL_PAGE2: "true" }, false],
	] as [Record<string, string>, boolean][]) {
		const ws = makePlaneWorkspace({
			rows: [child, planeItem(7, { id: uuid(800) }), parent, outside],
			cache: [planeTask(child)],
			configure(state) {
				state.attachments[child.id] = [{ id: attachment, name: "file.png" }];
			},
		});
		result(await runPlane(ws, ["sync", "ENG-1"]));
		const before = readToon(ws).tasks.find(
			({ id }) => id === "ENG-1",
		)?.attachments;
		expect(before?.[0]?.localPath).toBeDefined();
		const done = await runPlane(ws, ["done", "ENG-1", "-m", "fixed"], switches);
		result(done);
		expect(patches(done.requests).map(({ body }) => body?.state_id)).toEqual(
			movesParent ? [eng(4), qa(4)] : [eng(4)],
		);
		if (movesParent)
			expect(
				api(done.requests).filter(({ method }) => method === "GET"),
			).toHaveLength(13);
		const cached = readToon(ws).tasks.find(({ id }) => id === "ENG-1");
		expect(cached?.attachments).toEqual(before);
		expect(cached?.localStatus).toBe("completed");
		const rerun = await runPlane(ws, ["done", "ENG-1", "-m", "fixed"]);
		result(rerun);
		expect(patches(rerun.requests)).toEqual([]);
		expect(posts(rerun.requests)).toEqual([]);
	}
});

test("Plane done leaves the parent unchanged with a listed triage sibling whose detail is 404", async () => {
	const parent = planeItem(7, {
		identifier: "QA-7",
		project_id: QA,
		state_id: qa(1),
	});
	const child = planeItem(1, {
		state_id: eng(2),
		parent_id: parent.id,
		parent: { id: parent.id, sequence_id: parent.sequence_id },
	});
	const triage = planeItem(2, { state_id: eng(6), parent_id: parent.id });
	const ws = makePlaneWorkspace({
		rows: [parent, child, triage],
		cache: [planeTask(child, { parentIssueId: "QA-7" })],
		local: {
			completion_mode: "upstream_strict",
			dev_testing_status: "In Review",
			qa_pm_teams: [{ team: "qa", testing_status: "In Review" }],
		},
	});
	const direct = await runPlane(ws, ["show", "ENG-2", "--remote"]);
	result(direct, 7);
	const done = await runPlane(ws, ["done", "ENG-1"]);
	result(done);
	expect(done.stdout + done.stderr).toContain("ENG-2");
	expect(
		done.requests.some(
			({ query }) => query.parent_id === parent.id && query.archived === "true",
		),
	).toBe(true);
	expect(
		done.requests.some(
			({ path }) => path.endsWith("/ENG-2/") || path.endsWith(`/${triage.id}/`),
		),
	).toBe(false);
	expect(patches(done.requests).map(({ body }) => body?.state_id)).toEqual([
		eng(4),
	]);
	expect(readToon(ws).tasks.find(({ id }) => id === "ENG-1")?.localStatus).toBe(
		"completed",
	);
});

test("Plane owner and admin wait for an audience-restricted sibling before moving its parent", async () => {
	const parent = planeItem(7, {
		identifier: "QA-7",
		project_id: QA,
		state_id: qa(1),
	});
	const children = [1, 2].map((n) =>
		planeItem(n, {
			state_id: eng(2),
			assignee_ids: [],
			parent_id: parent.id,
			parent: { id: parent.id, sequence_id: parent.sequence_id },
		}),
	);
	for (const role of ["owner", "admin"]) {
		const ws = makePlaneWorkspace({
			rows: [parent, ...children],
			cache: children.map((child) =>
				planeTask(child, { parentIssueId: "QA-7" }),
			),
			local: {
				completion_mode: "upstream_strict",
				dev_testing_status: "In Review",
				qa_pm_teams: [{ team: "qa", testing_status: "In Review" }],
			},
			configure(state) {
				state.audienceRestrictedIds = [children[1].id];
			},
		});
		result(
			await runPlane(ws, ["show", "ENG-2", "--remote"], {
				MOCK_PLANE_RELATION: "member",
			}),
			7,
		);
		const switches = { MOCK_PLANE_RELATION: role };
		const first = await runPlane(ws, ["done", "ENG-1"], switches);
		result(first);
		expect(first.stdout + first.stderr).toContain("ENG-2");
		expect(patches(first.requests).map(({ body }) => body?.state_id)).toEqual([
			eng(4),
		]);
		const last = await runPlane(ws, ["done", "ENG-2"], switches);
		result(last);
		expect(patches(last.requests).map(({ body }) => body?.state_id)).toEqual([
			eng(4),
			qa(3),
		]);
	}
});

test("Plane done does not claim verification or merge the cache after a missing or different read", async () => {
	const row = planeItem(1, { state_id: eng(2) });
	for (const [switches, code] of [
		[{ MOCK_PLANE_VANISH_AFTER_PATCH: "true" }, 7],
		[{ MOCK_PLANE_LOSE_PATCH: "true" }, 8],
	] as [Record<string, string>, number][]) {
		const ws = makePlaneWorkspace({ rows: [row] });
		const before = rawCache(ws);
		const done = await runPlane(ws, ["done", "ENG-1", "--json"], switches);
		result(done, code);
		expect(patches(done.requests)).toHaveLength(1);
		expect(rawCache(ws)).toBe(before);
		expect(done.stderr).toContain(
			code === 7 ? "completion is not verified" : "check the issue in Plane",
		);
	}
}, 10_000);

test("Plane completion uses canonical body dedupe but never trusts an edited marker", async () => {
	const row = planeItem(1, { state_id: eng(4) });
	const ws = makePlaneWorkspace({
		rows: [row],
		configure(state) {
			state.comments[row.id] = [
				planeComment(1, textToHtml(buildCompletionComment(null, "fixed")), {
					edited_at: "2026-01-02",
				}),
			];
		},
	});
	const fixed = await runPlane(ws, ["done", "ENG-1", "-m", "fixed"]);
	result(fixed);
	expect(posts(fixed.requests)).toHaveLength(1);
	for (const text of [
		"see https://docs.example.test/file?tab=files",
		"see https://uploads.plane.so/a/b.png",
	]) {
		const first = await runPlane(ws, ["done", "ENG-1", "-m", text]);
		result(first);
		expect(posts(first.requests)).toHaveLength(1);
		const second = await runPlane(ws, ["done", "ENG-1", "-m", text]);
		result(second);
		expect(posts(second.requests)).toEqual([]);
	}
});

test("Plane declare refuses unsafe evidence and a mismatched principal; pickup ignores edited evidence", async () => {
	const head = "a".repeat(40);
	const at = "2026-12-10T12:00:00+00:00";
	const good = `light @ ${head} | scope: docs | signals: https://github.com/acme/app/pull/1`;
	const row = planeItem(1);
	const ws = makePlaneWorkspace({
		rows: [row],
		configure(state) {
			state.comments[row.id] = [
				planeComment(
					1,
					textToHtml(
						declarationBody({
							ticket: "ENG-1",
							by: "me@example.test",
							at,
							risk: good,
						}),
					),
					{ updated_by_id: PEER },
				),
			];
		},
	});
	const denied = await runPlane(ws, [
		"declare",
		"ENG-1",
		"--risk",
		`light @ ${head} | scope: docs | signals: https://x.test/?a=SENTINEL`,
		"--dry-run",
		"--json",
	]);
	result(denied, 3);
	noSentinel(denied);
	expect(denied.requests).toEqual([]);
	const preview = await runPlane(ws, [
		"declare",
		"ENG-1",
		"--risk",
		good,
		"--dry-run",
		"--json",
	]);
	result(preview);
	const doc = JSON.parse(preview.stdout).data;
	const submit = [
		"declare",
		"ENG-1",
		"--risk",
		good,
		"--digest",
		doc.digest,
		"--at",
		doc.at,
	];
	const personal = makePlaneWorkspace({
		sameRemoteAs: ws,
		local: { current_user: "peer" },
	});
	const peerPreview = await runPlane(personal, [
		"declare",
		"ENG-1",
		"--risk",
		good,
		"--dry-run",
		"--json",
	]);
	result(peerPreview);
	const other = JSON.parse(peerPreview.stdout).data;
	const wrongUser = await runPlane(personal, [
		"declare",
		"ENG-1",
		"--risk",
		good,
		"--digest",
		other.digest,
		"--at",
		other.at,
	]);
	result(wrongUser, 3);
	expect(posts(wrongUser.requests)).toEqual([]);
	const prior = await runPlane(ws, ["pickup", "ENG-1", "--toon"]);
	result(prior);
	expect(prior.stdout).not.toContain(`risk: ${good}`);
	const declared = await runPlane(ws, submit);
	result(declared);
	expect(posts(declared.requests)).toHaveLength(1);
	const rerun = await runPlane(ws, submit);
	result(rerun);
	expect(posts(rerun.requests)).toEqual([]);
});

test("Plane handoffs keep admissible evidence across separate trust lists and reruns", async () => {
	const repo = makeGitRemote();
	const ws = makePlaneWorkspace();
	const base = [
		"handoff",
		"ENG-1",
		"--branch",
		repo.branch,
		"--head",
		repo.pushed,
	];
	for (const link of [
		"http://uploads.plane.so/",
		"https://Uploads.plane.so/",
		"https://uploads.plane.so",
		"https://uploads.plane.so:443/",
		"https://files.example.test/f?temp_url_sig=SENTINEL-H1",
		"https://docs.example.test/path",
	]) {
		const denied = await runPlane({ ...ws, cwd: repo.checkout }, [
			...base,
			"--next",
			link,
			"--dry-run",
			"--json",
		]);
		result(denied, 3);
		noSentinel(denied);
		expect(denied.requests).toEqual([]);
	}
	const good = [
		...base,
		"--next",
		"Use https://github.com/acme/app/pull/1 and https://uploads.plane.so/",
		"--blocker",
		'Review < & > "字"',
	];
	const preview = await runPlane({ ...ws, cwd: repo.checkout }, [
		...good,
		"--dry-run",
		"--json",
	]);
	result(preview);
	const { at, digest } = JSON.parse(preview.stdout).data;
	const submit = [...good, "--at", at, "--digest", digest];
	const posted = await runPlane({ ...ws, cwd: repo.checkout }, submit);
	result(posted);
	expect(posts(posted.requests)).toHaveLength(1);
	const other = makePlaneWorkspace({
		sameRemoteAs: ws,
		local: { plane_trusted_hosts: ["docs.example.test"] },
	});
	const pickup = await runPlane(other, ["pickup", "ENG-1", "--toon"]);
	result(pickup);
	expect(decode(pickup.stdout)).toMatchObject({
		handoffs: [
			{
				by: "me@example.test",
				next: "Use https://github.com/acme/app/pull/1 and https://uploads.plane.so/",
			},
		],
	});
	const second = await runPlane({ ...ws, cwd: repo.checkout }, submit);
	result(second);
	expect(posts(second.requests)).toEqual([]);
});

test("Plane estimate writes use the active scale's point UUID in the target project", async () => {
	const qaItem = planeItem(7, {
		identifier: "QA-7",
		project_id: QA,
		state_id: qa(1),
	});
	const ws = makePlaneWorkspace({ rows: [planeItem(1), qaItem] });
	const create = await runPlane(ws, [
		"create",
		"-t",
		"Sized",
		"--estimate",
		"2",
		"--json",
	]);
	result(create);
	expect(posts(create.requests)[0].body).toMatchObject({
		estimate_point_id: ENG_TWO,
	});
	expect(posts(create.requests)[0].body).not.toHaveProperty("estimate");
	expect(
		api(create.requests).some(({ path }) =>
			path.endsWith(`/${ENG}/estimates/${ENG_ESTIMATE}/points/`),
		),
	).toBe(true);

	const edit = await runPlane(ws, [
		"edit",
		"QA-7",
		"--estimate",
		"2",
		"--json",
	]);
	result(edit);
	expect(patches(edit.requests).map(({ body }) => body)).toEqual([
		{ estimate_point_id: QA_TWO },
	]);
	expect(
		api(edit.requests).some(({ path }) =>
			path.endsWith(`/${QA}/estimates/${QA_ESTIMATE}/points/`),
		),
	).toBe(true);

	for (const args of [
		["create", "-t", "Never created"],
		["edit", "QA-7", "--title", "Never changed"],
	]) {
		const refused = await runPlane(ws, [...args, "--estimate", "99", "--json"]);
		result(refused, 3);
		expect(refused.stdout).toContain("no point with estimate value 99");
		expect(refused.requests.every(({ method }) => method === "GET")).toBe(true);
	}
});

test("Plane searches decoded descriptions, rejects partial create retry, and supports edits, assign and cancel", async () => {
	const other = planeItem(2, {
		name: "Other",
		description_html: "<p>Address the redirect loop</p>",
		assignee_ids: [ME],
	});
	const ws = makePlaneWorkspace({
		rows: [planeItem(1), other],
		configure(state) {
			state.cycles = [active()];
		},
	});
	const find = await runPlane(ws, [
		"show",
		"--query",
		"redirect loop",
		"--json",
	]);
	result(find);
	expect(
		JSON.parse(find.stdout).data.tickets.map(({ id }: { id: string }) => id),
	).toEqual(["ENG-2"]);
	expect(api(find.requests)).toHaveLength(2);
	const create = await runPlane(
		ws,
		[
			"create",
			"-t",
			"New",
			"--parent",
			"ENG-1",
			"-p",
			"2",
			"--estimate",
			"2",
			"--json",
		],
		{ MOCK_PLANE_FAIL_CYCLE_ADD: "true" },
	);
	result(create, 3);
	expect(JSON.parse(create.stdout).error.details).toMatchObject({
		created: true,
		id: "ENG-3",
		sourceId: `${ENG}:${item(3)}`,
	});
	expect(create.stdout).toContain("Do not recreate it");
	expect(posts(create.requests)[0].body).toMatchObject({
		parent_id: item(1),
		estimate_point_id: ENG_TWO,
	});
	const edit = await runPlane(ws, [
		"edit",
		"ENG-3",
		"--title",
		"Edited",
		"--blocks",
		"ENG-1",
		"--related",
		"ENG-2",
	]);
	result(edit);
	expect(
		posts(edit.requests).map(
			({ body }) => body?.direction ?? body?.relation_type,
		),
	).toEqual(["blocking", "Relates To"]);
	const assigned = await runPlane(ws, ["assign", "ENG-3", "-a", "peer"]);
	result(assigned);
	expect(patches(assigned.requests)[0].body).toEqual({ assignee_ids: [PEER] });
	const canceled = await runPlane(ws, ["cancel", "ENG-3", "--yes"]);
	result(canceled);
	expect(patches(canceled.requests)[0].body).toEqual({ state_id: eng(5) });
});
