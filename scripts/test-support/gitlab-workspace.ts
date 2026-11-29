/**
 * Test fixture: a temp `.ttt` directory configured for GitLab, with the
 * fake `glab` (test-support/bin/glab) first on PATH answering from the
 * forge mock's GitLab routes (gitlab-mock.ts). The project sits in a
 * nested group, so every request names it URL-encoded. Run scripts against
 * it with `runCli` from `linear-workspace.ts`; nothing here reaches a real
 * GitLab.
 */
import type { ForgeIssueSeed } from "./forge-mock.js";
import {
	type ForgeWorkspaceOptions,
	makeForgeWorkspace,
} from "./forge-workspace.js";
import type { LinearWorkspace } from "./linear-workspace.js";

export const GITLAB_PROJECT = "wayne930242/games/skald";
export const GITLAB_PROJECT_ID = 4242;
export const CANCELED = "status: canceled";

export interface GitLabWorkspaceOptions extends ForgeWorkspaceOptions {
	/**
	 * source.gitlab.multi_assignee, and whether the mock keeps several
	 * assignees (state.multiAssignee overrides the latter); default true
	 */
	multiAssignee?: boolean;
}

/** A workspace whose GitLab project holds `issues`, keyed by IID. */
export function makeGitLabWorkspace(
	issues: Record<string, ForgeIssueSeed>,
	options: GitLabWorkspaceOptions = {},
): LinearWorkspace {
	const multi = options.multiAssignee ?? true;
	return makeForgeWorkspace(
		{
			project: GITLAB_PROJECT,
			repoLabels: ["bug", "status: in progress", "status: in review", CANCELED],
			state: {
				provider: "gitlab",
				projectId: GITLAB_PROJECT_ID,
				multiAssignee: multi,
			},
			source: (labels) => ({
				type: "gitlab",
				gitlab: {
					host: "gitlab.com",
					project: GITLAB_PROJECT,
					key: "SKALD",
					labels,
					multi_assignee: multi,
				},
			}),
			teamId: String(GITLAB_PROJECT_ID),
			sourceType: "gitlab",
		},
		issues,
		options,
	);
}
