#!/usr/bin/env bun

import { createAdapter } from "./lib/adapters/index.js";
import { writeTickets } from "./lib/cycle-cache.js";
import {
	exitAs,
	fail,
	reportError,
	result,
	writeErrorCode,
} from "./lib/machine/index.js";
import { select } from "./lib/machine/prompt.js";
import { assigneeFields } from "./lib/remote-task.js";
import { checkArgs } from "./lib/strict-args.js";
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
	checkArgs("assign", args, {
		values: ["-a", "--assignee"],
		maxPositionals: 1,
	});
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
		if (!cycleData)
			fail("not_found", "No cycle data found. Run ttt sync first.");
		const inProgress = cycleData.tasks.find(
			(t) => t.localStatus === "in-progress",
		);
		if (!inProgress) {
			fail("not_found", "No in-progress task found. Specify issue ID.");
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
		fail("not_found", `Issue ${issueId} not found.`, { id: issueId });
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
		exitAs("not_found", `User "${assigneeKey}" not found.`, {
			user: assigneeKey,
			available: Object.keys(config.users),
		});
	}

	const sourceId = getTaskSourceId(task);
	if (!sourceId) {
		fail("not_found", `No source ID for ${task.id}.`, { id: task.id });
	}

	console.log(`Assigning ${task.id} to ${user.displayName}...`);

	const adapter = createAdapter(config);
	const updated = await adapter.updateIssue(sourceId, { assigneeId: user.id });
	if (!updated.success) {
		fail(writeErrorCode(updated), `Failed: ${updated.error}`, { id: task.id });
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
	result({
		id: task.id,
		assignee: {
			key: assigneeKey,
			id: user.id,
			name: user.displayName,
			email: user.email ?? null,
		},
		cached,
	});
}

assign().catch(reportError);
