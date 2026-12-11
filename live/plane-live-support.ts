import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as waitFor } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { decode, encode } from "@toon-format/toon";
import { UUID } from "../scripts/lib/adapters/plane/ids.js";
import { readPlaneKey } from "../scripts/lib/adapters/plane/transport.js";
import type {
	PlaneComment,
	PlaneCycle,
	PlaneProject,
	PlaneState,
	PlaneWorkItem,
} from "../scripts/lib/adapters/plane/types.js";
import { PLANE_API_ORIGIN } from "../scripts/lib/adapters/plane/urls.js";
import { loadDotEnv } from "../scripts/lib/env.js";
import { personalDir } from "../scripts/lib/personal-paths.js";
import type { Config, CycleData, LocalConfig } from "../scripts/utils.js";
import { check, fail, type Run, workspace } from "./harness.js";
import { type Attempt, SANDBOX, TRACE_ENV } from "./plane-live-trace.js";

export const OWNER_EMAIL = "runforfifty@gmail.com";
export const SECOND_EMAIL = "allenlinli@hotmail.com";
export const ROOT = `/api/v2/workspaces/${SANDBOX}/`;
export const PERSON = "/api/v2/users/me/";
const prefix = "ttt-live-";
const preload = fileURLToPath(
	new URL("./plane-live-trace.ts", import.meta.url),
);

export async function credentials(): Promise<{
	owner: string;
	second?: string;
}> {
	await loadDotEnv(fileURLToPath(new URL("../.ttt/.env", import.meta.url)));
	if (
		process.env.PLANE_LIVE_WORKSPACE &&
		process.env.PLANE_LIVE_WORKSPACE !== SANDBOX
	)
		fail(`Plane live writes are confined to ${SANDBOX}`);
	const owner = readPlaneKey();
	if (!owner) fail("Set PLANE_API_KEY in this worktree’s .ttt/.env");
	return { owner, second: process.env.PLANE_LIVE_SECOND_KEY };
}

type Query = Record<string, string | number | boolean>;
interface Page<T> {
	data: T[];
	has_more: boolean;
	next_cursor?: string;
}

export class HttpFailure extends Error {
	constructor(
		readonly status: number,
		method: string,
		route: string,
		fields: string[],
	) {
		super(
			`Plane ${method} ${route}: HTTP ${status}${fields.length ? ` (fields: ${fields.join(", ")})` : ""}`,
		);
	}
}

/** Independent seeding and read-back against official REST endpoints. */
export class Api {
	constructor(private readonly key: string) {}

	async request(
		method: string,
		route: string,
		query: Query = {},
		body?: unknown,
	): Promise<Response> {
		const url = new URL(route, PLANE_API_ORIGIN);
		const inSandbox =
			url.pathname.startsWith(ROOT) ||
			url.pathname.startsWith(ROOT.replace("/v2/", "/v1/"));
		if (
			url.origin !== PLANE_API_ORIGIN ||
			(!inSandbox && !(method === "GET" && url.pathname === PERSON))
		)
			fail("Plane fixture request escaped the sandbox");
		for (const [k, value] of Object.entries(query))
			url.searchParams.set(k, String(value));
		for (let retry = 0; ; retry++) {
			let response: Response;
			try {
				response = await fetch(url, {
					method,
					redirect: "manual",
					signal: AbortSignal.timeout(30_000),
					headers: {
						"X-Api-Key": this.key,
						"Content-Type": "application/json",
					},
					body: body === undefined ? undefined : JSON.stringify(body),
				});
			} catch {
				fail(`Plane ${method} ${url.pathname}: transport failed`);
			}
			if (response.status !== 429 || retry === 3) return response;
			const header = response.headers.get("Retry-After") ?? "1";
			const wait = /^\d+$/.test(header)
				? Number(header) * 1000
				: Date.parse(header) - Date.now();
			if (wait > 60_000) return response;
			await response.body?.cancel();
			const ms = Number.isFinite(wait) ? Math.max(0, wait) : 1000;
			console.log(`Fixture API 429: waiting ${ms} ms`);
			await waitFor(ms);
		}
	}

	async json<T>(
		method: string,
		route: string,
		body?: unknown,
		query: Query = {},
	): Promise<T> {
		const response = await this.request(method, route, query, body);
		if (!response.ok) {
			const problem = (await response.json().catch(() => null)) as {
				errors?: { field?: string }[];
			} | null;
			const fields = (
				Array.isArray(problem?.errors) ? problem.errors : []
			).flatMap(({ field }) =>
				field && /^[a-z_]+$/.test(field) ? [field] : [],
			);
			throw new HttpFailure(response.status, method, route, fields);
		}
		return (response.status === 204 ? undefined : await response.json()) as T;
	}

	async list<T>(route: string, query: Query = {}): Promise<T[]> {
		const rows: T[] = [];
		const seen = new Set<string>();
		for (let cursor: string | undefined; ; ) {
			const page: Page<T> = await this.json("GET", route, undefined, {
				paginate: "cursor",
				order_by: "created_at",
				per_page: 200,
				...query,
				...(cursor ? { cursor } : {}),
			});
			if (!Array.isArray(page.data) || typeof page.has_more !== "boolean")
				fail(`Expected a cursor page at ${route}`);
			rows.push(...page.data);
			if (!page.has_more) return rows;
			if (!page.next_cursor || seen.has(page.next_cursor))
				fail(`Cursor failed to advance at ${route}`);
			seen.add(page.next_cursor);
			cursor = page.next_cursor;
		}
	}
}

export type Item = PlaneWorkItem & { cycle_id?: string | null };
export type Project = PlaneProject & {
	network?: number;
	created_by_id?: string;
};
export const projectPath = (p: PlaneProject) => `${ROOT}projects/${p.id}/`;
export const items = (p: PlaneProject) => `${projectPath(p)}work-items/`;
export const itemPath = (p: PlaneProject, row: PlaneWorkItem) =>
	`${items(p)}${row.id}/`;
export const ticketId = (p: PlaneProject, row: PlaneWorkItem) =>
	row.identifier ?? `${p.identifier}-${row.sequence_id}`;
export const cycles = (p: PlaneProject) => `${projectPath(p)}cycles/`;

export const item = (api: Api, p: PlaneProject, name: string, extra = {}) =>
	api.json<Item>("POST", items(p), { name, ...extra });
export const readItem = (api: Api, p: PlaneProject, row: PlaneWorkItem) =>
	api.json<Item>("GET", itemPath(p, row), undefined, {
		fields: "all",
		expand: "state,estimate_point",
	});
export const comments = (api: Api, p: PlaneProject, row: PlaneWorkItem) =>
	api.list<PlaneComment>(`${itemPath(p, row)}comments/`, { fields: "all" });
export const states = (api: Api, p: PlaneProject) =>
	api.list<PlaneState>(`${projectPath(p)}states/`);
export function pickState(
	rows: PlaneState[],
	group: PlaneState["group"],
	name?: string,
): PlaneState {
	return (
		rows.find(
			(state) => state.group === group && (!name || state.name === name),
		) ?? fail(`Sandbox needs a ${group} state${name ? ` named ${name}` : ""}`)
	);
}
export const cycle = (
	api: Api,
	p: PlaneProject,
	name: string,
	start_date: string,
	end_date: string,
) => api.json<PlaneCycle>("POST", cycles(p), { name, start_date, end_date });
export const addToCycle = (
	api: Api,
	p: PlaneProject,
	sprint: PlaneCycle,
	rows: PlaneWorkItem[],
) =>
	api.json("POST", `${cycles(p)}${sprint.id}/work-items/`, {
		add: rows.map(({ id }) => id),
	});

interface InitResult {
	source: string;
	workspace: string;
	project: { id: string; identifier: string };
	user: string;
	signer: string;
}

export function localWorkspace(scratch: string, key: string) {
	const home = path.join(scratch, `personal-${randomUUID()}`);
	mkdirSync(home);
	const log = path.join(scratch, `${randomUUID()}.jsonl`);
	const { dir, ttt: run } = workspace(
		scratch,
		{ bin: scratch },
		{
			noStdin: true,
			preload,
			timeout: 600_000,
			env: {
				TTT_CONFIG_HOME: home,
				PLANE_API_KEY: key,
				PLANE_LIVE_SECOND_KEY: "",
				[TRACE_ENV]: log,
			},
		},
	);
	const base = path.join(dir, ".ttt");
	const personal = personalDir(base, home);
	const read = <T>(file: string) => decode(readFileSync(file, "utf8")) as T;
	const ttt = (...args: string[]) => {
		writeFileSync(log, "", { mode: 0o600 });
		return run(...args);
	};
	const init = (p: PlaneProject) =>
		ttt(
			"init",
			"--source",
			"plane",
			"--workspace",
			SANDBOX,
			"--team",
			p.identifier,
			"--no-share-project",
			"-y",
			"--json",
		);
	return {
		dir,
		base,
		home,
		init,
		ttt,
		ready(p: PlaneProject): InitResult {
			const ran = init(p);
			ok(ran, `ttt init (${p.identifier})`);
			return JSON.parse(ran.stdout) as InitResult;
		},
		config: () => read<Config>(path.join(personal, "config.toon")),
		local: () => read<LocalConfig>(path.join(personal, "local.toon")),
		configure(extra: Partial<LocalConfig>) {
			const file = path.join(personal, "local.toon");
			writeFileSync(file, encode({ ...read<LocalConfig>(file), ...extra }));
		},
		cache: () => read<CycleData>(path.join(base, "cycle.toon")),
		attempts: () =>
			readFileSync(log, "utf8")
				.trim()
				.split("\n")
				.filter(Boolean)
				.map((line) => JSON.parse(line) as Attempt),
	};
}
export type Workspace = ReturnType<typeof localWorkspace>;
export const ok = (run: Run, why: string, status = 0) =>
	check(run.status === status, why, run);
export const data = <T>(run: Run) =>
	(JSON.parse(run.stdout) as { data: T }).data;

export class Sandbox {
	readonly owner: Api;
	readonly second?: Api;
	private readonly projects: { p: Project; creator: Api }[] = [];
	private readonly assets: string[] = [];

	constructor(
		readonly slice: number,
		readonly scratch: string,
		private readonly keys: Awaited<ReturnType<typeof credentials>>,
	) {
		this.owner = new Api(keys.owner);
		if (keys.second) this.second = new Api(keys.second);
	}

	async project(
		creator = this.owner,
		network = 2,
		extra = {},
	): Promise<Project> {
		const suffix = randomUUID().replaceAll("-", "").slice(0, 7);
		const name = `${prefix}${this.slice}-${suffix}`;
		const p = await creator.json<Project>("POST", `${ROOT}projects/`, {
			...extra,
			name,
			network,
			identifier: `L${this.slice}${suffix}`.toUpperCase(),
			cycle_view: true,
		});
		if (!UUID.test(p.id) || p.name !== name)
			fail(`Cannot establish cleanup identity for ${name}`);
		this.projects.push({ p, creator });
		console.log(`Sandbox: ${p.name} (${p.identifier})`);
		return p;
	}

	trackAsset(id: string) {
		if (!UUID.test(id)) fail("Plane returned an invalid live asset id");
		this.assets.push(id);
	}

	workspace(actor: "owner" | "second" = "owner") {
		return localWorkspace(
			this.scratch,
			this.keys[actor] ?? fail("PLANE_LIVE_SECOND_KEY is required"),
		);
	}

	async cleanup(): Promise<void> {
		const errors: unknown[] = [];
		for (const id of this.assets) {
			try {
				await this.owner.json("DELETE", `${ROOT}assets/${id}/`);
			} catch (error) {
				errors.push(error);
			}
		}
		for (const { p, creator } of this.projects.reverse()) {
			try {
				if (!p.name.startsWith(prefix) || !UUID.test(p.id))
					fail("Refusing to delete a non-sandbox Plane project");
				await creator.json("DELETE", projectPath(p));
				const gone = await creator.request("GET", projectPath(p));
				check(
					gone.status === 404 || gone.status === 410,
					`${p.name} no longer resolves (HTTP ${gone.status})`,
				);
				await gone.body?.cancel();
			} catch (error) {
				errors.push(error);
			}
		}
		if (errors.length) fail(`Cleanup failed: ${errors.map(String).join("; ")}`);
	}

	async checkLeftovers(): Promise<void> {
		const left = (await this.owner.list<Project>(`${ROOT}projects/`)).filter(
			({ name }) => name.startsWith(prefix),
		);
		check(
			left.length === 0,
			`no ${prefix} project remains (${left.map(({ name }) => name).join(", ") || "0"})`,
		);
	}
}
