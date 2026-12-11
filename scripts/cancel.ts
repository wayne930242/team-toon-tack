#!/usr/bin/env bun
import { createAdapter } from "./lib/adapters/index.js";
import { loadCycleView } from "./lib/cycle-cache.js";
import {
	classify,
	describeError,
	exitAs,
	fail,
	result,
	writeErrorCode,
} from "./lib/machine/index.js";
import { confirm } from "./lib/machine/prompt.js";
import { refuseWithout } from "./lib/source-writes.js";
import { parseCommandArgs } from "./lib/strict-args.js";
import { resolveTicketInput } from "./lib/ticket-input.js";
import {
	findTaskByIssueId,
	getTaskSourceId,
	loadConfig,
	removeTaskFromCycleData,
} from "./utils.js";

async function cancel() {
	const args = process.argv.slice(2);

	if (args.includes("--help") || args.includes("-h")) {
		console.log(`Usage: ttt cancel <issue-id> [--yes]

Cancel an issue (Linear: the Cancelled status; GitHub: closed as not planned;
GitLab: the mapped canceled label, closed).

Arguments:
  issue-id    Issue ID (e.g., MP-123)

Options:
  -y, --yes   Skip confirmation prompt

Examples:
  ttt cancel MP-123         # Cancel with confirmation
  ttt cancel MP-123 --yes   # Cancel without confirmation`);
		process.exit(0);
	}

	const parsed = parseCommandArgs("cancel", args, {
		switches: [["--yes", "-y"]],
		maxPositionals: 1,
	});
	const [issueArg] = parsed.positionals;
	const skipConfirm = parsed.has("--yes");

	if (!issueArg) {
		fail("usage", "Issue ID is required. Usage: ttt cancel <issue-id>");
	}

	const config = await loadConfig();
	refuseWithout(config, "cancels", "ttt cancel");
	const issueId = resolveTicketInput(config, issueArg);
	const cycleData = await loadCycleView();

	const task = cycleData
		? findTaskByIssueId(cycleData.tasks, issueId)
		: undefined;

	const displayId = task?.id ?? issueId;
	const displayTitle = task ? ` (${task.title})` : "";

	if (!skipConfirm) {
		const ok = await confirm({
			message: `Cancel ${displayId}${displayTitle}?`,
			default: false,
		});
		if (!ok) {
			console.log("Aborted.");
			result({ id: displayId, canceled: false, aborted: true });
			process.exit(0);
		}
	}

	let sourceId: string | undefined;
	const adapter = createAdapter(config);

	if (task) {
		sourceId = getTaskSourceId(task);
	} else {
		const issue = await adapter.searchIssue(issueId);
		if (!issue) {
			fail("not_found", `Issue ${issueId} not found.`, { id: issueId });
		}
		sourceId = issue.sourceId;
	}

	if (!sourceId) {
		fail("not_found", `No source ID for ${displayId}.`, { id: displayId });
	}

	console.log(`Cancelling ${displayId}...`);
	const canceled = await adapter.cancelIssue(sourceId);
	if (!canceled.success) {
		fail(writeErrorCode(canceled), `Failed: ${canceled.error}`, {
			id: displayId,
		});
	}

	console.log(`\n✅ ${displayId} cancelled.`);

	if (cycleData && task) {
		await removeTaskFromCycleData(task.id, cycleData);
		console.log(`   Removed from local cycle data.`);
	}
	result({
		id: displayId,
		sourceId,
		canceled: true,
		removedFromCache: Boolean(cycleData && task),
	});
}

cancel().catch((error) => {
	console.error(describeError(error));
	const { code, message, details } = classify(error);
	exitAs(code, message, details);
});
