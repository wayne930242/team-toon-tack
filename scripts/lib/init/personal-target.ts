import { TttError } from "../machine/index.js";
import type { ProjectSettings } from "../project-settings.js";
import type { InitOptions } from "./types.js";

/** Explicit selectors in a shared workspace assert the target; they never override it. */
export function assertPersonalTarget(o: InitOptions, p: ProjectSettings): void {
	const { source } = p;
	if (o.source !== undefined && o.source !== source.type)
		throw new TttError(
			"refused",
			"Requested source differs from project.toon.",
		);
	const forge = source.github ?? source.gitlab;
	if (
		(o.host !== undefined && o.host !== forge?.host) ||
		(forge &&
			!o.interactive &&
			forge.host !== (source.type === "github" ? "github.com" : "gitlab.com") &&
			o.host === undefined)
	)
		throw new TttError(
			"refused",
			"Confirm the forge in project.toon with a matching --host before authentication.",
		);
	if (
		(o.repo !== undefined && o.repo !== source.github?.repo) ||
		(o.project !== undefined &&
			o.project !== (source.gitlab?.project ?? source.itsaplan?.project)) ||
		(o.baseUrl !== undefined && o.baseUrl !== source.itsaplan?.base_url)
	)
		throw new TttError(
			"refused",
			"Requested repository or project differs from project.toon.",
		);
	// Compare stable IDs (or the local board key), not editable display names.
	const team = forge || source.itsaplan ? undefined : p.teams[p.team].id;
	if (
		(o.team !== undefined && o.team !== team) ||
		(o.teamId !== undefined && (source.type !== "trello" || o.teamId !== team))
	)
		throw new TttError(
			"refused",
			"Requested team or board differs from project.toon. Use the exact team ID, Trello board ID, or local board key.",
		);
}
