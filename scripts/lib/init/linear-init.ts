/**
 * Linear initialization flow
 */

import fs from "node:fs/promises";
import { decode } from "@toon-format/toon";
import {
	type Config,
	fileExists,
	getLinearClient,
	type LocalConfig,
} from "../../utils.js";
import {
	buildConfig,
	buildLocalConfig,
	buildTeamsConfig,
	findTeamKey,
	findUserKey,
	findUserKeys,
	type LinearCycle,
	type LinearLabel,
	type LinearState,
	type LinearTeam,
	type LinearUser,
} from "../config-builder.js";
import { writeDotEnv } from "../env.js";
import { authMode, ENV_TTT_USER, prepareLinearAuth } from "../linear-auth.js";
import { exitAs } from "../machine/index.js";
import { confirm } from "../machine/prompt.js";
import { formatTodoStatus } from "../status-helpers.js";
import { showPluginInstallInstructions } from "./file-ops.js";
import {
	promptForApiKey,
	type ResolvedApiKey,
	selectCompletionMode,
	selectDevTeam,
	selectDevTestingStatus,
	selectQaPmTeams,
	selectStatusMappings,
} from "./linear-prompts.js";
import {
	selectLabelFilter,
	selectStatusSource,
	selectUsers,
} from "./prompts.js";
import type { InitOptions, InitPaths } from "./types.js";

export async function initLinear(
	options: InitOptions,
	paths: InitPaths,
): Promise<void> {
	// OAuth app (client credentials or access token) when no API key is given
	// or exported: nothing secret is written to .env, the env vars stay in the
	// shell or the caller's own env file.
	const useOAuth =
		!options.apiKey && !process.env.LINEAR_API_KEY && authMode() !== null;
	let apiKey = "";
	let envName = "LINEAR_API_KEY";
	let fromSystemEnv = true;
	let saveToEnvFile = false;
	let resolved: ResolvedApiKey | undefined;
	if (useOAuth) {
		try {
			await prepareLinearAuth();
		} catch (error) {
			console.error(`Error: ${(error as Error).message}`);
			exitAs("auth");
		}
		console.log("\n🔑 Using the Linear OAuth app from the environment.");
		console.log(
			`  Set ${ENV_TTT_USER} (or pick a user below) so "me" means a person, not the app.`,
		);
	} else {
		// Get API key (workspace-aware)
		resolved = await promptForApiKey(options);
		if (!resolved) {
			console.error("Error: LINEAR_API_KEY is required.");
			console.error("Get your API key from: https://linear.app/settings/api");
			console.error(
				"Or set LINEAR_CLIENT_ID and LINEAR_CLIENT_SECRET for a Linear OAuth app.",
			);
			exitAs("auth");
		}
		({ apiKey, envName, fromSystemEnv } = resolved);

		// Mirror into LINEAR_API_KEY so getLinearClient() picks it up regardless
		// of which env var name the user selected.
		process.env.LINEAR_API_KEY = apiKey;

		// Offer to persist to project-root .env so dotenv-aware tools (and future
		// ttt runs) can reuse it without relying on the user's shell profile.
		console.log("\n🔐 Local .env file:");
		console.log(
			`  Path: ${paths.envPath}${fromSystemEnv ? " (you already have this key in your shell — this just pins it per-project)" : ""}`,
		);
		if (options.interactive) {
			saveToEnvFile = await confirm({
				message: `Write ${envName} to ${paths.envPath}?`,
				default: true,
			});
		}
		if (saveToEnvFile) {
			await fs.mkdir(paths.baseDir, { recursive: true });
			await writeDotEnv(paths.envPath, { [envName]: apiKey });
			console.log(`  ✓ Wrote ${envName} to ${paths.envPath}`);
		}
	}

	// Create Linear client
	const client = getLinearClient();

	console.log("\n📡 Fetching data from Linear...");

	// Fetch teams
	const teamsData = await client.teams();
	const teams = teamsData.nodes as LinearTeam[];

	if (teams.length === 0) {
		console.error("Error: No teams found in your Linear workspace.");
		exitAs("not_found");
	}

	// Select dev team (single selection)
	const devTeam = options.portable
		? teams.find(
				(t) => t.id === options.portable?.teams[options.portable.team].id,
			)
		: await selectDevTeam(teams, options);
	if (!devTeam)
		throw new Error(
			"The confirmed Linear team is not accessible with these credentials.",
		);
	console.log(`  Dev Team: ${devTeam.name}`);

	// Fetch data from ALL teams (not just primary) to support cross-team operations
	console.log(`  Fetching data from ${teams.length} teams...`);

	// Collect users from all teams, but labels only from primary team
	// States are stored per-team for status mapping selection
	const allUsers: LinearUser[] = [];
	const allLabels: LinearLabel[] = [];
	const allStates: LinearState[] = [];
	const teamStatesMap = new Map<string, LinearState[]>(); // team.id -> states
	const seenUserIds = new Set<string>();
	const seenLabelIds = new Set<string>();
	const seenStateIds = new Set<string>();

	for (const team of teams) {
		try {
			const teamData = await client.team(team.id);
			const members = await teamData.members();
			for (const user of members.nodes as LinearUser[]) {
				if (!seenUserIds.has(user.id)) {
					seenUserIds.add(user.id);
					allUsers.push(user);
				}
			}

			// Labels: only from dev team
			if (team.id === devTeam.id) {
				const labelsData = await client.issueLabels({
					filter: { team: { id: { eq: team.id } } },
				});
				for (const label of labelsData.nodes as LinearLabel[]) {
					if (!seenLabelIds.has(label.id)) {
						seenLabelIds.add(label.id);
						allLabels.push(label);
					}
				}
			}

			// States: store per-team and also collect all
			const statesData = await client.workflowStates({
				filter: { team: { id: { eq: team.id } } },
			});
			const teamStates: LinearState[] = [];
			for (const state of statesData.nodes as LinearState[]) {
				teamStates.push(state);
				if (!seenStateIds.has(state.id)) {
					seenStateIds.add(state.id);
					allStates.push(state);
				}
			}
			teamStatesMap.set(team.id, teamStates);
		} catch {
			console.warn(
				`  ⚠ Could not fetch data for team ${team.name}, skipping...`,
			);
		}
	}

	const users = allUsers;
	const labels = allLabels;
	const states = allStates;

	// Get team-specific states for status mapping
	const devTeamStates = teamStatesMap.get(devTeam.id) || [];

	console.log(`  Users: ${users.length}`);
	console.log(`  Labels: ${labels.length} (from ${devTeam.name})`);
	console.log(`  Workflow states: ${states.length}`);

	// Get cycle from dev team (for current work tracking)
	const selectedTeam = await client.team(devTeam.id);
	const currentCycle = (await selectedTeam.activeCycle) as LinearCycle | null;

	// User selections (multi-select or skip)
	const selectedUsers = await selectUsers(users, options);
	const defaultLabel = options.portable
		? undefined
		: await selectLabelFilter(labels, options);
	const statusSource = options.portable
		? (options.portable.status_source ?? "remote")
		: await selectStatusSource(options);

	// Status transitions for dev team (todo, in_progress, done, blocked)
	const statusTransitions =
		options.portable?.status_transitions ??
		(await selectStatusMappings(devTeamStates, options));

	// Dev team testing status (for strict_review mode)
	const devTestingStatus = options.portable
		? options.portable.dev_testing_status
		: await selectDevTestingStatus(devTeamStates, options);

	// Build preliminary teams config for selectQaPmTeams
	const teamsConfig = buildTeamsConfig(teams);

	// QA/PM teams selection (multiple, each with its own testing status)
	const qaPmTeams = options.portable
		? (options.portable.qa_pm_teams ?? [])
		: await selectQaPmTeams(
				teams,
				devTeam,
				teamStatesMap,
				teamsConfig,
				options,
			);

	// Completion mode selection
	const completionMode = options.portable
		? (options.portable.completion_mode ?? "simple")
		: await selectCompletionMode(qaPmTeams.length > 0, options);

	// Build config
	const config = buildConfig(
		teams,
		users,
		labels,
		states,
		statusTransitions,
		currentCycle ?? undefined,
	);

	// Add source config for Linear
	config.source = { type: "linear" };

	// Find keys
	const currentUserKeys =
		selectedUsers.length === 0
			? []
			: selectedUsers.length === 1
				? [findUserKey(config.users, selectedUsers[0].id)]
				: findUserKeys(
						config.users,
						selectedUsers.map((u) => u.id),
					);
	// Store as string for single user (backward compat), string[] for multi/none
	const currentUserValue: string | string[] =
		currentUserKeys.length === 1 ? currentUserKeys[0] : currentUserKeys;
	const devTeamKey = findTeamKey(config.teams, devTeam.id);

	const localConfig = buildLocalConfig(
		currentUserValue,
		devTeamKey,
		devTestingStatus,
		qaPmTeams,
		completionMode,
		defaultLabel,
		undefined, // excludeLabels
		statusSource,
		envName,
	);

	// Write config files
	console.log("\n📝 Writing configuration files...");
	await fs.mkdir(paths.baseDir, { recursive: true });

	// Check for existing config
	const configExists = await fileExists(paths.configPath);
	const localExists = await fileExists(paths.localPath);

	// Merge with existing config if exists
	if (configExists && !options.force) {
		try {
			const existingContent = await fs.readFile(paths.configPath, "utf-8");
			const existingConfig = decode(existingContent, {
				strict: false,
			}) as unknown as Config;

			if (existingConfig.cycle_history) {
				config.cycle_history = existingConfig.cycle_history;
			}
			if (!currentCycle && existingConfig.current_cycle) {
				config.current_cycle = existingConfig.current_cycle;
			}
			if (existingConfig.priority_order) {
				config.priority_order = existingConfig.priority_order;
			}
		} catch {
			// Ignore merge errors
		}
	}

	// Merge local config
	if (localExists && !options.force) {
		try {
			const existingContent = await fs.readFile(paths.localPath, "utf-8");
			const existingLocal = decode(existingContent, {
				strict: false,
			}) as unknown as LocalConfig;

			if (!options.interactive) {
				if (existingLocal.current_user)
					localConfig.current_user = existingLocal.current_user;
				if (existingLocal.team) localConfig.team = existingLocal.team;
				if (existingLocal.dev_testing_status)
					localConfig.dev_testing_status = existingLocal.dev_testing_status;
				if (existingLocal.qa_pm_teams)
					localConfig.qa_pm_teams = existingLocal.qa_pm_teams;
				if (existingLocal.completion_mode)
					localConfig.completion_mode = existingLocal.completion_mode;
				if (existingLocal.labels) localConfig.labels = existingLocal.labels;
				if (existingLocal.exclude_labels)
					localConfig.exclude_labels = existingLocal.exclude_labels;
				if (existingLocal.status_source)
					localConfig.status_source = existingLocal.status_source;
				if (existingLocal.linear_api_key_env)
					localConfig.linear_api_key_env = existingLocal.linear_api_key_env;
			}
		} catch {
			// Ignore merge errors
		}
	}

	await paths.persist(config, localConfig);

	// Summary
	console.log("\n✅ Initialization complete!\n");
	console.log("Configuration summary:");
	if (useOAuth) {
		console.log(
			"  Auth: Linear OAuth app (LINEAR_CLIENT_ID / LINEAR_ACCESS_TOKEN)",
		);
	} else if (resolved?.organizationName) {
		console.log(`  Workspace: ${resolved.organizationName} (via ${envName})`);
	} else {
		console.log(`  API key env: ${envName}`);
	}
	console.log(`  Dev Team: ${devTeam.name}`);
	if (selectedUsers.length === 0) {
		console.log("  Users: (all team members)");
	} else {
		const userNames = selectedUsers
			.map((u) => `${u.displayName || u.name} (${u.email})`)
			.join(", ");
		console.log(`  User${selectedUsers.length > 1 ? "s" : ""}: ${userNames}`);
	}
	console.log(
		`  Label filters: ${defaultLabel && defaultLabel.length > 0 ? defaultLabel.join(", ") : "(none)"}`,
	);
	console.log(
		`  Status source: ${statusSource === "local" ? "local (use 'sync --update' to push)" : "remote (immediate sync)"}`,
	);
	console.log(`  Completion mode: ${completionMode}`);
	if (devTestingStatus) {
		console.log(`  Dev testing status: ${devTestingStatus}`);
	}
	if (qaPmTeams.length > 0) {
		console.log(`  QA/PM teams:`);
		for (const qaPmTeam of qaPmTeams) {
			console.log(`    - ${qaPmTeam.team}: ${qaPmTeam.testing_status}`);
		}
	}
	console.log(`  (Use 'ttt config filters' to set excluded labels/users)`);
	if (currentCycle) {
		console.log(
			`  Cycle: ${currentCycle.name || `Cycle #${currentCycle.number}`}`,
		);
	}
	console.log(`  Status mappings:`);
	console.log(`    Todo: ${formatTodoStatus(statusTransitions.todo)}`);
	console.log(`    In Progress: ${statusTransitions.in_progress}`);
	console.log(`    Done: ${statusTransitions.done}`);
	if (statusTransitions.blocked) {
		console.log(`    Blocked: ${statusTransitions.blocked}`);
	}

	console.log("\nNext steps:");
	const needsShellExport = !useOAuth && !saveToEnvFile && !fromSystemEnv;
	if (needsShellExport) {
		const maskedKey = `${apiKey.slice(0, 12)}...${"*".repeat(8)}`;
		console.log(`  1. Set ${envName} in your shell profile:`);
		console.log(`     export ${envName}="${maskedKey}"`);
		console.log("  2. Run sync: ttt sync");
		console.log("  3. Claim a ticket: ttt claim");
	} else {
		console.log("  1. Run sync: ttt sync");
		console.log("  2. Claim a ticket: ttt claim");
	}

	// Show Claude Code plugin installation instructions at the end
	showPluginInstallInstructions();
}
