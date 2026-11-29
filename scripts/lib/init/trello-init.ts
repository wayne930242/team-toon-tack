/**
 * Trello initialization flow
 */

import fs from "node:fs/promises";
import { checkbox, confirm, select } from "@inquirer/prompts";
import { encode } from "@toon-format/toon";
import type {
	CompletionMode,
	Config,
	LocalConfig,
	SourceConfig,
	StatusTransitions,
} from "../../utils.js";
import type { LinearLabel } from "../config-builder.js";
import { writeDotEnv } from "../env.js";
import { formatTodoStatus } from "../status-helpers.js";
import { TrelloClient } from "../trello.js";
import { updateGitignore, writeConfigFile } from "./file-ops.js";
import { selectLabelFilter, selectStatusSource } from "./prompts.js";
import { promptForTrelloCredentials } from "./trello-prompts.js";
import type { InitOptions, InitPaths } from "./types.js";

export async function initTrello(
	options: InitOptions,
	paths: InitPaths,
): Promise<void> {
	const credentials = await promptForTrelloCredentials(options);
	if (!credentials) {
		const missing = [
			!(options.trelloApiKey || process.env.TRELLO_API_KEY) &&
				"--trello-key <key> (or TRELLO_API_KEY)",
			!(options.trelloToken || process.env.TRELLO_TOKEN) &&
				"--trello-token <token> (or TRELLO_TOKEN)",
		].filter(Boolean);
		console.error(
			`Error: Trello API key and token are required. Missing: ${missing.join(", ") || "a key and token Trello accepts"}.`,
		);
		console.error("Get your API key from: https://trello.com/power-ups/admin");
		process.exit(1);
	}

	// Mirror into process.env so downstream code sees a consistent view
	process.env.TRELLO_API_KEY = credentials.apiKey;
	process.env.TRELLO_TOKEN = credentials.token;

	// Offer to persist to .ttt/.env
	console.log("\n🔐 Local .env file:");
	console.log(
		`  Path: ${paths.envPath}${credentials.fromSystemEnv ? " (pins a project-local copy of your shell env)" : ""}`,
	);
	let saveToEnvFile = false;
	if (options.interactive) {
		saveToEnvFile = await confirm({
			message: `Write TRELLO_API_KEY / TRELLO_TOKEN to ${paths.envPath}?`,
			default: true,
		});
	}
	if (saveToEnvFile) {
		await fs.mkdir(paths.baseDir, { recursive: true });
		await writeDotEnv(paths.envPath, {
			TRELLO_API_KEY: credentials.apiKey,
			TRELLO_TOKEN: credentials.token,
		});
		console.log(`  ✓ Wrote TRELLO_API_KEY / TRELLO_TOKEN to ${paths.envPath}`);
	}

	const client = new TrelloClient(credentials.apiKey, credentials.token);

	console.log("\n📡 Fetching data from Trello...");

	// Fetch boards (equivalent to teams)
	const boards = await client.getBoards();

	if (boards.length === 0) {
		console.error("Error: No boards found in your Trello account.");
		process.exit(1);
	}

	// Select board (dev team)
	let selectedBoard = boards[0];
	if (options.team) {
		const found = boards.find(
			(b) => b.name.toLowerCase() === options.team?.toLowerCase(),
		);
		if (found) selectedBoard = found;
	} else if (options.interactive && boards.length > 1) {
		console.log("\n📋 Board Selection:");
		const boardId = await select({
			message: "Select your board:",
			choices: boards.map((b) => ({ name: b.name, value: b.id })),
		});
		selectedBoard = boards.find((b) => b.id === boardId) || boards[0];
	}
	console.log(`  Board: ${selectedBoard.name}`);

	// Fetch lists (statuses), labels, and members
	const [lists, labels, members] = await Promise.all([
		client.getBoardLists(selectedBoard.id),
		client.getBoardLabels(selectedBoard.id),
		client.getBoardMembers(selectedBoard.id),
	]);

	console.log(`  Lists: ${lists.length}`);
	console.log(`  Labels: ${labels.filter((l) => l.name).length}`);
	console.log(`  Members: ${members.length}`);

	// Select user(s) - multi-select or skip
	let selectedMembers: typeof members = [];
	if (options.user) {
		const found = members.find(
			(m) =>
				m.username.toLowerCase() === options.user?.toLowerCase() ||
				m.fullName.toLowerCase() === options.user?.toLowerCase(),
		);
		selectedMembers = found ? [found] : [members[0]];
	} else if (options.interactive && members.length > 0) {
		const memberIds = await checkbox({
			message:
				"Select team member(s) to track (space to select, enter to confirm, skip for all):",
			choices: members.map((m) => ({
				name: `${m.fullName} (@${m.username})`,
				value: m.id,
			})),
		});
		if (memberIds.length === 0) {
			console.log("  ℹ No users selected — will sync all team members' tasks.");
		} else {
			selectedMembers = members.filter((m) => memberIds.includes(m.id));
		}
	} else {
		selectedMembers = [members[0]];
	}

	// Select status mappings (lists)
	const listChoices = lists.map((l) => ({ name: l.name, value: l.name }));
	let statusTransitions: StatusTransitions;

	if (options.interactive && lists.length > 0) {
		console.log("\n📊 Configure status mappings (lists):");

		// Smart defaults for checkbox - pre-check matching lists
		const todoPattern = /todo|backlog|to do|proposed/i;
		const inProgressPattern = /progress|doing|working|active/i;
		const donePattern = /done|complete|finished|closed/i;

		const defaultInProgress =
			lists.find((l) => inProgressPattern.test(l.name))?.name || lists[1]?.name;
		const defaultDone =
			lists.find((l) => donePattern.test(l.name))?.name ||
			lists[lists.length - 1]?.name;

		// Todo uses checkbox for multi-select
		const todoChoices = lists.map((l) => ({
			name: l.name,
			value: l.name,
			checked: todoPattern.test(l.name),
		}));

		const todo = await checkbox({
			message: 'Select list(s) for "Todo" (pending tasks - multi-select):',
			choices: todoChoices,
			required: true,
		});

		const in_progress = await select({
			message: 'Select list for "In Progress":',
			choices: listChoices,
			default: defaultInProgress,
		});

		const done = await select({
			message: 'Select list for "Done":',
			choices: listChoices,
			default: defaultDone,
		});

		statusTransitions = {
			todo: todo.length === 1 ? todo[0] : todo,
			in_progress: in_progress || lists[1]?.name || "In Progress",
			done: done || lists[lists.length - 1]?.name || "Done",
		};
	} else {
		// Auto-detect from list names
		statusTransitions = {
			todo:
				lists.find((l) => /todo|backlog|to do/i.test(l.name))?.name ||
				lists[0]?.name ||
				"Todo",
			in_progress:
				lists.find((l) => /progress|doing|working/i.test(l.name))?.name ||
				lists[1]?.name ||
				"In Progress",
			done:
				lists.find((l) => /done|complete|finished/i.test(l.name))?.name ||
				lists[lists.length - 1]?.name ||
				"Done",
		};
	}

	// Select label filter
	const validLabels = labels.filter((l) => l.name);
	const defaultLabel = await selectLabelFilter(
		validLabels.map(
			(l) =>
				({
					id: l.id,
					name: l.name,
					color: l.color ?? undefined,
				}) as LinearLabel,
		),
		options,
	);

	// Status source
	const statusSource = await selectStatusSource(options);

	// Completion mode (simplified for Trello - no QA/PM teams)
	const completionMode: CompletionMode = "simple";

	// Build config
	const teamsConfig: Record<string, { id: string; name: string }> = {};
	const teamKey = selectedBoard.name.toLowerCase().replace(/[^a-z0-9]/g, "_");
	teamsConfig[teamKey] = { id: selectedBoard.id, name: selectedBoard.name };

	const usersConfig: Record<
		string,
		{ id: string; email: string; displayName: string }
	> = {};
	for (const member of members) {
		const userKey = member.username.toLowerCase().replace(/[^a-z0-9]/g, "_");
		usersConfig[userKey] = {
			id: member.id,
			email: "", // Trello doesn't expose email
			displayName: member.fullName || member.username,
		};
	}

	const labelsConfig: Record<
		string,
		{ id: string; name: string; color?: string }
	> = {};
	for (const label of validLabels) {
		const labelKey = label.name.toLowerCase().replace(/[^a-z0-9]/g, "_");
		labelsConfig[labelKey] = {
			id: label.id,
			name: label.name,
			color: label.color ?? undefined,
		};
	}

	const statusesConfig: Record<string, { name: string; type: string }> = {};
	for (const list of lists) {
		const statusKey = list.name.toLowerCase().replace(/[^a-z0-9]/g, "_");
		statusesConfig[statusKey] = { name: list.name, type: "list" };
	}

	const sourceConfig: SourceConfig = {
		type: "trello",
		trello: {
			// Don't store credentials in config for security
			// They should be in environment variables
		},
	};

	const config: Config = {
		source: sourceConfig,
		teams: teamsConfig,
		users: usersConfig,
		labels: labelsConfig,
		statuses: statusesConfig,
		status_transitions: statusTransitions,
	};

	// Find keys
	const currentUserKeys = selectedMembers
		.map(
			(m) => Object.entries(usersConfig).find(([_, u]) => u.id === m.id)?.[0],
		)
		.filter((key): key is string => key !== undefined);
	// Store as string for single user (backward compat), string[] for multi/none
	const currentUserValue: string | string[] =
		currentUserKeys.length === 1 ? currentUserKeys[0] : currentUserKeys;

	const localConfig: LocalConfig = {
		current_user: currentUserValue,
		team: teamKey,
		completion_mode: completionMode,
		labels: defaultLabel,
		status_source: statusSource,
	};

	// Write config files
	console.log("\n📝 Writing configuration files...");
	await fs.mkdir(paths.baseDir, { recursive: true });

	await writeConfigFile(paths.configPath, encode(config));
	console.log(`  ✓ ${paths.configPath}`);

	await writeConfigFile(paths.localPath, encode(localConfig));
	console.log(`  ✓ ${paths.localPath}`);

	// Update .gitignore
	await updateGitignore(".ttt", options.interactive ?? true);

	// Summary
	console.log("\n✅ Initialization complete!\n");
	console.log("Configuration summary:");
	console.log(`  Source: Trello`);
	console.log(`  Board: ${selectedBoard.name}`);
	if (selectedMembers.length === 0) {
		console.log("  Users: (all team members)");
	} else {
		const userNames = selectedMembers
			.map((m) => `${m.fullName} (@${m.username})`)
			.join(", ");
		console.log(`  User${selectedMembers.length > 1 ? "s" : ""}: ${userNames}`);
	}
	console.log(
		`  Label filters: ${defaultLabel && defaultLabel.length > 0 ? defaultLabel.join(", ") : "(none)"}`,
	);
	console.log(
		`  Status source: ${statusSource === "local" ? "local" : "remote"}`,
	);
	console.log(`  Status mappings:`);
	console.log(`    Todo: ${formatTodoStatus(statusTransitions.todo)}`);
	console.log(`    In Progress: ${statusTransitions.in_progress}`);
	console.log(`    Done: ${statusTransitions.done}`);

	console.log("\nNext steps:");
	const needsShellExport = !saveToEnvFile && !credentials.fromSystemEnv;
	if (needsShellExport) {
		const maskedKey = `${credentials.apiKey.slice(0, 8)}...${"*".repeat(8)}`;
		console.log("  1. Set environment variables in your shell profile:");
		console.log(`     export TRELLO_API_KEY="${maskedKey}"`);
		console.log(`     export TRELLO_TOKEN="<your-token>"`);
		console.log("  2. Run sync: ttt sync");
		console.log("  3. Claim a ticket: ttt claim");
	} else {
		console.log("  1. Run sync: ttt sync");
		console.log("  2. Claim a ticket: ttt claim");
	}
}
