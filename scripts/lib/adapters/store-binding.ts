/**
 * What a workspace binds the work store to: the remote source and its
 * targets (the team and every QA team, the repo, the project, the board),
 * and the ticket keys a bare id names. A provider rule, so it lives beside
 * the adapters; lib/local/binding.ts writes it into the store.
 */
import type { Binding } from "@weihung1017/work-store";
import type { Config, LocalConfig } from "../../utils.js";
import { githubRepoOf, gitlabProjectOf } from "./registry.js";

export interface StoreBinding {
	binding?: Binding;
	remoteKeys: string[];
}

/**
 * What the workspace binds the store to. A Linear workspace's team keys
 * come from Linear (`linearKeys`, the team's first, then its QA teams');
 * without them nothing is known and undefined is returned.
 */
export function bindingFor(
	config: Config,
	localConfig: Pick<LocalConfig, "team" | "qa_pm_teams">,
	linearKeys?: string[],
): StoreBinding | undefined {
	const type = config.source?.type ?? "linear";
	if (type === "local") return { remoteKeys: [] };
	if (type === "linear") {
		if (!linearKeys?.length) return undefined;
		const keys = [...new Set(linearKeys)];
		return { binding: { source: "linear", targets: keys }, remoteKeys: keys };
	}
	if (type === "github") {
		const repo = githubRepoOf(config);
		return {
			binding: { source: "github", targets: [repo.project] },
			remoteKeys: [repo.key],
		};
	}
	if (type === "gitlab") {
		const project = gitlabProjectOf(config);
		return {
			binding: {
				source: "gitlab",
				targets: [`${project.host}/${project.project}`],
			},
			remoteKeys: [project.key],
		};
	}
	// Trello: the board, and any QA board; its card ids carry no key
	const teams = [
		localConfig.team,
		...(localConfig.qa_pm_teams ?? []).map((q) => q.team),
	]
		.map((k) => (k ? config.teams[k]?.id : undefined))
		.filter((id): id is string => !!id);
	return teams.length
		? {
				binding: { source: "trello", targets: [...new Set(teams)] },
				remoteKeys: [],
			}
		: undefined;
}
