#!/usr/bin/env bun
import { writeTickets } from "./lib/cycle-cache.js";
import { canPrompt, fail, reportError, result } from "./lib/machine/index.js";
import { input, select } from "./lib/machine/prompt.js";
import { checkArgs } from "./lib/strict-args.js";
import { resolveTicketInput } from "./lib/ticket-input.js";
import {
	findTaskByIssueId,
	loadConfig,
	loadCycleData,
	type Task,
} from "./utils.js";

/**
 * The estimate is the one field ttt estimate writes: the rest stays as
 * cycle.toon holds it at the write. A ticket gone from it meanwhile is put
 * back, as before.
 */
async function writeEstimate(task: Task): Promise<void> {
	const { id, estimate } = task;
	await writeTickets(
		"estimate",
		(current) =>
			current && { tickets: [{ id, fields: { estimate }, add: task }] },
	);
}

interface EstimateArgs {
	issueId?: string;
	hours?: number;
	note?: string;
	clear: boolean;
}

const NUMBER = /^\d+(\.\d+)?$/;

function parseEstimateArgs(args: string[]): EstimateArgs {
	checkArgs("estimate", args, {
		switches: ["--clear"],
		values: ["--note", "-n"],
		maxPositionals: 2,
	});
	const parsed: EstimateArgs = { clear: false };
	// Two numbers are a ticket and its hours (`ttt estimate 42 3`), and so
	// is a number with --clear, which takes no hours; one number alone is
	// the current ticket's hours
	const positional = args.filter(
		(arg, i) =>
			!arg.startsWith("-") && args[i - 1] !== "--note" && args[i - 1] !== "-n",
	);
	const ticketFirst =
		NUMBER.test(positional[0] ?? "") &&
		(NUMBER.test(positional[1] ?? "") ||
			(args.includes("--clear") && positional.length === 1));

	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--note" || arg === "-n") {
			parsed.note = args[++i];
			continue;
		}
		if (arg === "--clear") {
			parsed.clear = true;
			continue;
		}
		if (arg.startsWith("-")) {
			continue;
		}

		if (!parsed.issueId && (ticketFirst || !NUMBER.test(arg))) {
			parsed.issueId = arg;
			continue;
		}

		if (parsed.hours === undefined) {
			const hours = Number(arg);
			if (!Number.isNaN(hours)) {
				parsed.hours = hours;
			}
		}
	}

	return parsed;
}

function findTask(tasks: Task[], issueId?: string): Task | undefined {
	if (issueId) {
		return findTaskByIssueId(tasks, issueId);
	}

	const inProgressTasks = tasks.filter(
		(task) => task.localStatus === "in-progress",
	);
	if (inProgressTasks.length === 1) {
		return inProgressTasks[0];
	}

	return undefined;
}

async function resolveTask(
	tasks: Task[],
	issueId?: string,
): Promise<Task | undefined> {
	const directMatch = findTask(tasks, issueId);
	if (directMatch) {
		return directMatch;
	}

	if (issueId) {
		return undefined;
	}

	const inProgressTasks = tasks.filter(
		(task) => task.localStatus === "in-progress",
	);
	if (inProgressTasks.length === 0) {
		return undefined;
	}

	if (!canPrompt()) {
		return undefined;
	}

	const selectedId = await select({
		message: "選擇要寫入估時的任務:",
		choices: inProgressTasks.map((task) => ({
			name: `${task.id}: ${task.title}`,
			value: task.id,
			description: task.estimate
				? `目前 ${task.estimate.hours}h`
				: "尚未寫入 estimate",
		})),
	});

	return tasks.find((task) => task.id === selectedId);
}

async function resolveHours(hours?: number): Promise<number | undefined> {
	if (hours !== undefined) {
		return hours;
	}

	if (!canPrompt()) {
		return undefined;
	}

	const answer = await input({
		message: "預估工時（小時，可含小數）:",
	});
	const parsed = Number(answer);
	return Number.isNaN(parsed) ? undefined : parsed;
}

async function estimate() {
	const args = process.argv.slice(2);

	if (args.includes("--help") || args.includes("-h")) {
		console.log(`Usage: ttt estimate [issue-id] [hours] [options]

Store a local human-effort estimate in cycle.toon.

Arguments:
  issue-id              Optional. Issue ID (e.g., MP-624, or 42 when hours follow). Defaults to current in-progress task.
  hours                 Estimated hours as a human engineer (supports decimals)

Options:
  -n, --note <text>     Short note or assumption summary
  --clear               Remove existing estimate from the task

Examples:
  ttt estimate MP-624 6
  ttt estimate 2.5
  ttt estimate MP-624 16 -n "backend contract pending"
  ttt estimate MP-624 --clear`);
		process.exit(0);
	}

	const parsed = parseEstimateArgs(args);
	const { hours, note, clear } = parsed;
	const issueId =
		parsed.issueId === undefined
			? undefined
			: resolveTicketInput(await loadConfig(), parsed.issueId);
	const data = await loadCycleData();

	if (!data) fail("not_found", "No cycle data found. Run ttt sync first.");

	const task = await resolveTask(data.tasks, issueId);
	if (!task) {
		const inProgress = data.tasks.filter(
			(t) => t.localStatus === "in-progress",
		);
		const message = issueId
			? `Issue ${issueId} not found in local data.`
			: "No in-progress task found. Specify issue ID explicitly.";
		// Several in progress: a terminal would have asked which one
		if (!issueId && inProgress.length > 1) {
			fail("needs_confirmation", message, {
				prompt: {
					kind: "select",
					message: "選擇要寫入估時的任務:",
					choices: inProgress.map((t) => ({
						value: t.id,
						name: `${t.id}: ${t.title}`,
					})),
				},
			});
		}
		fail("not_found", message, issueId ? { id: issueId } : undefined);
	}

	if (clear) {
		delete task.estimate;
		await writeEstimate(task);
		console.log(`Local: ${task.id} estimate cleared`);
		result({ id: task.id, estimate: null, cleared: true });
		process.exit(0);
	}

	const resolvedHours = await resolveHours(hours);
	if (
		resolvedHours === undefined ||
		Number.isNaN(resolvedHours) ||
		resolvedHours <= 0
	) {
		// No hours given and no terminal to ask for them
		fail(
			hours === undefined && !canPrompt() ? "needs_confirmation" : "usage",
			"Estimated hours must be a positive number.",
			hours === undefined && !canPrompt()
				? {
						prompt: {
							kind: "input",
							message: "預估工時（小時，可含小數）:",
						},
					}
				: undefined,
		);
	}

	task.estimate = {
		hours: resolvedHours,
		note: note || undefined,
		updatedAt: new Date().toISOString(),
	};

	await writeEstimate(task);
	const suffix = task.estimate.note ? ` (${task.estimate.note})` : "";
	console.log(`Local: ${task.id} estimate → ${task.estimate.hours}h${suffix}`);
	result({ id: task.id, estimate: task.estimate, cleared: false });
}

estimate().catch(reportError);
