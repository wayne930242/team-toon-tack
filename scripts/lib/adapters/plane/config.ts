import type { Config, LocalConfig } from "../../../utils.js";
import { TttError } from "../../machine/index.js";
import { WORKSPACE_SLUG } from "./ids.js";
import { hasNonBareUrl, unusableName, urlPolicy } from "./urls.js";

export const isPlaneWorkspace = (config: Pick<Config, "source">) =>
	config.source?.type === "plane";

export const NEED_WORKSPACE =
	"source.plane.workspace is not set in config.toon: run 'ttt init --source plane --workspace <slug>'.";
export function planeWorkspaceOf(config: Pick<Config, "source">): string {
	const workspace = config.source?.plane?.workspace;
	if (!workspace)
		throw new TttError("internal", NEED_WORKSPACE, {
			field: "source.plane.workspace",
		});
	if (!WORKSPACE_SLUG.test(workspace))
		throw new TttError("usage", "invalid config: source.plane.workspace");
	return workspace;
}

function checkName(value: unknown, field: string): void {
	if (value !== undefined && (typeof value !== "string" || unusableName(value)))
		throw new TttError("usage", `invalid config: ${field}`);
}

export function validatePlaneNames(config: Config, local?: LocalConfig): void {
	if (!isPlaneWorkspace(config)) return;
	planeWorkspaceOf(config);
	for (const [i, [key, status]] of Object.entries(
		config.statuses ?? {},
	).entries()) {
		checkName(key, `statuses[${i}] key`);
		checkName(status.name, `statuses[${i}].name`);
	}
	for (const key of [
		"todo",
		"in_progress",
		"done",
		"testing",
		"blocked",
	] as const) {
		const value = config.status_transitions?.[key];
		for (const name of Array.isArray(value) && key === "todo" ? value : [value])
			checkName(name, `status_transitions.${key}`);
	}
	for (const [i, label] of Object.values(config.labels ?? {}).entries())
		checkName(label.name, `labels[${i}].name`);
	for (const [i, team] of Object.values(config.teams ?? {}).entries())
		checkName(team.name, `teams[${i}].name`);
	if (local) {
		checkName(local.team, "team");
		checkName(local.dev_testing_status, "dev_testing_status");
		for (const [i, item] of (local.qa_pm_teams ?? []).entries())
			checkName(item.testing_status, `qa_pm_teams[${i}].testing_status`);
		for (const field of ["labels", "exclude_labels"] as const) {
			const list = local[field];
			if (list !== undefined && !Array.isArray(list))
				throw new TttError("usage", `invalid config: ${field}`);
			for (const [i, value] of (list ?? []).entries())
				checkName(value, `${field}[${i}]`);
		}
		urlPolicy(local.plane_trusted_hosts);
	}
}

/** Only portable fields are passed here; never include personal labels or filters. */
export function assertPortablePlaneText(
	value: unknown,
	field = "project",
): void {
	if (typeof value === "string") {
		if (hasNonBareUrl(value))
			throw new TttError(
				"refused",
				`Refusing to share a Plane link in ${field}.`,
			);
	} else if (value && typeof value === "object") {
		for (const [i, [key, inner]] of Object.entries(value).entries()) {
			if (hasNonBareUrl(key))
				throw new TttError(
					"refused",
					`Refusing to share a Plane link in ${field}[${i}] key.`,
				);
			assertPortablePlaneText(
				inner,
				`${field}.${/^[\w-]+$/.test(key) ? key : `[${i}]`}`,
			);
		}
	}
}
