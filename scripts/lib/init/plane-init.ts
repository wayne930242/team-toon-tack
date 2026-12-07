import type { LocalConfig, StatusTransitions } from "../../utils.js";
import type { SourceStatus } from "../adapters/types.js";
import { buildConfig, getDefaultStatusTransitions } from "../config-builder.js";
import { TttError } from "../machine/index.js";
import { input, select } from "../machine/prompt.js";
import { PlaneReader, selectPlaneProject } from "../plane/adapter.js";
import { planeHttp } from "../plane/credentials.js";
import { type PlaneConfig, planeScope } from "../plane/http.js";
import type { InitOptions, InitPaths } from "./types.js";

/** Backlog and unstarted are both eligible for an explicit Plane claim. */
function planeTransitions(states: SourceStatus[]): StatusTransitions {
	const ordered = [...states].sort(
		(a, b) => (a.position ?? 0) - (b.position ?? 0),
	);
	const defaults = getDefaultStatusTransitions(
		ordered.map((s) => ({ ...s, type: s.type ?? "" })),
	);
	const todo = ordered
		.filter((s) => s.type === "backlog" || s.type === "unstarted")
		.map((s) => s.name);
	if (
		!todo.length ||
		!ordered.some((s) => s.type === "started") ||
		!ordered.some((s) => s.type === "completed")
	)
		throw new TttError(
			"refused",
			"Plane project needs backlog or unstarted, started, and completed states.",
		);
	return { ...defaults, todo: todo.length > 1 ? todo : todo[0] };
}

export async function initPlane(
	options: InitOptions,
	paths: InitPaths,
): Promise<void> {
	if (
		[
			options.apiKey,
			options.trelloApiKey,
			options.trelloToken,
			options.auth,
			options.tokenEnv,
			options.user,
			options.team,
			options.host,
			options.repo,
			options.appSlug,
			options.key,
			options.inProgressLabel,
			options.inReviewLabel,
			options.canceledLabel,
		].some((value) => value !== undefined)
	)
		throw new TttError(
			"usage",
			"Plane init uses PLANE_API_KEY and its owner; give only the Plane target and optional label filters.",
		);
	const workspace =
		options.workspace ??
		(options.interactive
			? await input({ message: "Plane workspace slug:" })
			: undefined);
	if (!workspace)
		throw new TttError("usage", "Plane requires --workspace <slug>.");
	if (!options.project && !options.interactive)
		throw new TttError("usage", "Plane requires --project <key or UUID>.");
	const scope = planeScope(workspace, options.baseUrl);
	const reader = new PlaneReader(planeHttp(scope));
	const viewer = await reader.getViewer();
	if (viewer.isBot)
		throw new TttError("auth", "Plane init requires a human PAT owner.");
	const projects = await reader.getTeams();
	if (!projects.length)
		throw new TttError(
			"not_found",
			"No accessible Plane projects in this workspace.",
		);
	const selector =
		options.project ??
		(await select({
			message: "Plane project:",
			choices: projects.map((p) => ({
				name: `${p.name} (${p.key})`,
				value: p.id,
			})),
		}));
	const project = selectPlaneProject(projects, selector);
	const [users, labels, statuses] = await Promise.all([
		reader.getUsers(project.id),
		reader.getLabels(project.id),
		reader.getStatuses(project.id),
	]);
	if (!users.some((u) => u.id === viewer.id && !u.isBot))
		throw new TttError(
			"auth",
			"Plane PAT owner is not an active project member.",
		);
	if (
		options.labels?.some((name) => !labels.some((label) => label.name === name))
	)
		throw new TttError("usage", "Unknown Plane project label in --labels.");
	const plane: PlaneConfig = {
		...scope,
		project_id: project.id,
		key: project.key,
		actor_id: viewer.id,
	};
	const config = buildConfig(
		[],
		[],
		labels,
		statuses.map((s) => ({ ...s, type: s.type ?? "" })),
		planeTransitions(statuses),
	);
	const team = project.key.toLowerCase();
	config.source = { type: "plane", plane };
	config.teams = { [team]: { id: project.id, name: project.name } };
	config.users = Object.fromEntries(
		users.map((u) => [
			u.id,
			{ id: u.id, displayName: u.displayName, email: u.email ?? "" },
		]),
	);
	const local: LocalConfig = {
		team,
		current_user: viewer.id,
		labels: options.labels,
		status_source: "remote",
	};
	await paths.persist(config, local);
}
