/**
 * Test fixture: a temp `.ttt` directory configured for GitHub, with the fake
 * `gh` (test-support/bin/gh) first on PATH answering from the forge mock
 * (forge-workspace.ts). Run scripts against it with `runCli` from
 * `linear-workspace.ts`; nothing here reaches a real GitHub.
 */
import type { ForgeIssueSeed } from "./forge-mock.js";
import {
	type ForgeKind,
	type ForgeWorkspaceOptions,
	makeForgeWorkspace,
} from "./forge-workspace.js";
import type { LinearWorkspace } from "./linear-workspace.js";

export {
	editForge,
	readCycleText,
	readForge,
} from "./forge-workspace.js";

export const GITHUB_REPO = "wayne930242/skald";

export type GitHubWorkspaceOptions = ForgeWorkspaceOptions;

const GITHUB: ForgeKind = {
	project: GITHUB_REPO,
	repoLabels: ["bug", "status: in progress", "status: in review"],
	state: {},
	source: (labels) => ({
		type: "github",
		github: { host: "github.com", repo: GITHUB_REPO, key: "SKALD", labels },
	}),
	teamId: GITHUB_REPO,
	sourceType: "github",
};

/** A workspace whose repo holds `issues`, keyed by number. */
export function makeGitHubWorkspace(
	issues: Record<string, ForgeIssueSeed>,
	options: GitHubWorkspaceOptions = {},
): LinearWorkspace {
	return makeForgeWorkspace(GITHUB, issues, options);
}
