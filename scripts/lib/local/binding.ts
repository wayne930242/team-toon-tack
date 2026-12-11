/**
 * The work store's binding and remote keys, set from the workspace: the
 * remote source and its targets (the team and every QA team, the repo, the
 * project, the board), and the ticket keys a bare id names. sb reads them to
 * tell a ticket from a local record and to know a project has ttt; ttt
 * writes them whenever it learns them (init, sync, migrate), and only when
 * they changed.
 */
import type { Binding, StoreInfo } from "@weihung1017/work-store";
import type { Config, LocalConfig } from "../../utils.js";
import { githubRepoOf, gitlabProjectOf } from "../adapters/registry.js";
import { refuseDuringMigration } from "../migration-marker.js";
import type { BoardStore } from "./store.js";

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

const same = (a: unknown, b: unknown) =>
	JSON.stringify(a) === JSON.stringify(b);
const collides = (prefix: string, keys: readonly string[]) =>
	keys.some((k) => k.toUpperCase() === prefix.toUpperCase());

/**
 * Write the binding and remote keys into the store when they changed,
 * creating the store when the project has none. An alias prefix equal to a
 * remote key moves to `L` first (the records keep their aliases, reachable
 * as `local:<alias>`), so a ticket id and a local alias never look alike.
 * Returns the store's info after.
 */
export async function bindStore(
	bs: BoardStore,
	want: StoreBinding,
	log: (line: string) => void = (line) => console.error(line),
): Promise<StoreInfo> {
	await refuseDuringMigration(bs.baseDir);
	let info = (await bs.info()) ?? (await bs.store.init({ root: bs.root() }));
	if (!same(info.binding, want.binding)) {
		info = await bs.store.setBinding(want.binding);
	}
	if (!same(info.remoteKeys, want.remoteKeys)) {
		if (collides(info.prefix, want.remoteKeys)) {
			const prefix = ["L", "LOC", "LOCAL"].find(
				(p) => !collides(p, want.remoteKeys),
			) as string;
			log(
				`ℹ The work store's local ids (${info.prefix}-<n>) look like ${info.prefix} tickets; new local records are numbered ${prefix}-<n>, and the old ids stay reachable as local:<id>.`,
			);
			await bs.store.setPrefix(prefix);
		}
		info = await bs.store.setRemoteKeys(want.remoteKeys);
	}
	return info;
}
