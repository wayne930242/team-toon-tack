/**
 * Generic prompt functions shared between Linear and Trello init
 */

import { DEFAULT_SOURCE_TYPE, SOURCES } from "../adapters/registry.js";
import type { TaskSourceType } from "../adapters/types.js";
import type { LinearLabel, LinearUser } from "../config-builder.js";
import { checkbox, confirm, select } from "../machine/prompt.js";
import type { InitOptions } from "./types.js";

/** The source menu: one line per registry entry, in the registry's order. */
export const TASK_SOURCE_CHOICES: {
	name: string;
	value: TaskSourceType;
	description: string;
}[] = Object.values(SOURCES).map((entry) => ({
	name: entry.menu.label,
	value: entry.type,
	description: entry.menu.description,
}));

export async function selectTaskSource(
	options: InitOptions,
): Promise<TaskSourceType> {
	if (options.source) {
		return options.source;
	}

	if (!options.interactive) {
		return DEFAULT_SOURCE_TYPE;
	}

	console.log("\n📦 Select Task Source:");
	const source = await select({
		message: "Which task management system do you use?",
		choices: TASK_SOURCE_CHOICES,
		default: DEFAULT_SOURCE_TYPE,
	});

	return source;
}

/**
 * Select one or more users (team members) or skip.
 * Returns selected users array. Empty array means "all users" (no filter).
 */
export async function selectUsers(
	users: LinearUser[],
	options: InitOptions,
): Promise<LinearUser[]> {
	if (options.user) {
		const found = users.find(
			(u) =>
				u.email?.toLowerCase() === options.user?.toLowerCase() ||
				u.displayName?.toLowerCase() === options.user?.toLowerCase(),
		);
		return found ? [found] : [users[0]];
	}

	if (options.interactive) {
		const userIds = await checkbox({
			message:
				"Select team member(s) to track (space to select, enter to confirm, skip for all):",
			choices: users.map((u) => ({
				name: `${u.displayName || u.name} (${u.email})`,
				value: u.id,
			})),
		});

		if (userIds.length === 0) {
			console.log("  ℹ No users selected — will sync all team members' tasks.");
			return [];
		}

		return users.filter((u) => userIds.includes(u.id));
	}

	// Non-interactive: default to first user
	return [users[0]];
}

export async function selectLabelFilter(
	labels: LinearLabel[],
	options: InitOptions,
): Promise<string[] | undefined> {
	if (options.labels && options.labels.length > 0) {
		return options.labels;
	}

	if (options.interactive && labels.length > 0) {
		const filterByLabels = await confirm({
			message: "Filter issues by labels? (No = fetch all, ignoring labels)",
			default: false,
		});
		if (!filterByLabels) {
			return undefined;
		}
		const labelChoices = labels.map((l) => ({ name: l.name, value: l.name }));
		const selectedLabels = await checkbox({
			message: "Select label filters (space to select, enter to confirm):",
			choices: labelChoices,
		});
		return selectedLabels.length > 0 ? selectedLabels : undefined;
	}

	return undefined;
}

export async function selectStatusSource(
	options: InitOptions,
	source = "Linear",
): Promise<"remote" | "local"> {
	if (!options.interactive) {
		return "remote"; // default
	}

	console.log("\n🔄 Configure status sync mode:");
	const statusSource = await select({
		message: "Where should status updates be stored?",
		choices: [
			{
				name: "Remote (recommended)",
				value: "remote" as const,
				description: `Update ${source} immediately when you claim or complete tasks`,
			},
			{
				name: "Local",
				value: "local" as const,
				description: `Work offline, then sync to ${source} with 'sync --update'`,
			},
		],
		default: "remote",
	});

	return statusSource;
}
