import type { Config, LocalConfig, UserConfig } from "../../utils.js";
import { validatePlaneNames } from "../adapters/plane/config.js";
import {
	PROJECT_IDENTIFIER,
	UUID,
	WORKSPACE_SLUG,
} from "../adapters/plane/ids.js";
import { mapState } from "../adapters/plane/map.js";
import {
	NEED_PLANE_KEY,
	PlaneTransport,
	readPlaneKey,
} from "../adapters/plane/transport.js";
import { strict } from "../adapters/plane/urls.js";
import { PlaneAdapter } from "../adapters/plane-adapter.js";
import type { SourceUser } from "../adapters/types.js";
import { buildConfig } from "../config-builder.js";
import { PLANE_KEY } from "../credential-names.js";
import { writeDotEnv } from "../env.js";
import { legacyResult, TttError } from "../machine/index.js";
import { confirm, input, password, select } from "../machine/prompt.js";
import { registerSecret } from "../machine/redact.js";
import { validatePlaneInitFlags } from "./args.js";
import {
	selectCompletionMode,
	selectDevTestingStatus,
	selectQaPmTeams,
	selectStatusMappings,
} from "./linear-prompts.js";
import { selectLabelFilter, selectStatusSource } from "./prompts.js";
import type { InitOptions, InitPaths } from "./types.js";

function checkedNames<T>(
	{ usable, omitted }: { usable: T[]; omitted: string[] },
	kind: string,
): T[] {
	if (omitted.length)
		throw new TttError(
			"refused",
			`Plane ${kind} ${omitted[0]} has a name containing a link; rename it in Plane.`,
		);
	return usable;
}

function buildPlaneUsers(rows: SourceUser[]): Config["users"] {
	const users = new Map<string, UserConfig>();
	for (const user of rows) {
		if (!user.email) {
			console.warn(
				`Plane: skipping member ${strict(user.displayName)} without an email.`,
			);
			continue;
		}
		const base = (user.displayName || user.email.split("@")[0] || "user")
			.toLowerCase()
			.replace(/[^a-z0-9]/g, "_");
		let key = base;
		for (let n = 2; users.has(key); n++) key = `${base}_${n}`;
		users.set(key, {
			id: user.id,
			email: user.email,
			displayName: user.displayName,
		});
	}
	return Object.fromEntries(users);
}

export async function initPlane(
	options: InitOptions,
	paths: InitPaths,
): Promise<void> {
	validatePlaneInitFlags(options);
	const interactive = options.interactive && !options.json;
	let key = readPlaneKey()?.trim();
	let saveable = false;
	if (!key && interactive) {
		key = (
			await password({
				message: "Plane Cloud personal API key (PLANE_API_KEY):",
				mask: "*",
			})
		).trim();
		saveable = true;
	}
	if (!key) throw new TttError("auth", NEED_PLANE_KEY);
	registerSecret(key);
	const workspace =
		options.plane?.workspace ??
		options.workspace ??
		(interactive
			? (await input({ message: "Plane Cloud workspace slug:" })).trim()
			: undefined);
	if (!workspace || !WORKSPACE_SLUG.test(workspace))
		throw new TttError(
			"usage",
			"--workspace needs a Plane Cloud workspace slug (letters, digits, dashes).",
		);
	const configBase = { teams: {}, users: {} };
	const adapter = new PlaneAdapter(
		workspace,
		configBase,
		saveable ? new PlaneTransport(() => key) : undefined,
	);
	const principal = await adapter.principalIdentity();
	const projects = checkedNames(await adapter.listRaw("projects"), "project");
	if (!projects.length)
		throw new TttError("not_found", "No active projects at Plane.");
	for (const item of projects) {
		if (!PROJECT_IDENTIFIER.test(item.identifier) || !UUID.test(item.id))
			throw new TttError(
				"refused",
				"Plane returned an invalid project identifier or id.",
			);
	}
	const teams = Object.fromEntries(
		projects.map((project) => [
			project.identifier.toLowerCase(),
			{ id: project.id, name: project.name },
		]),
	);
	const requested = options.team?.toLowerCase();
	const picked =
		!options.plane && !requested && interactive && projects.length > 1
			? await awaitProject(projects)
			: undefined;
	const selected = options.plane
		? projects.find(({ id }) => id === options.plane?.projectId)
		: requested
			? (projects.find(
					({ identifier }) => identifier.toLowerCase() === requested,
				) ?? projects.find(({ name }) => name.toLowerCase() === requested))
			: picked
				? projects.find(({ id }) => id === picked)
				: projects[0];
	if (!selected)
		throw new TttError(
			"not_found",
			`Plane project not found. Available: ${projects.map(({ identifier }) => identifier).join(", ")}.`,
		);
	const users = buildPlaneUsers(await adapter.getUsers(selected.id));
	const email = options.user ?? principal;
	const currentUser = Object.entries(users).find(
		([, user]) => !!email && user.email.toLowerCase() === email.toLowerCase(),
	);
	if (!currentUser)
		throw new TttError(
			"not_found",
			options.user
				? "No workspace member matches --user."
				: "The token's user is not listed with an email; pass --user <email>.",
		);
	if (currentUser[1].email.toLowerCase() !== principal.toLowerCase())
		console.warn(
			"Plane: handoffs and declarations are refused until current_user is the token's user.",
		);
	const states = checkedNames(
		await adapter.listRaw("states", selected.id),
		"state",
	)
		.map(mapState)
		.sort((a, b) => a.position - b.position);
	checkedNames(await adapter.listRaw("labels", selected.id), "label");
	const labels = await adapter.getLabels(selected.id);
	const cycle =
		selected.cycle_view === false
			? null
			: await adapter.getCurrentCycle(selected.id);
	const log = options.json ? console.error : console.log;
	if (!cycle) log("No active cycle on this team.");
	const transitions =
		options.portable?.status_transitions ??
		(await selectStatusMappings(states, options));
	const otherStates = new Map<string, typeof states>();
	if (interactive && !options.portable) {
		for (const project of projects)
			if (project.id !== selected.id) {
				otherStates.set(
					project.id,
					checkedNames(await adapter.listRaw("states", project.id), "state")
						.map(mapState)
						.sort((a, b) => a.position - b.position),
				);
			}
	}
	const devTesting = options.portable
		? options.portable.dev_testing_status
		: await selectDevTestingStatus(states, options);
	const qa = options.portable
		? options.portable.qa_pm_teams
		: await selectQaPmTeams(projects, selected, otherStates, teams, options);
	const completion = options.portable
		? options.portable.completion_mode
		: await selectCompletionMode(!!qa?.length, options);
	const config: Config = {
		...buildConfig([], [], labels, states, transitions),
		source: { type: "plane", plane: { workspace } },
		teams,
		users,
		statuses: Object.fromEntries(
			states.map(({ name, type }) => [name, { name, type }]),
		),
		...(cycle
			? {
					current_cycle: {
						id: cycle.id,
						name: cycle.name,
						start_date: cycle.startDate ?? "",
						end_date: cycle.endDate ?? "",
					},
				}
			: {}),
	};
	const local: LocalConfig = {
		team: selected.identifier.toLowerCase(),
		current_user: [currentUser[0]],
		dev_testing_status: devTesting,
		qa_pm_teams: qa?.length ? qa : undefined,
		completion_mode: completion,
		labels: await selectLabelFilter(labels, options),
		status_source: options.portable
			? options.portable.status_source
			: await selectStatusSource(options, "Plane"),
		plane_trusted_hosts: paths.planeTrustedHosts,
	};
	validatePlaneNames(config, local);
	const save =
		saveable &&
		(await confirm({
			message: "Save PLANE_API_KEY in the personal .env file?",
			default: false,
		}));
	await paths.persist(config, local);
	if (save) await writeDotEnv(paths.envPath, { [PLANE_KEY]: key });
	if (options.json)
		legacyResult({
			source: "plane",
			workspace,
			project: {
				id: selected.id,
				identifier: selected.identifier,
				name: selected.name,
			},
			user: currentUser[1].email,
			signer: principal,
			cycle: config.current_cycle ?? null,
		});
	else
		log(
			`Plane: ${selected.identifier} (${selected.name}), ${currentUser[1].email}`,
		);
}

function awaitProject(
	projects: { id: string; name: string; identifier: string }[],
): Promise<string> {
	return select({
		message: "Select your Plane dev project:",
		choices: projects.map(({ id, name, identifier }) => ({
			name: `${identifier} — ${name}`,
			value: id,
		})),
	});
}
