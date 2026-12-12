#!/usr/bin/env bun
import { createAdapter } from "./lib/adapters/index.js";
import { localTicketOf } from "./lib/adapters/local-routing.js";
import {
	crossSourceOf,
	issueFacts,
	recordCloses,
	taskFacts,
} from "./lib/bound/commands.js";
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
	loadCycleData,
	loadLocalConfig,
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
	const cycleData = await loadCycleData();

	const task = cycleData
		? findTaskByIssueId(cycleData.tasks, issueId)
		: undefined;

	// A ticket whose work-store record is bound to another source is not
	// this workspace's to cancel (work-store spec §7): refused before anything
	const remoteTicket = localTicketOf(issueId) === undefined;
	if (remoteTicket) {
		const crossed = await crossSourceOf(config, issueId, "close");
		if (crossed) {
			fail("refused", `${issueId}: ${crossed}. Nothing was changed.`, {
				id: issueId,
				crossSource: crossed,
			});
		}
	}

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

	const adapter = createAdapter(config);
	const ticket = task ?? (await adapter.searchIssue(issueId));
	if (!ticket)
		fail("not_found", `Issue ${issueId} not found.`, { id: issueId });
	const sourceId =
		"linearId" in ticket ? getTaskSourceId(ticket) : ticket.sourceId;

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

	// The ticket's work-store record is dropped with it; sb tells a session
	// or device holding it (B2). A local record's cancel wrote the store
	if (remoteTicket) {
		try {
			const localConfig = await loadLocalConfig();
			// The status the source moved it to, where it says (else a name for the kind)
			const status = canceled.status ?? "Canceled";
			const facts =
				"linearId" in ticket
					? taskFacts(ticket, config, localConfig)
					: issueFacts(ticket, config, localConfig);
			await recordCloses(config, localConfig, [
				{ ...facts, status, type: "canceled" },
			]);
		} catch (error) {
			// The cancel stands at the source; the store follows at the next sync
			console.error(
				`⚠ work store: ${displayId} not recorded (${error instanceof Error ? error.message : String(error)}).`,
			);
		}
	}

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
