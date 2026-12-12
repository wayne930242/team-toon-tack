/**
 * Test fixture: a temp `.ttt` directory wired to the fake It's a Plan in
 * `itsaplan-mock.ts`. Run scripts against it with `runCli` from
 * `linear-workspace.ts`; nothing here reaches a real instance.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { encode } from "@toon-format/toon";
import type { ItsaplanMockState, MockItsaplanIssue } from "./itsaplan-mock.js";
import type { LinearWorkspace } from "./linear-workspace.js";

const scriptsDir = path.join(
	path.dirname(fileURLToPath(import.meta.url)),
	"..",
);

export const ITSAPLAN_BASE_URL = "https://plan.test/api";
export const ITSAPLAN_KEY = "test-itsaplan-key";

/** Backlog 1, Todo 2, In Progress 3, In Review 4, Done 5, Canceled 6. */
export const ITSAPLAN_COLUMNS = [
	{ id: 1, name: "Backlog", stateType: "backlog", position: 0 },
	{ id: 2, name: "Todo", stateType: "unstarted", position: 1 },
	{ id: 3, name: "In Progress", stateType: "started", position: 2 },
	{ id: 4, name: "In Review", stateType: "started", position: 3 },
	{ id: 5, name: "Done", stateType: "completed", position: 4 },
	{ id: 6, name: "Canceled", stateType: "canceled", position: 5 },
];

/** A fake instance holding project acme.MKT with `issues`. */
export function itsaplanState(
	issues: MockItsaplanIssue[] = [],
): ItsaplanMockState {
	return {
		project: {
			id: 7,
			key: "MKT",
			ref: "acme.MKT",
			name: "Marketing",
			pointsEstimateEnabled: true,
			subtasksEnabled: true,
		},
		columns: ITSAPLAN_COLUMNS,
		labels: [{ id: 11, name: "Bug", color: "#ff0000" }],
		assignees: [
			{
				userId: "u-me",
				name: "Me",
				email: "me@example.com",
				username: "me",
				kind: "member",
				canAssign: true,
			},
			{
				userId: "u-bob",
				name: "Bob",
				email: "bob@example.com",
				username: "bob",
				kind: "member",
				canAssign: true,
			},
			{
				userId: "u-bot",
				name: "Helper",
				email: "helper@agents.test",
				username: "helper",
				kind: "agent",
				canAssign: true,
			},
		],
		me: "u-me",
		issues,
		links: [],
		nextId: 1000,
	};
}

/** The env a run needs to reach the fake instance at `statePath`. */
export function itsaplanEnv(
	statePath: string,
	logPath: string,
): Record<string, string> {
	return {
		ITSAPLAN_API_KEY: ITSAPLAN_KEY,
		MOCK_ITSAPLAN_STATE: statePath,
		MOCK_ITSAPLAN_LOG: logPath,
	};
}

/**
 * Build a workspace on project acme.MKT whose issues are `issues`;
 * `localIds` picks the ones also in cycle.toon (default none).
 */
export function makeItsaplanWorkspace(
	issues: MockItsaplanIssue[],
	options: {
		localIds?: string[];
		localConfig?: Record<string, unknown>;
		statuses?: Record<string, { name: string; type: string }>;
	} = {},
): LinearWorkspace {
	const dir = mkdtempSync(path.join(tmpdir(), "ttt-itsaplan-test-"));
	const statePath = path.join(dir, "mock-itsaplan.json");
	const logPath = path.join(dir, "requests.jsonl");
	writeFileSync(statePath, JSON.stringify(itsaplanState(issues)));
	writeFileSync(logPath, "");
	writeFileSync(
		path.join(dir, "config.toon"),
		encode({
			source: {
				type: "itsaplan",
				itsaplan: {
					base_url: ITSAPLAN_BASE_URL,
					project: "acme.MKT",
					key: "MKT",
					web_url: "https://plan.test",
				},
			},
			teams: { mkt: { id: "acme.MKT", name: "Marketing" } },
			users: {
				me: { id: "u-me", email: "me@example.com", displayName: "Me" },
				bob: { id: "u-bob", email: "bob@example.com", displayName: "Bob" },
			},
			labels: { bug: { id: "11", name: "Bug" } },
			statuses: options.statuses ?? {
				backlog: { name: "Backlog", type: "backlog" },
				todo: { name: "Todo", type: "unstarted" },
				in_progress: { name: "In Progress", type: "started" },
				in_review: { name: "In Review", type: "started" },
				done: { name: "Done", type: "completed" },
				canceled: { name: "Canceled", type: "canceled" },
			},
			status_transitions: {
				todo: "Todo",
				in_progress: "In Progress",
				done: "Done",
				testing: "In Review",
			},
		}),
	);
	writeFileSync(
		path.join(dir, "local.toon"),
		encode({
			current_user: "me",
			team: "mkt",
			status_source: "remote",
			completion_mode: "simple",
			...options.localConfig,
		}),
	);
	const byKey = new Map(issues.map((i) => [`MKT-${i.number}`, i]));
	const names = new Map(ITSAPLAN_COLUMNS.map((c) => [c.id, c.name]));
	writeFileSync(
		path.join(dir, "cycle.toon"),
		encode({
			cycleId: "acme.MKT",
			cycleName: "Marketing",
			updatedAt: "2026-09-01T00:00:00.000Z",
			tasks: (options.localIds ?? []).map((id) => {
				const issue = byKey.get(id) as MockItsaplanIssue;
				const status = names.get(issue.columnId) as string;
				return {
					id,
					linearId: String(issue.id),
					sourceId: String(issue.id),
					sourceType: "itsaplan",
					title: issue.title,
					status,
					localStatus:
						status === "In Progress"
							? "in-progress"
							: status === "Done"
								? "completed"
								: "pending",
					priority: 0,
					labels: [],
				};
			}),
		}),
	);
	return {
		dir,
		statePath,
		logPath,
		preload: path.join(scriptsDir, "test-support/itsaplan-mock.ts"),
		env: itsaplanEnv(statePath, logPath),
	};
}

export function readItsaplanState(statePath: string): ItsaplanMockState {
	return JSON.parse(readFileSync(statePath, "utf8"));
}
