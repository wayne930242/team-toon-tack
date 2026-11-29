/**
 * Test fixture: a temp `.ttt` directory configured for one forge (GitHub,
 * GitLab), with the fake CLIs (test-support/bin/gh, bin/glab) first on PATH
 * answering from the forge mock. Run scripts against it with `runCli` from
 * `linear-workspace.ts`; nothing here reaches a real forge.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { encode } from "@toon-format/toon";
import type { ForgeIssueSeed, ForgeState } from "./forge-mock.js";
import type { LinearWorkspace } from "./linear-workspace.js";

const supportDir = path.dirname(fileURLToPath(import.meta.url));

/** Mapped labels of a workspace's config (source.<provider>.labels). */
export interface ForgeLabelMap {
	in_progress?: string;
	in_review?: string;
	canceled?: string;
}

export interface ForgeWorkspaceOptions {
	/** Mapped labels; default none */
	labels?: ForgeLabelMap;
	/** Ids (SKALD-n) that also sit in cycle.toon; default none */
	localIds?: string[];
	/** cycle.toon's status and localStatus of some of `localIds` */
	cached?: Record<string, { status?: string; localStatus?: string }>;
	/** The logged-in login; default wayne930242 */
	login?: string;
	/** Extra state: assignable users, repo labels */
	state?: Partial<ForgeState>;
	/** Skip config.toon and local.toon (for init) */
	bare?: boolean;
}

/** What one forge's workspaces differ in. */
export interface ForgeKind {
	/** The repo or project path */
	project: string;
	/** The repo's labels unless a test names others */
	repoLabels: string[];
	/** State fields of this forge (GitLab: provider, project id) */
	state: Partial<ForgeState>;
	/** config.toon's `source` with `labels` mapped */
	source(labels: ForgeLabelMap): unknown;
	/** config.toon's team id */
	teamId: string;
	/** cycle.toon's sourceType */
	sourceType: string;
}

/** A workspace whose forge holds `issues`, keyed by number. */
export function makeForgeWorkspace(
	kind: ForgeKind,
	issues: Record<string, ForgeIssueSeed>,
	options: ForgeWorkspaceOptions = {},
): LinearWorkspace {
	const dir = mkdtempSync(path.join(tmpdir(), "ttt-forge-test-"));
	const statePath = path.join(dir, "mock-forge.json");
	const logPath = path.join(dir, "requests.jsonl");
	const login = options.login ?? "wayne930242";
	const state: ForgeState = {
		repo: kind.project,
		login,
		labels: kind.repoLabels,
		...kind.state,
		...options.state,
		issues,
	};
	writeFileSync(statePath, JSON.stringify(state));
	writeFileSync(logPath, "");
	if (!options.bare) {
		const labels = options.labels ?? {};
		writeFileSync(
			path.join(dir, "config.toon"),
			encode({
				source: kind.source(labels),
				teams: { skald: { id: kind.teamId, name: "skald" } },
				labels: Object.fromEntries(
					(state.labels ?? []).map((name, i) => [
						name.toLowerCase().replace(/[^a-z0-9]/g, "_"),
						{ id: String(500 + i), name, color: "#ededed" },
					]),
				),
				users: {
					[login]: { id: "1", login, email: "", displayName: login },
				},
				status_transitions: {
					todo: "Open",
					in_progress: labels.in_progress ?? "",
					done: "Closed",
					...(labels.in_review ? { testing: labels.in_review } : {}),
				},
			}),
		);
		writeFileSync(
			path.join(dir, "local.toon"),
			encode({ current_user: login, team: "skald", status_source: "remote" }),
		);
		writeFileSync(
			path.join(dir, "cycle.toon"),
			encode({
				cycleId: kind.project,
				cycleName: kind.project,
				updatedAt: "2026-11-30T00:00:00.000Z",
				tasks: (options.localIds ?? []).map((id) => ({
					id,
					linearId: id.split("-")[1],
					sourceId: id.split("-")[1],
					sourceType: kind.sourceType,
					title: `Cached ${id}`,
					status: options.cached?.[id]?.status ?? "Open",
					localStatus: options.cached?.[id]?.localStatus ?? "pending",
					priority: 0,
					labels: [],
				})),
			}),
		);
	}
	return {
		dir,
		statePath,
		logPath,
		preload: path.join(supportDir, "forge-preload.ts"),
		env: {
			PATH: `${path.join(supportDir, "bin")}${path.delimiter}${process.env.PATH ?? ""}`,
			MOCK_FORGE_STATE: statePath,
			MOCK_FORGE_LOG: logPath,
		},
	};
}

/** The forge mock's state, for a test to change as someone at the forge would. */
export function editForge(
	workspace: LinearWorkspace,
	edit: (state: ForgeState) => void,
): void {
	const state = JSON.parse(readFileSync(workspace.statePath, "utf8"));
	edit(state);
	writeFileSync(workspace.statePath, JSON.stringify(state));
}

/** The forge mock's state, as the forge has it now. */
export function readForge(workspace: LinearWorkspace): ForgeState {
	return JSON.parse(readFileSync(workspace.statePath, "utf8")) as ForgeState;
}

/** The raw cycle.toon text. */
export function readCycleText(workspace: LinearWorkspace): string {
	return readFileSync(path.join(workspace.dir, "cycle.toon"), "utf8");
}
