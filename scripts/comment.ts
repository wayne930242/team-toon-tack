#!/usr/bin/env bun

import { readFileSync } from "node:fs";
import { createAdapter } from "./lib/adapters/index.js";
import {
	fail,
	reportError,
	result,
	writeErrorCode,
} from "./lib/machine/index.js";
import { assigneeFields } from "./lib/remote-task.js";
import { checkArgs } from "./lib/strict-args.js";
import { resolveTicketInput } from "./lib/ticket-input.js";
import {
	type Config,
	findTaskByIssueId,
	getSourceName,
	getSourceType,
	loadConfig,
	loadCycleData,
	type Task,
} from "./utils.js";

function parseArgs(args: string[]): {
	issueId?: string;
	message?: string;
	file?: string;
} {
	checkArgs("comment", args, {
		values: ["-m", "--message", "--file"],
		maxPositionals: 1,
	});
	let issueId: string | undefined;
	let message: string | undefined;
	let file: string | undefined;

	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "-m" || arg === "--message") {
			message = args[++i];
		} else if (arg === "--file") {
			file = args[++i];
		} else if (!arg.startsWith("-")) {
			issueId = arg;
		}
	}

	return { issueId, message, file };
}

/** The body of `--file`: a path, or `-` for stdin, read as bytes and decoded once. */
function readBody(file: string): string {
	let bytes: Buffer;
	try {
		bytes = readFileSync(file === "-" ? 0 : file);
	} catch (error) {
		fail(
			"not_found",
			`Error: cannot read ${file === "-" ? "stdin" : file}: ${(error as Error).message}`,
			{ file },
		);
	}
	const body = bytes.toString("utf8");
	if (!body.trim()) {
		fail(
			"usage",
			`Error: ${file === "-" ? "stdin" : file} is empty; nothing to post.`,
			{ file },
		);
	}
	return body;
}

async function fetchTaskFromRemote(
	issueId: string,
	config: Config,
): Promise<Task | undefined> {
	const adapter = createAdapter(config);
	const sourceType = getSourceType(config);
	const issue = await adapter.searchIssue(issueId);
	if (!issue) return undefined;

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
		description: issue.description,
		parentIssueId: issue.parentIssueId,
		url: issue.url,
	};
}

async function comment() {
	const args = process.argv.slice(2);

	if (args.includes("--help") || args.includes("-h")) {
		console.log(`Usage: ttt comment [issue-id] -m <message> | --file <path|->

Add a comment to a Linear, Trello, GitHub, or GitLab issue.

Arguments:
  issue-id              Issue ID (e.g., MP-624). If omitted, uses current in-progress task.

Options:
  -m, --message <text>  Comment message
  --file <path|->       Comment body from a file, or stdin with -, kept
                        exactly (newlines, code fences); one of -m or --file

Examples:
  ttt comment MP-624 -m "Fixed the layout bug"
  ttt comment -m "Still investigating"           # Comments on current task`);
		process.exit(0);
	}

	const { issueId: argIssueId, message: flagMessage, file } = parseArgs(args);

	if (flagMessage !== undefined && file !== undefined) {
		fail("usage", "Error: give the body with -m or --file, not both.");
	}
	const message = file !== undefined ? readBody(file) : flagMessage;
	if (!message) {
		fail("usage", "Message is required. Use -m <message> or --file <path|->");
	}

	const config = await loadConfig();
	const argTicket =
		argIssueId === undefined
			? undefined
			: resolveTicketInput(config, argIssueId);
	const data = await loadCycleData();

	// Find task
	let task: Task | undefined;
	let issueId = argTicket;

	if (!issueId) {
		if (!data) fail("not_found", "No cycle data found. Run ttt sync first.");
		const inProgressTask = data.tasks.find(
			(t) => t.localStatus === "in-progress",
		);
		if (!inProgressTask) {
			fail(
				"not_found",
				"No in-progress task found. Specify issue ID explicitly.",
			);
		}
		task = inProgressTask;
		issueId = task.id;
	} else {
		task = data ? findTaskByIssueId(data.tasks, issueId) : undefined;
		if (!task) {
			console.error(
				`Issue ${issueId} not in local data. Fetching from remote...`,
			);
			task = await fetchTaskFromRemote(issueId, config);
			if (!task) {
				fail("not_found", `Issue ${issueId} not found.`, { id: issueId });
			}
			issueId = task.id;
		}
	}

	const sourceId = task.sourceId ?? task.linearId;
	if (!sourceId) {
		fail("not_found", `No source ID found for ${issueId}.`, { id: issueId });
	}

	const adapter = createAdapter(config);
	const added = await adapter.addComment(sourceId, message);

	if (added.success) {
		const sourceName = getSourceName(config);
		console.log(`${sourceName}: Comment added to ${issueId}`);
		result({ id: issueId, sourceId, commented: true, length: message.length });
	} else {
		fail(writeErrorCode(added), `Failed to add comment: ${added.error}`, {
			id: issueId,
		});
	}
}

comment().catch(reportError);
