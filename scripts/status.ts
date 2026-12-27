#!/usr/bin/env bun

import { createAdapter } from "./lib/adapters/index.js";
import { recordBackToTodo, taskFacts } from "./lib/bound/commands.js";
import { returnToTodo } from "./lib/claim-assignment.js";
import { type TicketWrite, writeTickets } from "./lib/cycle-cache.js";
import { displayTaskWithStatus, getStatusIcon } from "./lib/display.js";
import {
	applyLocalStatus,
	applySteps,
	stepLocalStatus,
} from "./lib/local-status.js";
import { ticketData } from "./lib/machine/data.js";
import { fail, reportError, result } from "./lib/machine/index.js";
import { assigneeFields } from "./lib/remote-task.js";
import { resolveSourceTarget, writeSourceStatus } from "./lib/source-status.js";
import { refuseWithout } from "./lib/source-writes.js";
import {
	getFirstTodoStatus,
	getStatusTransitions,
	normalizeTodoStatuses,
	targetStatusOf,
} from "./lib/status-helpers.js";
import { parseCommandArgs } from "./lib/strict-args.js";
import { resolveTicketInput } from "./lib/ticket-input.js";
import {
	type Config,
	findTaskByIssueId,
	getSourceName,
	getSourceType,
	loadConfig,
	loadCycleData,
	loadLocalConfig,
	type Task,
} from "./utils.js";

function parseArgs(args: string[]): { issueId?: string; setStatus?: string } {
	const parsed = parseCommandArgs("status", args, {
		values: [["--set", "-s"]],
		maxPositionals: 1,
	});
	return { issueId: parsed.positionals[0], setStatus: parsed.value("--set") };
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
		attachments: issue.attachments?.map((a) => ({
			id: a.id,
			title: a.title,
			url: a.url,
			sourceType: a.sourceType,
		})),
		comments: issue.comments?.map((c) => ({
			id: c.id,
			body: c.body,
			createdAt: c.createdAt,
			user: c.user,
		})),
	};
}

async function status() {
	const args = process.argv.slice(2);

	if (args.includes("--help") || args.includes("-h")) {
		console.log(`Usage: ttt status [issue-id] [--set <status>]

Show or modify the status of an issue.

Arguments:
  issue-id              Issue ID (e.g., MP-624). If omitted, shows in-progress task.

Options:
  -s, --set <status>    Set local and Linear status. Values:
                        +1       Move to next status (pending → in-progress → completed;
                                 in-review → completed, -1 → in-progress)
                        -1       Move to previous status
                        +2       Skip two statuses forward
                        -2       Skip two statuses backward
                        pending  Set to pending
                        in-progress  Set to in-progress
                        in-review    Set to in-review (the testing status)
                        completed    Set to completed
                        blocked      Set to blocked (syncs to Linear if configured)
                        todo     Set Linear to Todo status
                        done     Set Linear to Done status

Examples:
  ttt status                    # Show current in-progress task
  ttt status MP-624             # Show status of specific issue
  ttt status MP-624 --set +1    # Move to next status
  ttt status --set pending      # Reset current task to pending`);
		process.exit(0);
	}

	const { issueId: argIssueId, setStatus } = parseArgs(args);
	const config = await loadConfig();
	// A status the source has no label or state for is refused before the
	// source is read; a step (+1, -1) is checked once its target is known
	const needs = (target: string | undefined) =>
		target === "in-progress" || target === "in_progress"
			? "claims"
			: target === "in-review" || target === "testing"
				? "reviews"
				: undefined;
	const refuseUnreachable = (target: string | undefined) => {
		const need = needs(target);
		if (need) refuseWithout(config, need, `ttt status --set ${setStatus}`);
	};
	refuseUnreachable(setStatus);
	const localConfig = await loadLocalConfig();
	const data = await loadCycleData();

	if (!data) fail("not_found", "No cycle data found. Run ttt sync first.");

	// Find task
	let task: Task | undefined;
	let issueId =
		argIssueId === undefined
			? undefined
			: resolveTicketInput(config, argIssueId);

	if (!issueId) {
		const inProgressTasks = data.tasks.filter(
			(t) => t.localStatus === "in-progress",
		);
		if (inProgressTasks.length === 0) {
			console.log("No in-progress task found.");
			console.log("\nAll tasks:");
			for (const t of data.tasks) {
				const estimate = t.estimate ? ` | ${t.estimate.hours}h` : "";
				console.log(
					`  ${getStatusIcon(t.localStatus)} ${t.id}: ${t.title} [${t.localStatus}]${estimate}`,
				);
			}
			result({ ticket: null, tickets: data.tasks.map(ticketData) });
			process.exit(0);
		}
		task = inProgressTasks[0];
		issueId = task.id;
	} else {
		task = findTaskByIssueId(data.tasks, issueId);
		if (!task) {
			// Fetch from remote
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

	const setFrom = { localStatus: task.localStatus, status: task.status };
	// If setting status
	if (setStatus) {
		let newLocalStatus: Task["localStatus"] | undefined;
		let newLinearStatus: string | undefined;
		// +n/-n walk the registered steps
		const steps = ["+1", "-1", "+2", "-2"].includes(setStatus)
			? Number(setStatus)
			: 0;

		// Parse status change
		if (steps !== 0) {
			newLocalStatus = stepLocalStatus(task.localStatus, steps);
			refuseUnreachable(newLocalStatus);
		} else if (
			["pending", "in-progress", "in-review", "completed", "blocked"].includes(
				setStatus,
			)
		) {
			newLocalStatus = setStatus as Task["localStatus"];
		} else if (["todo", "in_progress", "done", "testing"].includes(setStatus)) {
			const transitions = getStatusTransitions(config);
			if (setStatus === "todo") {
				newLinearStatus = getFirstTodoStatus(transitions.todo);
				newLocalStatus = "pending";
			} else if (setStatus === "in_progress") {
				newLinearStatus = transitions.in_progress;
				newLocalStatus = "in-progress";
			} else if (setStatus === "done") {
				newLinearStatus = transitions.done;
				newLocalStatus = "completed";
			} else if (setStatus === "testing") {
				newLinearStatus = transitions.testing;
			}
		} else {
			fail("usage", `Unknown status: ${setStatus}`, {
				allowed: [
					"+1",
					"-1",
					"+2",
					"-2",
					"pending",
					"in-progress",
					"in-review",
					"completed",
					"blocked",
					"todo",
					"in_progress",
					"done",
					"testing",
				],
			});
		}

		// Track if we need to save, and whether the source took a status
		let needsSave = false;
		let wroteStatus = false;
		let returned = false;
		let assignment:
			| Pick<Task, "assignee" | "assignees" | "trelloMemberIds">
			| undefined;
		const oldLocalStatus = task.localStatus;

		// Update local status
		if (newLocalStatus && newLocalStatus !== task.localStatus) {
			if (steps !== 0) applySteps(task, steps);
			else applyLocalStatus(task, "set", newLocalStatus);
			needsSave = true;
		}

		// Update remote status (only if status_source is 'remote' or not set)
		const statusSource = localConfig.status_source || "remote";
		const sourceId = task.sourceId ?? task.linearId;

		if (
			statusSource === "remote" &&
			(newLinearStatus || newLocalStatus) &&
			sourceId
		) {
			let targetStateName = newLinearStatus;
			if (!targetStateName && newLocalStatus) {
				targetStateName = targetStatusOf(newLocalStatus, config);
			}

			if (targetStateName) {
				// The source must take the move before cycle.toon changes
				const sourceName = getSourceName(config);
				const target = await resolveSourceTarget(
					config,
					localConfig,
					targetStateName,
				);
				returned = normalizeTodoStatuses(
					getStatusTransitions(config).todo,
				).includes(targetStateName);
				const moved = !target.ok
					? target
					: returned
						? await returnToTodo(
								target.value,
								task,
								sourceId,
								config,
								localConfig,
							)
						: await writeSourceStatus(target.value, sourceId);
				if (!moved.ok) {
					fail(
						moved.errorCode ?? "refused",
						`❌ ${sourceName}: ${task.id} not moved to ${targetStateName} (${moved.reason}). ${returned ? "Local cache unchanged." : "Nothing changed."}`,
						{ id: task.id, status: targetStateName },
					);
				}
				if (moved.value) {
					assignment = moved.value;
					Object.assign(task, assignment);
				}
				task.status = targetStateName;
				wroteStatus = true;
				needsSave = true;
				console.log(`${sourceName}: ${task.id} → ${targetStateName}`);
			}
		} else if (
			statusSource === "local" &&
			(newLinearStatus || newLocalStatus)
		) {
			// Local mode: just note that remote wasn't updated
			needsSave = true;
		}

		// Save if anything changed
		if (needsSave) {
			// Only what this command changed, the local status and the status
			// the source took: the rest stays as cycle.toon holds it at the write
			const changed = task;
			const fields: TicketWrite<"status">["fields"] = {
				...(changed.localStatus !== oldLocalStatus
					? { localStatus: changed.localStatus }
					: {}),
				...(wroteStatus ? { status: changed.status } : {}),
				...(returned ? { claimAssignment: undefined, ...assignment } : {}),
			};
			await writeTickets(
				"status",
				(current) =>
					current && {
						tickets: [{ id: changed.id, fields, add: changed }],
					},
			);
			// Back in todo at the source: the work store gives the user's claim back
			if (returned) {
				await recordBackToTodo(
					config,
					localConfig,
					taskFacts(task, config, localConfig, { type: "unstarted" }),
				);
			}
			if (newLocalStatus && newLocalStatus !== oldLocalStatus) {
				console.log(`Local: ${task.id} ${oldLocalStatus} → ${newLocalStatus}`);
			}
			if (statusSource === "local") {
				const sourceName = getSourceName(config);
				console.log(
					`(${sourceName} status not updated - use 'sync --update' to push)`,
				);
			}
		} else if (newLocalStatus) {
			console.log(`Local: ${task.id} already ${newLocalStatus}`);
		}
	}

	// Display task info using shared function
	displayTaskWithStatus(task);
	result({
		ticket: ticketData(task),
		...(setStatus
			? {
					set: setStatus,
					changed: {
						localStatus:
							task.localStatus !== setFrom.localStatus
								? { from: setFrom.localStatus, to: task.localStatus }
								: null,
						status:
							task.status !== setFrom.status
								? { from: setFrom.status, to: task.status }
								: null,
					},
				}
			: {}),
	});
}

status().catch(reportError);
