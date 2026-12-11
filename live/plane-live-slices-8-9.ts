import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { imageRefs } from "../scripts/lib/adapters/plane/html.js";
import type {
	PlaneMember,
	PlaneState,
	PlaneUser,
} from "../scripts/lib/adapters/plane/types.js";
import { isStorageHost } from "../scripts/lib/adapters/plane/urls.js";
import type { CompletionMode } from "../scripts/utils.js";
import { check, fail } from "./harness.js";
import {
	type Api,
	comments,
	type Item,
	item,
	itemPath,
	OWNER_EMAIL,
	ok,
	PERSON,
	type Project,
	pickState,
	projectPath,
	ROOT,
	readItem,
	type Sandbox,
	SECOND_EMAIL,
	states,
	ticketId,
	type Workspace,
} from "./plane-live-support.js";

export const testing = (api: Api, p: Project) =>
	api.json<PlaneState>("POST", `${projectPath(p)}states/`, {
		name: "Testing",
		color: "#123456",
		group: "started",
	});

export async function completion(s: Sandbox) {
	const api = s.owner;
	const dev = await s.project(api, 2, { intake_view: true });
	const qa = await s.project();
	const member =
		s.second ??
		fail(
			"Private-project premise blocked: PLANE_LIVE_SECOND_KEY is required for the workspace member",
		);
	const [me, peer, rosterRows] = await Promise.all([
		api.json<PlaneUser>("GET", PERSON),
		member.json<PlaneUser>("GET", PERSON),
		api.list<PlaneMember & { role?: string | number }>(`${ROOT}members/`, {
			fields: "all",
		}),
	]);
	check(
		me.email === OWNER_EMAIL &&
			peer.email === SECOND_EMAIL &&
			me.id !== peer.id,
		"separate keys identify the provisioned actors",
	);
	const rosterRole = rosterRows.find(
		({ member_id }) => member_id === peer.id,
	)?.role;
	const safeRole =
		typeof rosterRole === "number" ||
		(typeof rosterRole === "string" &&
			["owner", "admin", "member", "guest"].includes(rosterRole))
			? rosterRole
			: "unavailable";
	console.log(`Workspace roster role for second key: ${safeRole}`);
	const permissionFailures: unknown[] = [];
	const permissionRoute = `${ROOT}permissions/me/`;
	const primaryRole = await api
		.json<{ relation: string }>("GET", permissionRoute)
		.catch((e) => {
			permissionFailures.push(e);
			return undefined;
		});
	const memberRole = await member
		.json<{ relation: string }>("GET", permissionRoute)
		.catch((e) => {
			permissionFailures.push(e);
			return undefined;
		});
	console.log(
		`Workspace permissions/me: primary=${primaryRole?.relation ?? "unavailable"}, second=${memberRole?.relation ?? "unavailable"}`,
	);
	for (const error of permissionFailures) console.log(String(error));
	let hidden: Project;
	try {
		hidden = await s.project(member, 0);
	} catch (error) {
		fail(
			`Private-project premise blocked: workspace member could not create a private project (${String(error)})`,
		);
	}
	const [privateProject, roster] = await Promise.all([
		member.json<Project>("GET", projectPath(hidden), undefined, {
			fields: "all",
		}),
		member.list<PlaneMember>(`${projectPath(hidden)}members/`),
	]);
	check(
		privateProject.network === 0 &&
			privateProject.created_by_id === peer.id &&
			roster.some(({ member_id }) => member_id === peer.id) &&
			!roster.some(({ member_id }) => member_id === me.id),
		"the member created a private project the primary actor has not joined",
	);
	check(
		primaryRole?.relation === "owner" || primaryRole?.relation === "admin",
		`permissions/me reports workspace owner or admin (actual: ${primaryRole?.relation ?? "unavailable"})`,
	);
	check(
		memberRole?.relation === "member" || rosterRole === "member",
		"second actor is a workspace member",
	);
	const projects = await api.list<Project>(`${ROOT}projects/`, {
		include_archived: true,
	});
	check(
		projects.some(({ id }) => id === hidden.id),
		"owner/admin project listing includes the unjoined private project",
	);
	for (const project of projects.filter(({ archived_at }) => !archived_at)) {
		const perms = await api.json<{ permission_grants: string[] }>(
			"GET",
			`${projectPath(project)}permissions/me/`,
		);
		check(
			perms.permission_grants.includes("workitem:view"),
			`${project.identifier} grants unconditional workitem:view`,
		);
	}
	const [devTesting, qaTesting, devStates, qaStates] = await Promise.all([
		testing(api, dev),
		testing(api, qa),
		states(api, dev),
		states(api, qa),
	]);
	const devStarted =
		devStates.find(
			({ group, name }) => group === "started" && name !== "Testing",
		) ?? fail("Missing ordinary started state in dev project");
	const qaOpen = pickState(qaStates, "unstarted");
	const parent = await item(api, qa, "QA parent", { state_id: qaOpen.id });
	const childArgs = { parent_id: parent.id, state_id: devStarted.id };
	const c1 = await item(api, dev, "Child one", childArgs);
	const c2 = await item(api, dev, "Child two (restricted)", childArgs);
	const intake = await api.json<{ work_item_id: string }>(
		"POST",
		`${projectPath(dev)}intake-issues/`,
		{ name: "Triage child" },
	);
	const triage = await readItem(api, dev, { ...c1, id: intake.work_item_id });
	check(
		triage.state?.group === "triage",
		"real intake work item has triage state",
	);
	await api.json("PATCH", itemPath(dev, triage), { parent_id: parent.id });
	const privateChild = await item(
		member,
		hidden,
		"Child in unjoined private project",
		{
			parent_id: parent.id,
			state_id: pickState(await states(member, hidden), "started").id,
		},
	);
	const audiences = `${ROOT}audiences/`;
	const audience = await api.json<{
		id: string;
		member_ids: string[];
		workspace_role_ids: string[];
		project_role_ids: string[];
	}>("POST", audiences, {
		name: `${dev.name}-audience`,
		member_ids: [peer.id],
	});
	const attachment = `${itemPath(dev, c2)}audiences/`;
	try {
		check(
			audience.member_ids.join() === peer.id &&
				!audience.workspace_role_ids.length &&
				!audience.project_role_ids.length,
			"the audience names only the second member",
		);
		await api.json("PATCH", attachment, { add: [audience.id] });
		const active = await api.json<{ enforced_source: string }>(
			"GET",
			attachment,
		);
		check(
			active.enforced_source === "work_item",
			"child two has item-level audience enforcement",
		);
		const children = await api.list<Item>(`${ROOT}work-items/`, {
			parent_id: parent.id,
			archived: true,
			is_draft: false,
			expand: "state",
			fields: "id,identifier,state_id,project_id,archived_at,is_draft",
		});
		check(
			[c1, c2, triage, privateChild].every(({ id }) =>
				children.some((child) => child.id === id),
			) && children.length === 4,
			"owner/admin listing contains ordinary, restricted, triage, and unjoined-private children",
		);
		const setup = (ws: Workspace, mode: CompletionMode) =>
			ws.configure({
				completion_mode: mode,
				dev_testing_status: devTesting.name,
				qa_pm_teams: [
					{ team: qa.identifier.toLowerCase(), testing_status: qaTesting.name },
				],
			});
		const complete = async (
			ws: Workspace,
			p: Project,
			row: Item,
			group: string,
			name?: string,
		) => {
			const id = ticketId(p, row);
			ok(ws.ttt("sync", id), `populate cache for ${id}`);
			const run = ws.ttt("done", id);
			ok(run, `done ${id} read-back exits 0`);
			const state = (await readItem(api, p, row)).state;
			check(
				state?.group === group && (!name || state.name === name),
				`${id} has the expected Plane completion state`,
			);
			return run;
		};
		const ws = s.workspace();
		ws.ready(dev);
		setup(ws, "upstream_strict");
		for (const [p, row] of [
			[dev, c1],
			[dev, c2],
			[dev, triage],
			[hidden, privateChild],
		] as const) {
			await complete(ws, p, row, "completed");
			const state = (await readItem(api, qa, parent)).state_id;
			check(
				state === (row === privateChild ? qaTesting.id : qaOpen.id),
				row === privateChild
					? "parent moves to QA testing after the last child"
					: "parent stays until all children complete",
			);
		}
		const rerun = ws.ttt("done", ticketId(dev, c1));
		ok(rerun, "Done child rerun exits 0");
		check(
			/already done/i.test(rerun.stdout + rerun.stderr),
			"Done child rerun reports already done",
		);
		setup(ws, "strict_review");
		await complete(
			ws,
			dev,
			await item(api, dev, "Strict review", { state_id: devStarted.id }),
			"started",
			devTesting.name,
		);
		const fallbackParent = await item(api, qa, "Parent for member fallback", {
			state_id: qaOpen.id,
		});
		const fallback = await item(member, dev, "Member fallback", {
			state_id: devStarted.id,
			parent_id: fallbackParent.id,
			assignee_ids: [peer.id],
		});
		const memberWs = s.workspace("second");
		memberWs.ready(dev);
		setup(memberWs, "upstream_strict");
		const run = await complete(
			memberWs,
			dev,
			fallback,
			"started",
			devTesting.name,
		);
		check(
			/cannot confirm every sub-issue is visible/.test(
				run.stdout + run.stderr,
			) && (await readItem(api, qa, fallbackParent)).state_id === qaOpen.id,
			"member completes the child with a visibility warning and leaves the parent unchanged",
		);
		ok(
			memberWs.ttt("done", ticketId(dev, fallback)),
			"member fallback rerun is refused",
			3,
		);
	} finally {
		try {
			await api.json("PATCH", attachment, { remove: [audience.id] });
		} finally {
			await api.json("DELETE", `${audiences}${audience.id}/`);
		}
	}
}

interface Upload {
	asset_id: string;
	upload_data: { url: string; fields: Record<string, string> };
}
const png = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p1sAAAAASUVORK5CYII=",
	"base64",
);
const sentinel = "PLANE_LIVE_QUERY_SENTINEL";
const external = "https://example.test/image.png";

async function upload(
	api: Api,
	route: string,
	name: string,
	remember?: (id: string) => void,
) {
	const seeded = await api.json<Upload>("POST", route, {
		name,
		type: "image/png",
		size: png.length,
	});
	remember?.(seeded.asset_id);
	let origin: URL;
	try {
		origin = new URL(seeded.upload_data.url);
	} catch {
		fail("Missing a valid Plane upload URL");
	}
	console.log(`Storage upload host: ${origin.hostname}`);
	check(
		origin.protocol === "https:" &&
			!origin.username &&
			!origin.password &&
			isStorageHost(origin.hostname),
		"Plane upload targets known HTTPS storage",
	);
	const form = new FormData();
	for (const [name, value] of Object.entries(seeded.upload_data.fields))
		form.append(name, value);
	form.append("file", new Blob([png], { type: "image/png" }), name);
	let result: Response;
	try {
		result = await fetch(origin, {
			method: "POST",
			body: form,
			redirect: "manual",
			signal: AbortSignal.timeout(30_000),
		});
	} catch {
		fail("Storage upload transport failed");
	}
	check(result.ok, `uploaded fixture PNG (HTTP ${result.status})`);
	await result.body?.cancel();
	await api.json("PATCH", `${route}${seeded.asset_id}/`, { is_uploaded: true });
	return seeded.asset_id;
}

export async function files(s: Sandbox) {
	const p = await s.project();
	const api = s.owner;
	const row = await item(api, p, "Live images and attachment");
	const id = ticketId(p, row);
	const ip = itemPath(p, row);
	const attachment = await upload(api, `${ip}attachments/`, "attachment.png");
	const asset = (name: string) =>
		upload(api, `${ROOT}assets/`, name, (id) => s.trackAsset(id));
	const first = await asset("description.png");
	const second = await asset("comment.png");
	const description = `<p>Image in description</p><img src="${first}"><img src="${external}?key=${sentinel}"><p><a href="https://example.test/?key=${sentinel}">https://example.test/?key=${sentinel}</a></p>`;
	await api.json("PATCH", ip, { description_html: description });
	await api.json("POST", `${ip}comments/`, {
		comment_html: `<p>Image in comment</p><image-component src="${second}"></image-component>`,
	});
	const v1 = (route: string) => route.replace("/v2/", "/v1/");
	const location = await api.request(
		"GET",
		v1(`${ip}attachments/${attachment}/`),
	);
	const destination = location.headers.get("Location");
	await location.body?.cancel();
	const descAsset = await api.json<{ asset_url?: string }>(
		"GET",
		v1(`${ROOT}assets/${first}/`),
	);
	const commentAsset = await api.json<{ asset_url?: string }>(
		"GET",
		v1(`${ROOT}assets/${second}/`),
	);
	const targets = [
		destination,
		descAsset.asset_url,
		commentAsset.asset_url,
	].map((value) => {
		if (!value)
			fail(
				`Plane did not return every attachment Location/asset URL (attachment HTTP ${location.status})`,
			);
		try {
			return new URL(value);
		} catch {
			return fail("Plane returned a non-absolute attachment/asset URL");
		}
	});
	console.log(
		`Storage download hosts (attachment, description, comment): ${targets.map(({ hostname }) => hostname).join(", ")}`,
	);
	check(
		targets.every(({ hostname }) => isStorageHost(hostname)),
		"every attachment Location and asset_url host is on the built-in storage list",
	);
	const savedDescription = (await readItem(api, p, row)).description_html ?? "";
	const [comment] = await comments(api, p, row);
	console.log(
		`Stored image references: description=${
			imageRefs(savedDescription, "ttt-live-sandbox")
				.map(({ kind }) => kind)
				.join(",") || "none"
		}; comment=${
			imageRefs(comment?.comment_html ?? "", "ttt-live-sandbox")
				.map(({ kind }) => kind)
				.join(",") || "none"
		}`,
	);
	const ws = s.workspace();
	ws.ready(p);
	const run = ws.ttt("sync", id, "--json");
	check(run.status === 0, `file sync exits 0 (actual ${run.status})`);
	const task =
		ws.cache().tasks.find((task) => task.id === id) ??
		fail("File task absent from cycle.toon");
	const downloaded =
		task.attachments?.filter(({ localPath }) => !!localPath) ?? [];
	const output = realpathSync(path.join(ws.base, "output"));
	check(
		downloaded.length === 3 &&
			downloaded.every(
				({ localPath }) =>
					!!localPath &&
					realpathSync(path.resolve(ws.dir, localPath)).startsWith(
						`${output}${path.sep}`,
					) &&
					readFileSync(path.resolve(ws.dir, localPath)).equals(png),
			),
		`attachment, description image, and comment image match seed bytes in .ttt/output (downloaded ${downloaded.length}/${task.attachments?.length ?? 0}; download warnings ${run.stderr.match(/Failed to download file/g)?.length ?? 0})`,
	);
	check(
		task.attachments?.some(
			({ url, localPath }) => url === external && !localPath,
		) === true,
		"external image is listed without query or localPath",
	);
	const calls = ws.attempts();
	check(
		calls.filter((call) => call.path === undefined && isStorageHost(call.host))
			.length >= 3 &&
			calls.every(
				({ host, keyed, blocked }) =>
					!blocked && (!keyed || host === "api.plane.so"),
			) &&
			!calls.some(({ host }) => host === "example.test"),
		"transport log shows storage downloads without keys and no external image request",
	);

	// Retain only the actual returned image markup; use inert asset names, not
	// object paths or signatures, in the fixture. Never emit raw HTML on failure.
	const fixture = [savedDescription, comment?.comment_html ?? ""]
		.map((html) =>
			Array.from(
				html.matchAll(/<(img|image-component)\b[^>]*>/gi),
				([tag, kind]) => {
					const src = tag.match(/\bsrc\s*=\s*("[^"]*"|'[^']*')/i)?.[1] ?? "";
					const ref = src.includes(first)
						? "00000000-0000-4000-8000-000000000001"
						: src.includes(second)
							? "00000000-0000-4000-8000-000000000002"
							: external;
					return kind.toLowerCase() === "img"
						? `<img src="${ref}">`
						: `<image-component src="${ref}"></image-component>`;
				},
			).join("\n"),
		)
		.join("\n");
	check(
		fixture.includes("00000000-0000-4000-8000-000000000001") &&
			fixture.includes("00000000-0000-4000-8000-000000000002"),
		"sanitized fixture preserves both live image forms",
	);
	const signatureValues = targets.flatMap((url) =>
		Array.from(url.searchParams)
			.filter(([name]) => /sig|token|credential/i.test(name))
			.map(([, value]) => value)
			.filter(Boolean),
	);
	const outputs = [
		run.stdout,
		run.stderr,
		readFileSync(path.join(ws.base, "cycle.toon"), "utf8"),
		fixture,
	];
	check(
		outputs.every(
			(value) =>
				!value.includes(sentinel) &&
				!signatureValues.some(
					(sig) =>
						value.includes(sig) || value.includes(encodeURIComponent(sig)),
				),
		),
		"no storage signature or synthetic query sentinel leaked",
	);
	const fixturePath = fileURLToPath(
		new URL("../.ttt/plane-live-image.html", import.meta.url),
	);
	writeFileSync(fixturePath, `${fixture}\n`);
	console.log("Strict image fixture: .ttt/plane-live-image.html");
}
