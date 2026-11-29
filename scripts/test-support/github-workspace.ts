/**
 * Test fixture: a temp `.ttt` directory configured for GitHub, with the fake
 * `gh` (test-support/bin/gh) first on PATH answering from the forge mock.
 * Run scripts against it with `runCli` from `linear-workspace.ts`; nothing
 * here reaches a real GitHub.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { encode } from "@toon-format/toon";
import type { ForgeIssueSeed, ForgeState } from "./forge-mock.js";
import type { LinearWorkspace } from "./linear-workspace.js";

const supportDir = path.dirname(fileURLToPath(import.meta.url));

export const GITHUB_REPO = "wayne930242/skald";

export interface GitHubWorkspaceOptions {
	/** Mapped labels (source.github.labels); default none */
	labels?: { in_progress?: string; in_review?: string };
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

/** A workspace whose repo holds `issues`, keyed by number. */
export function makeGitHubWorkspace(
	issues: Record<string, ForgeIssueSeed>,
	options: GitHubWorkspaceOptions = {},
): LinearWorkspace {
	const dir = mkdtempSync(path.join(tmpdir(), "ttt-github-test-"));
	const statePath = path.join(dir, "mock-forge.json");
	const logPath = path.join(dir, "requests.jsonl");
	const login = options.login ?? "wayne930242";
	const state: ForgeState = {
		repo: GITHUB_REPO,
		login,
		labels: ["bug", "status: in progress", "status: in review"],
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
				source: {
					type: "github",
					github: {
						host: "github.com",
						repo: GITHUB_REPO,
						key: "SKALD",
						labels,
					},
				},
				teams: { skald: { id: GITHUB_REPO, name: "skald" } },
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
				cycleId: GITHUB_REPO,
				cycleName: GITHUB_REPO,
				updatedAt: "2026-11-30T00:00:00.000Z",
				tasks: (options.localIds ?? []).map((id) => ({
					id,
					linearId: id.split("-")[1],
					sourceId: id.split("-")[1],
					sourceType: "github",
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

/** The forge mock's state, for a test to change as someone at GitHub would. */
export function editForge(
	workspace: LinearWorkspace,
	edit: (state: ForgeState) => void,
): void {
	const state = JSON.parse(readFileSync(workspace.statePath, "utf8"));
	edit(state);
	writeFileSync(workspace.statePath, JSON.stringify(state));
}

/** The forge mock's state, as GitHub has it now. */
export function readForge(workspace: LinearWorkspace): ForgeState {
	return JSON.parse(readFileSync(workspace.statePath, "utf8")) as ForgeState;
}

/** The raw cycle.toon text. */
export function readCycleText(workspace: LinearWorkspace): string {
	return readFileSync(path.join(workspace.dir, "cycle.toon"), "utf8");
}
