#!/usr/bin/env bun

import { select } from "@inquirer/prompts";
import { createAdapter } from "./lib/adapters/index.js";
import { writeTickets } from "./lib/cycle-cache.js";
import { assigneeFields } from "./lib/remote-task.js";
import { refuseReadOnlySource } from "./lib/source-writes.js";
import { resolveTicketInput } from "./lib/ticket-input.js";
import {
	type Config,
	findTaskByIssueId,
	getSourceType,
	getTaskSourceId,
	loadConfig,
	loadCycleData,
	type Task,
} from "./utils.js";

function parseArgs(args: string[]): { issueId?: string; assignee?: string } {
	let issueId: string | undefined;
	let assignee: string | undefined;

	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "-a" || arg === "--assignee") {
			assignee = args[++i];
		} else if (!arg.startsWith("-") && !issueId) {
			issueId = arg;
		}
	}

	return { issueId, assignee };
}

async function findTask(
	issueId: string | undefined,
	config: Config,
): Promise<Task> {
	const cycleData = await loadCycleData();

	if (!issueId) {
		if (!cycleData) {
			console.error("No cycle data found. Run ttt sync first.");
			process.exit(1);
		}
		const inProgress = cycleData.tasks.find(
			(t) => t.localStatus === "in-progress",
		);
		if (!inProgress) {
			console.error("No in-progress task found. Specify issue ID.");
			process.exit(1);
		}
		return inProgress;
	}

	const localTask = cycleData
		? findTaskByIssueId(cycleData.tasks, issueId)
		: undefined;
	if (localTask) return localTask;

	const adapter = createAdapter(config);
	const issue = await adapter.searchIssue(issueId);
	if (!issue) {
		console.error(`Issue ${issueId} not found.`);
		process.exit(1);
	}
	const sourceType = getSourceType(config);
	return {
		id: issue.id,
		linearId: issue.sourceId,
		sourceId: issue.sourceId,
		sourceType,
		title: issue.title,
		status: issue.status,
		localStatus: "pending",
		...assigneeFields(issue),
		priority: issue.priority,
		labels: issue.labels,
		url: issue.url,
	};
}

async function assign() {
	const args = process.argv.slice(2);

	if (args.includes("--help") || args.includes("-h")) {
		console.log(`Usage: ttt assign [issue-id] [-a <user-key>]

Reassign an issue to a different user.

Arguments:
  issue-id                Issue ID (e.g., MP-123). If omitted, uses current task.

Options:
  -a, --assignee <key>    User key from config. If omitted, interactive select.

Examples:
  ttt assign MP-123 -a john       # Assign MP-123 to john
  ttt assign -a jane              # Assign current task to jane
  ttt assign MP-123               # Interactive assignee selection`);
		process.exit(0);
	}

	const parsed = parseArgs(args);
	const config = await loadConfig();
	refuseReadOnlySource(config, "ttt assign");
	const task = await findTask(
		parsed.issueId === undefined
			? undefined
			: resolveTicketInput(config, parsed.issueId),
		config,
	);

	let assigneeKey = parsed.assignee;
	if (!assigneeKey) {
		const choices = Object.entries(config.users).map(([key, u]) => ({
			name: `${u.displayName} (${key})`,
			value: key,
		}));
		assigneeKey = await select({
			message: `Assign ${task.id} to:`,
			choices,
		});
	}

	const user = config.users[assigneeKey];
	if (!user) {
		console.error(`User "${assigneeKey}" not found.`);
		console.error(`Available: ${Object.keys(config.users).join(", ")}`);
		process.exit(1);
	}

	const sourceId = getTaskSourceId(task);
	if (!sourceId) {
		console.error(`No source ID for ${task.id}.`);
		process.exit(1);
	}

	console.log(`Assigning ${task.id} to ${user.displayName}...`);

	const adapter = createAdapter(config);
	const result = await adapter.updateIssue(sourceId, { assigneeId: user.id });
	if (!result.success) {
		console.error(`Failed: ${result.error}`);
		process.exit(1);
	}

	console.log(`\n✅ ${task.id} assigned to ${user.displayName}`);

	let cached = false;
	await writeTickets("edit", (cycleData) => {
		if (!cycleData?.tasks.some((t) => t.id === task.id)) return null;
		cached = true;
		return {
			tickets: [
				{ id: task.id, fields: { assignee: user.email ?? user.displayName } },
			],
		};
	});
	if (cached) console.log(`   Local cache updated.`);
}

assign().catch((error) => {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
});
