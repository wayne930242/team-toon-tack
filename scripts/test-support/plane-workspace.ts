import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decode, encode } from "@toon-format/toon";
import type {
	PlaneAttachment,
	PlaneComment,
	PlaneCycle,
	PlaneState,
	PlaneWorkItem,
} from "../lib/adapters/plane/types.js";
import type { Config, CycleData, LocalConfig, Task } from "../utils.js";
import type { CliResult, LinearWorkspace } from "./linear-workspace.js";

export const uuid = (n: number) =>
	`12345678-1000-4000-8000-${String(n).padStart(12, "0")}`;
export const ENG = uuid(1),
	QA = uuid(2),
	ARCHIVED = uuid(3),
	ME = uuid(4),
	PEER = uuid(5),
	LABEL = uuid(6),
	CYCLE = uuid(7);
export const ENG_ESTIMATE = uuid(601),
	ENG_TWO = uuid(602),
	QA_ESTIMATE = uuid(603),
	QA_TWO = uuid(604);
export const eng = (n: number) => uuid(10 + n);
export const qa = (n: number) => uuid(20 + n);
export const item = (n: number) => uuid(100 + n);
export const asset = uuid(300),
	attachment = uuid(301);
export const groups = [
	"backlog",
	"unstarted",
	"started",
	"started",
	"completed",
	"cancelled",
	"triage",
] as const;
const names = [
	"Backlog",
	"Todo",
	"In Progress",
	"In Review",
	"Done",
	"Canceled",
	"Triage",
];
export const planeStates = (project: string): PlaneState[] =>
	groups.map((group, n) => ({
		id: (project === ENG ? eng : qa)(n),
		name: names[n],
		group,
		sequence: n,
	}));
export const planeItem = (
	n: number,
	fields: Partial<PlaneWorkItem> = {},
): PlaneWorkItem => ({
	id: item(n),
	identifier: `ENG-${n}`,
	project_id: ENG,
	sequence_id: n,
	name: `Ticket ${n}`,
	description_html: `<p>Description ${n}</p>`,
	state_id: eng(1),
	assignee_ids: [ME],
	created_by_id: ME,
	priority: "medium",
	label_ids: [LABEL],
	archived_at: null,
	is_draft: false,
	...fields,
});
export const planeComment = (
	n: number,
	html: string,
	fields: Partial<PlaneComment> = {},
): PlaneComment => ({
	id: uuid(400 + n),
	actor_id: ME,
	actor: { id: ME, display_name: "Sam" },
	comment_html: html,
	created_at: "2026-01-01T00:00:00Z",
	...fields,
});
export const active = (name = "Sprint"): PlaneCycle => ({
	id: CYCLE,
	name,
	start_date: "2020-12-10T00:00:00-03:00",
	end_date: "2099-12-20T00:00:00-03:00",
});

export interface PlaneMockState {
	rows: PlaneWorkItem[];
	comments: Record<string, PlaneComment[]>;
	attachments: Record<string, PlaneAttachment[]>;
	states: Record<string, PlaneState[]>;
	cycles: PlaneCycle[];
	labels: { id: string; name: string; color: string }[];
	cycleItems?: string[];
	audienceRestrictedIds?: string[];
	estimates: Record<
		string,
		{ id: string; points: { id: string; value: string }[] }
	>;
}

export interface PlaneRequest {
	origin: string;
	method: string;
	path: string;
	query: Record<string, string>;
	headers: { xApiKey: boolean };
	body?: Record<string, unknown>;
	attempt: number;
	phase?: string;
	address?: string;
}

export function makePlaneWorkspace(
	options: {
		rows?: PlaneWorkItem[];
		cache?: Task[];
		local?: Partial<LocalConfig>;
		fresh?: boolean;
		sameRemoteAs?: LinearWorkspace;
		configure?: (state: PlaneMockState) => void;
	} = {},
) {
	const cwd = mkdtempSync(path.join(tmpdir(), "ttt-plane-"));
	const dir = path.join(cwd, ".ttt");
	const statePath =
		options.sameRemoteAs?.statePath ?? path.join(cwd, "plane-mock.json");
	const logPath = path.join(cwd, "plane-requests.jsonl");
	const rows = options.rows ?? [planeItem(1)];
	if (!options.sameRemoteAs) {
		const state: PlaneMockState = {
			rows,
			states: { [ENG]: planeStates(ENG), [QA]: planeStates(QA) },
			comments: {},
			attachments: {},
			cycles: [],
			labels: [{ id: LABEL, name: "Ship it", color: "red" }],
			estimates: {
				[ENG]: { id: ENG_ESTIMATE, points: [{ id: ENG_TWO, value: "2" }] },
				[QA]: { id: QA_ESTIMATE, points: [{ id: QA_TWO, value: "2" }] },
			},
		};
		options.configure?.(state);
		writeFileSync(statePath, JSON.stringify(state));
	}
	writeFileSync(logPath, "");
	const ws = {
		cwd,
		dir,
		statePath,
		logPath,
		preload: fileURLToPath(new URL("./plane-mock.ts", import.meta.url)),
		env: {
			PLANE_API_KEY: "test-key",
			MOCK_PLANE_STATE: statePath,
			MOCK_PLANE_LOG: logPath,
			TTT_CONFIG_HOME: mkdtempSync(path.join(tmpdir(), "ttt-plane-personal-")),
		},
	};
	if (!options.fresh) {
		mkdirSync(dir);
		const config: Config = {
			source: { type: "plane", plane: { workspace: "test" } },
			teams: {
				eng: { id: ENG, name: "Engineering Platform" },
				qa: { id: QA, name: "Quality" },
			},
			users: {
				me: { id: ME, email: "me@example.test", displayName: "Sam" },
				peer: { id: PEER, email: "peer@example.test", displayName: "Sam" },
			},
			status_transitions: {
				todo: "Todo",
				in_progress: "In Progress",
				testing: "In Review",
				done: "Done",
				blocked: "Blocked",
			},
		};
		writeToon(ws, "config.toon", config);
		writeToon(ws, "local.toon", {
			current_user: "me",
			team: "eng",
			status_source: "remote",
			...options.local,
		});
		writeToon(ws, "cycle.toon", {
			cycleId: `team:${ENG}`,
			cycleName: "Project",
			updatedAt: "2026-01-01",
			tasks: options.cache ?? rows.map((row) => planeTask(row)),
		});
	}
	return ws;
}

export function planeTask(
	row: PlaneWorkItem,
	fields: Partial<Task> = {},
): Task {
	const state = (
		row.project_id === QA ? planeStates(QA) : planeStates(ENG)
	).find(({ id }) => id === row.state_id);
	return {
		id: row.identifier ?? "ENG-1",
		linearId: `${row.project_id}:${row.id}`,
		sourceId: `${row.project_id}:${row.id}`,
		sourceType: "plane",
		title: row.name,
		status: state?.name ?? "Todo",
		localStatus:
			state?.group === "started"
				? "in-progress"
				: state?.group === "completed"
					? "completed"
					: "pending",
		assignee: row.assignee_ids?.includes(ME) ? "me@example.test" : undefined,
		priority: 3,
		labels: [],
		...fields,
	};
}

export function writeToon(
	ws: Pick<LinearWorkspace, "dir">,
	name: string,
	value: unknown,
) {
	writeFileSync(path.join(ws.dir, name), encode(value));
}
export function readToon<T = CycleData>(
	ws: Pick<LinearWorkspace, "dir">,
	name = "cycle.toon",
): T {
	return decode(readFileSync(path.join(ws.dir, name), "utf8"), {
		strict: false,
	}) as T;
}
export function editState(
	ws: LinearWorkspace,
	update: (state: PlaneMockState) => void,
) {
	const state = JSON.parse(
		readFileSync(ws.statePath, "utf8"),
	) as PlaneMockState;
	update(state);
	writeFileSync(ws.statePath, JSON.stringify(state));
}
export async function runPlane(
	ws: ReturnType<typeof makePlaneWorkspace>,
	args: string[],
	env?: Record<string, string>,
): Promise<Omit<CliResult, "requests"> & { requests: PlaneRequest[] }> {
	const { runCli } = await import("./linear-workspace.js");
	const result = await runCli(
		ws,
		"../bin/cli.ts",
		args,
		env,
		undefined,
		ws.cwd,
	);
	return { ...result, requests: result.requests as unknown as PlaneRequest[] };
}
