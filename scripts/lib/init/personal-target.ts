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
	// The API key goes to base_url, which anyone who can commit project.toon
	// sets: like a custom forge host, it is confirmed before any request,
	// by the prompt or, without one, by a matching --base-url
	const plan = source.itsaplan;
	if (
		(o.baseUrl !== undefined && o.baseUrl !== plan?.base_url) ||
		(plan && !o.interactive && o.baseUrl === undefined)
	)
		throw new TttError(
			"refused",
			`Confirm the It's a Plan instance in project.toon with a matching --base-url before authentication: the API key is sent there${plan ? ` (project.toon names ${plan.base_url})` : ""}.`,
		);
	if (
		(o.repo !== undefined && o.repo !== source.github?.repo) ||
		(o.project !== undefined &&
			o.project !== (source.gitlab?.project ?? plan?.project))
	)
		throw new TttError(
			"refused",
			"Requested repository or project differs from project.toon.",
		);
	// Compare stable IDs (or the local board key), not editable display names.
	const team = forge || plan ? undefined : p.teams[p.team].id;
	if (
		(o.team !== undefined && o.team !== team) ||
		(o.teamId !== undefined && (source.type !== "trello" || o.teamId !== team))
	)
		throw new TttError(
			"refused",
			"Requested team or board differs from project.toon. Use the exact team ID, Trello board ID, or local board key.",
		);
}
