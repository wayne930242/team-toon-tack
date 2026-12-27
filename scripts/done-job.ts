#!/usr/bin/env bun

/**
 * ttt done - Complete one or more tasks
 * Entry point that delegates to source-specific completion handlers
 */

import { readFileSync } from "node:fs";
import { createAdapter, sourceCapabilities } from "./lib/adapters/index.js";
import {
	crossSourceOf,
	recordCloses,
	taskFacts,
} from "./lib/bound/commands.js";
import { fieldsOf, type TicketWrite, writeTickets } from "./lib/cycle-cache.js";
import { commentMissing, postCompletionComment } from "./lib/done/comment.js";
import {
	type CompletionResult,
	handleCompletion,
	parseArgs,
	printHelp,
} from "./lib/done/index.js";
import { type DoneListEntry, parseDoneList } from "./lib/done/list.js";
import {
	describeNotInProgress,
	syncUntilStatus,
} from "./lib/done/status-check.js";
import { type CommitInfo, getLatestCommit } from "./lib/git.js";
import { applyLocalStatus } from "./lib/local-status.js";
import {
	batchCode,
	canPrompt,
	classify,
	describeError,
	type ErrorCode,
	exitAs,
	fail,
	reportError,
	result,
} from "./lib/machine/index.js";
import { input, select } from "./lib/machine/prompt.js";
import { describeHeld, holdingOrder } from "./lib/order/holding.js";
import { OrderError, type WorkOrder } from "./lib/order/types.js";
import { sourceIssueToTask } from "./lib/remote-task.js";
import { fetchIssueDetail, syncSingleIssue } from "./lib/sync/single.js";
import { parseTicketId, resolveTicketInputs } from "./lib/ticket-input.js";
import {
	getStatusTransitions,
	isDoneStatus,
	writesSource,
} from "./lib/ticket-state.js";
import {
	type Config,
	type CycleData,
	findTaskByIssueId,
	getSourceName,
	getSourceType,
	type LocalConfig,
	loadConfig,
	loadCycleData,
	loadLocalConfig,
	type Task,
} from "./utils.js";

/** What `ttt done` did with one requested ticket. */
type DoneOutcome = {
	/** The parent ticket that moved along with it */
	parent?: CompletionResult["parent"];
	/** `--list`: the commit recorded for this ticket */
	commit?: string;
	/** The ticket's title, once it was read */
	title?: string;
	/** This run posted the completion comment */
	commented?: boolean;
	/** The kind of `status`, where the source gave it (see closedAs) */
	statusType?: string;
	/** `status_source: local`: recorded here, the source not written */
	localOnly?: boolean;
} & (
	| { id: string; kind: "done"; task: Task; status?: string }
	| {
			id: string;
			kind: "already-done";
			status: string;
			task: Task;
	  }
	| { id: string; kind: "failed"; reason: string; code: ErrorCode }
);
type AlreadyDone = Extract<DoneOutcome, { kind: "already-done" }>;
type Failed = Extract<DoneOutcome, { kind: "failed" }>;

interface DoneRun {
	config: Config;
	localConfig: LocalConfig;
	data: CycleData | null;
	fromRemote: boolean;
	commit: CommitInfo | null;
	promptMessage: string;
}

function failed(
	id: string,
	reason: string,
	code: ErrorCode = "refused",
): Failed {
	console.error(reason);
	return { id, kind: "failed", reason, code };
}

/** Each failed outcome's ticket and code, in order. */
function failedItems(
	outcomes: (DoneOutcome | undefined)[],
): { id: string; code: ErrorCode }[] {
	return outcomes.flatMap((o) =>
		o?.kind === "failed" ? [{ id: o.id, code: o.code }] : [],
	);
}

/** One outcome as `--json` reports it. */
function outcomeData(outcome: DoneOutcome) {
	const { parent, commit, commented, localOnly } = outcome;
	const title = outcome.kind === "failed" ? outcome.title : outcome.task.title;
	return {
		...outcomeFields(outcome),
		...(title && { title }),
		...(parent && { parent }),
		...(commit && { commit }),
		...(commented && { commented }),
		...(localOnly && { localOnly }),
	};
}

function outcomeFields(outcome: DoneOutcome) {
	switch (outcome.kind) {
		case "done":
			return {
				id: outcome.id,
				outcome: "done",
				status: outcome.status ?? outcome.task.status,
				localStatus: outcome.task.localStatus,
			};
		case "already-done":
			return {
				id: outcome.id,
				outcome: "already-done",
				status: outcome.status,
			};
		case "failed":
			return {
				id: outcome.id,
				outcome: "failed",
				code: outcome.code,
				reason: outcome.reason,
			};
	}
}

/** Pick the ticket when no ID was given: the only in-progress one, or ask. */
async function pickInProgressTask(data: CycleData): Promise<string> {
	const inProgressTasks = data.tasks.filter(
		(t) => t.localStatus === "in-progress",
	);

	if (inProgressTasks.length === 0) {
		console.log("沒有進行中的任務");
		result({ tickets: [], inProgress: 0 });
		process.exit(0);
	}

	if (inProgressTasks.length === 1) {
		console.log(`Auto-selected: ${inProgressTasks[0].id}`);
		return inProgressTasks[0].id;
	}

	if (canPrompt()) {
		const selectedId = await select({
			message: "選擇要完成的任務:",
			choices: inProgressTasks.map((t) => ({
				name: `${t.id}: ${t.title}`,
				value: t.id,
				description: t.labels.join(", "),
			})),
		});

		if (!selectedId) {
			console.log("已取消");
			result({ tickets: [], canceled: true });
			process.exit(0);
		}
		return selectedId;
	}

	console.error("多個進行中任務，請指定 issue ID:");
	for (const t of inProgressTasks) {
		console.log(`  - ${t.id}: ${t.title}`);
	}
	exitAs(
		"needs_confirmation",
		"Several tickets are in progress: name the one to complete.",
		{
			prompt: {
				kind: "select",
				message: "選擇要完成的任務:",
				choices: inProgressTasks.map((t) => ({
					value: t.id,
					name: `${t.id}: ${t.title}`,
				})),
			},
		},
	);
}

/**
 * The status the completion mode moves a ticket to, when it is not the done
 * status: strict_review stops at testing. (upstream_strict also stops there
 * when the parent cannot take it; that is not known before the run.)
 */
function completionTarget(
	config: Config,
	localConfig: LocalConfig,
): string | undefined {
	if (!sourceCapabilities(config).completionModes) return undefined;
	if (localConfig.completion_mode !== "strict_review") return undefined;
	return localConfig.dev_testing_status || getStatusTransitions(config).testing;
}

/** A source with a full read-back reads the whole issue; others go through their adapter. */
async function fetchFromSource(
	issueId: string,
	config: Config,
): Promise<{ task: Task; type?: string } | null> {
	if (sourceCapabilities(config).fullReadBack) return fetchIssueDetail(issueId);
	const issue = await createAdapter(config).searchIssue(issueId);
	return (
		issue && {
			task: sourceIssueToTask(issue, getSourceType(config)),
			type: issue.statusType,
		}
	);
}

/**
 * Find the ticket to complete. A ticket that is already done is reported, not
 * completed again, so a batch can be rerun after a partial failure.
 */
async function resolveTask(
	issueId: string,
	run: Pick<DoneRun, "config" | "localConfig" | "data" | "fromRemote">,
): Promise<{ task: Task } | { already: AlreadyDone } | { failure: Failed }> {
	const doneStatus = getStatusTransitions(run.config).done;
	const target = completionTarget(run.config, run.localConfig);

	// --from-remote mode: fetch directly from the source
	if (run.fromRemote) {
		const sourceName = getSourceName(run.config);
		console.log(`Fetching ${issueId} from ${sourceName}...`);
		const read = await fetchFromSource(issueId, run.config);

		if (!read) {
			return {
				failure: failed(
					issueId,
					`Issue ${issueId} not found in ${sourceName}.`,
					"not_found",
				),
			};
		}
		const { task: remoteTask, type } = read;
		// A team may name several states of type completed; the ticket stays
		// in the one it is in, whatever the completion mode
		if (
			isDoneStatus(remoteTask.status, type, doneStatus) ||
			remoteTask.status === target
		) {
			return {
				already: {
					id: remoteTask.id,
					kind: "already-done",
					status: remoteTask.status,
					statusType: type,
					task: remoteTask,
				},
			};
		}

		// Set localStatus to in-progress for --from-remote mode
		applyLocalStatus(remoteTask, "claim");
		console.log(`Fetched: ${remoteTask.id} - ${remoteTask.title}`);
		return { task: remoteTask };
	}

	// Normal mode: use local data
	const localTask = run.data
		? findTaskByIssueId(run.data.tasks, issueId)
		: undefined;
	if (!localTask) {
		return {
			failure: failed(
				issueId,
				`Issue ${issueId} not found in local data.\nHint: Run 'ttt sync ${issueId}' or use '--from-remote' flag.`,
				"not_found",
			),
		};
	}
	if (localTask.localStatus === "completed" || localTask.status === target) {
		return {
			already: {
				id: localTask.id,
				kind: "already-done",
				status: localTask.status,
				task: localTask,
			},
		};
	}
	if (localTask.localStatus !== "in-progress") {
		return { failure: failed(localTask.id, describeNotInProgress(localTask)) };
	}
	return { task: localTask };
}

/**
 * Bring the local copy in line with a completion: read back from the source,
 * or, in local mode and for a source without the full read-back, recorded
 * here. Returns the failure when the source or cycle.toon does not hold it.
 */
async function recordCompletion(
	task: Task,
	run: DoneRun,
	completionResult: CompletionResult | null,
): Promise<DoneOutcome | undefined> {
	const { config, localConfig } = run;
	// Sync full issue data from remote (including new comment). In local
	// mode the source was not written: its status would undo the completion
	if (completionResult && sourceCapabilities(config).fullReadBack) {
		// Let remote status determine local status; wait out read-after-write lag
		// so a stale read is not recorded as the local state
		const syncedTask = await syncUntilStatus(
			() => syncSingleIssue(task.id, config, localConfig),
			completionResult?.status,
		);
		if (syncedTask) {
			console.log(
				`Synced: ${syncedTask.id} → ${syncedTask.status} (local: ${syncedTask.localStatus})`,
			);
			if (
				completionResult?.status &&
				syncedTask.status !== completionResult.status
			) {
				return {
					...failed(
						task.id,
						`Remote status verification failed for ${task.id}: expected ${completionResult.status}, got ${syncedTask.status}. Another actor (e.g. a Git integration or automation) may have changed it; check the issue in Linear.`,
						"conflict",
					),
					title: task.title,
					parent: completionResult.parent,
					commented: completionResult.commented,
				};
			}
		}
	} else {
		// Local mode, or a source without the full read-back: record the
		// completion here
		applyLocalStatus(task, "complete");
		// The local status, and the source's fields of a ticket read there
		// (--from-remote); the rest stays as cycle.toon holds it
		const fields: TicketWrite<"done">["fields"] = run.fromRemote
			? { ...fieldsOf(task, ["source"]), localStatus: task.localStatus }
			: { localStatus: task.localStatus };
		const saved = await writeTickets(
			"done",
			(current) => current && { tickets: [{ id: task.id, fields, add: task }] },
		);
		if (saved) {
			console.log(`Local: ${task.id} → completed`);
		} else if (!completionResult) {
			// Neither the source nor cycle.toon holds the completion
			return failed(
				task.id,
				`Cannot record the completion of ${task.id}: there is no cycle.toon, and status_source is local, so the source was not changed. Run 'ttt sync' first, then 'ttt done ${task.id}'.`,
				"not_found",
			);
		}
	}
	return undefined;
}

async function completeTask(task: Task, run: DoneRun): Promise<DoneOutcome> {
	const { config, localConfig, commit, promptMessage } = run;

	const writes = writesSource(localConfig);
	const sourceId = task.sourceId ?? task.linearId;
	let completionResult: CompletionResult | null = null;

	// Where the source is this run's to read, a ticket canceled there stays so
	if (sourceId && (writes || run.fromRemote)) {
		const refusal = await createAdapter(config).refuseCompletion?.(sourceId);
		if (refusal) return { ...failed(task.id, refusal), title: task.title };
	}

	if (sourceId && writes) {
		completionResult = await handleCompletion({
			task,
			config,
			localConfig,
			commit,
			promptMessage,
		});

		if (!completionResult.success) {
			// Failed before the status moved: by its cause; after it, with
			// the comment missing: a refusal (the handler says which)
			return {
				...failed(
					task.id,
					completionResult.message ||
						`Failed to update remote status for ${task.id}.`,
					completionResult.errorCode,
				),
				title: task.title,
				...(completionResult.parent && { parent: completionResult.parent }),
			};
		}
	} else if (!writes) {
		const sourceName = getSourceName(config);
		console.log(
			`(${sourceName} status not updated - use 'sync --update' to push)`,
		);
	}

	try {
		const failure = await recordCompletion(task, run, completionResult);
		if (failure) return failure;
	} catch (error) {
		if (!completionResult) throw error;
		// The source already took the completion: the result must say so
		const { code, message } = classify(error);
		const { status, parent, commented } = completionResult;
		return {
			...failed(
				task.id,
				`${task.id} is ${status ?? "completed"}${commented ? " and its completion comment is posted" : ""}; reading it back failed (${message}). Run the same command again to finish; nothing is posted twice.`,
				code,
			),
			title: task.title,
			parent,
			commented,
		};
	}

	return {
		id: task.id,
		kind: "done",
		task,
		status: completionResult?.status,
		statusType: completionResult?.statusType,
		parent: completionResult?.parent,
		commented: completionResult?.commented,
		localOnly: !writes,
	};
}

/**
 * A ticket already at its completion status still gets the completion
 * comment `-m` asks for: a run that moved it and then failed to comment is
 * finished by the rerun, which posts the comment once and leaves the status.
 */
async function ensureCompletionComment(
	outcome: AlreadyDone,
	run: DoneRun,
): Promise<DoneOutcome> {
	const { config, localConfig, commit, promptMessage } = run;
	if (!writesSource(localConfig)) return outcome;
	if (!promptMessage) return outcome;
	if (!(outcome.task.sourceId ?? outcome.task.linearId)) return outcome;

	const comment = await postCompletionComment(
		createAdapter(config),
		outcome.task,
		commit,
		promptMessage,
	);
	if (!comment.ok) {
		return {
			...failed(
				outcome.id,
				commentMissing(outcome.task, outcome.status, comment.reason).message,
			),
			title: outcome.task.title,
		};
	}
	if (comment.posted) {
		console.log(`${getSourceName(config)}: 已新增完成留言 (${outcome.id})`);
	}
	return { ...outcome, commented: comment.posted };
}

function describeOutcome(outcome: DoneOutcome): string {
	switch (outcome.kind) {
		case "done":
			return `✅ ${outcome.id} → ${outcome.status ?? "completed"}${outcome.parent ? ` (parent ${outcome.parent.id} → ${outcome.parent.status})` : ""}`;
		case "already-done":
			return `⏭️ ${outcome.id} already ${outcome.status} (skipped)`;
		case "failed":
			return `❌ ${outcome.id} failed: ${outcome.reason.split("\n")[0]}`;
	}
}

function printSingleSummary(
	task: Task,
	commit: CommitInfo | null,
	promptMessage: string,
): void {
	console.log(`\n${"═".repeat(50)}`);
	console.log(`✅ ${task.id}: ${task.title}`);
	console.log(`${"═".repeat(50)}`);
	if (commit) {
		console.log(`Commit: ${commit.shortHash} - ${commit.message}`);
		if (commit.commitUrl) {
			console.log(`URL: ${commit.commitUrl}`);
		}
	}
	if (promptMessage) {
		console.log(`🔧 說明: ${promptMessage}`);
	}
	console.log(`\n🎉 任務完成！`);
}

function printBatchSummary(outcomes: DoneOutcome[]): void {
	console.log(`\n${"═".repeat(50)}`);
	for (const outcome of outcomes) {
		console.log(describeOutcome(outcome));
	}
	const count = (kind: DoneOutcome["kind"]) =>
		outcomes.filter((o) => o.kind === kind).length;
	console.log(
		`\nDone: ${count("done")}, already done: ${count("already-done")}, failed: ${count("failed")}`,
	);
}

/** A run with a failed ticket exits by the batch's code, its result kept. */
function exitOnFailures(outcomes: DoneOutcome[]): void {
	const failures = failedItems(outcomes);
	if (failures.length === 0) return;
	exitAs(
		batchCode(failures.map((item) => item.code)),
		`Failed: ${failures.map((item) => item.id).join(", ")}`,
		{ items: failures },
	);
}

/**
 * The work store follows the source: a ticket closed there (by this run or
 * before it) ends its record. In local mode the source is not written until
 * 'sync --update', and the sync that reads it closed ends it.
 */
async function endRecords(
	outcomes: DoneOutcome[],
	config: Config,
	localConfig: LocalConfig,
): Promise<void> {
	if (!writesSource(localConfig)) return;
	await recordCloses(
		config,
		localConfig,
		outcomes.flatMap((o) =>
			(o.kind === "done" && o.status) || o.kind === "already-done"
				? [
						taskFacts(o.task, config, localConfig, {
							status: o.status,
							type: o.statusType,
						}),
					]
				: [],
		),
	);
}

/** The order that holds `id`; with `force` an unreadable one only warns. */
async function orderHolding(
	id: string,
	force: boolean,
): Promise<WorkOrder | undefined> {
	try {
		return await holdingOrder(id);
	} catch (error) {
		const why = describeError(error);
		if (!force) {
			throw new OrderError(
				`${why}. ${id} was not changed. Repair that file, or pass --force to complete the ticket anyway.`,
			);
		}
		console.error(`⚠️ ${why}. Completing ${id} anyway (--force).`);
		return undefined;
	}
}

/** Close one entry of `--list`, under the guards a named ticket passes. */
async function closeEntry(
	entry: DoneListEntry,
	config: Config,
	localConfig: LocalConfig,
	force: boolean,
): Promise<DoneOutcome> {
	const parsed = parseTicketId(config, entry.id);
	if (!parsed.ok) return failed(entry.id, parsed.reason, "usage");
	const commit = entry.commit
		? getLatestCommit({ ref: entry.commit, cwd: entry.repo })
		: null;
	if (entry.commit && !commit) {
		return failed(
			parsed.id,
			`Cannot read commit ${entry.commit} from ${entry.repo ?? "the current directory"}; ${parsed.id} was not changed.`,
			"not_found",
		);
	}
	const run: DoneRun = {
		config,
		localConfig,
		data: null,
		fromRemote: true,
		commit,
		promptMessage: entry.message ?? "",
	};
	const resolved = await resolveTask(parsed.id, run);
	if ("failure" in resolved) return resolved.failure;
	const { id, title } =
		"task" in resolved ? resolved.task : resolved.already.task;
	const order = await orderHolding(id, force);
	if (order && !force) {
		const held = `${describeHeld(order, id)} Pass --force to complete it anyway.`;
		return { ...failed(id, held), title };
	}
	if (order) {
		console.error(
			`⚠️ ${describeHeld(order, id)} Completing it anyway (--force).`,
		);
	}
	const crossed = await crossSourceOf(config, id, "close");
	if (crossed) return { ...failed(id, crossed), title };

	const outcome =
		"task" in resolved
			? await completeTask(resolved.task, run)
			: await ensureCompletionComment(resolved.already, run);
	return { ...outcome, ...(commit && { commit: commit.fullHash }) };
}

/**
 * `ttt done --list`: each ticket on its own, in the order given. A ticket's
 * failure is its result, and the next one still runs; each record ends as
 * its ticket closes, so a run cut short leaves nothing behind.
 */
async function doneList(
	file: string,
	config: Config,
	localConfig: LocalConfig,
	force: boolean,
): Promise<void> {
	let text: string;
	try {
		text = readFileSync(file === "-" ? 0 : file, "utf8");
	} catch (error) {
		const { message } = classify(error);
		fail("not_found", `Cannot read --list ${file}: ${message}`, { file });
	}
	const entries = parseDoneList(text, (id) => {
		const parsed = parseTicketId(config, id);
		return parsed.ok ? parsed.id : id;
	});
	const outcomes: DoneOutcome[] = [];
	for (const entry of entries) {
		let outcome: DoneOutcome;
		try {
			outcome = await closeEntry(entry, config, localConfig, force);
		} catch (error) {
			const { code, message } = classify(error);
			outcome = failed(entry.id, message, code);
		}
		outcomes.push(outcome);
		await endRecords([outcome], config, localConfig);
	}
	printBatchSummary(outcomes);
	result({ tickets: outcomes.map(outcomeData), commit: null, message: null });
	exitOnFailures(outcomes);
}

async function doneJob() {
	const args = process.argv.slice(2);

	if (args.includes("--help") || args.includes("-h")) {
		printHelp();
		process.exit(0);
	}

	const {
		issueIds: argIssueIds,
		message: argMessage,
		fromRemote,
		commit: commitRef,
		repo,
		list,
		force,
	} = parseArgs(args);

	const config = await loadConfig();
	const localConfig = await loadLocalConfig();
	if (list !== undefined) return doneList(list, config, localConfig, force);
	const data = await loadCycleData();

	let issueIds = resolveTicketInputs(config, argIssueIds);
	if (fromRemote) {
		if (issueIds.length === 0) {
			fail("usage", "--from-remote requires an issue ID.");
		}
	} else {
		if (!data) fail("not_found", "No cycle data found. Run 'ttt sync' first.");
		if (issueIds.length === 0) {
			issueIds = [await pickInProgressTask(data)];
		}
	}

	// A checkout's HEAD is not evidence for the ticket being closed.
	const commit = commitRef
		? getLatestCommit({ ref: commitRef, cwd: repo })
		: null;
	if (commitRef && !commit) {
		fail(
			"not_found",
			`Cannot read commit ${commitRef} from ${repo ?? "the current directory"}. Nothing was changed.`,
			{ commit: commitRef },
		);
	}

	// Resolve every ticket before asking for a message or changing anything.
	// `outcomes` keeps the order the tickets were given in.
	const outcomes: DoneOutcome[] = [];
	const pending: { index: number; task: Task }[] = [];
	for (const [index, issueId] of issueIds.entries()) {
		const resolved = await resolveTask(issueId, {
			config,
			localConfig,
			data,
			fromRemote,
		});
		if ("task" in resolved) pending.push({ index, task: resolved.task });
		else {
			outcomes[index] =
				"failure" in resolved ? resolved.failure : resolved.already;
		}
	}
	// A wrong ID in the batch stops it before any ticket moves
	const unresolved = outcomes.filter((o) => o?.kind === "failed");
	if (unresolved.length > 0) {
		fail(
			batchCode(failedItems(unresolved).map((item) => item.code)),
			`Cannot complete ${unresolved.map((o) => o.id).join(", ")}. Nothing was changed.`,
			{ tickets: unresolved.map(outcomeData), items: failedItems(unresolved) },
		);
	}

	// A ticket a local work order holds is its writer's to close (D1)
	const resolvedIds = [
		...pending.map((p) => p.task.id),
		...outcomes.filter((o) => o?.kind === "already-done").map((o) => o.id),
	];
	const held: { id: string; order: string }[] = [];
	for (const id of resolvedIds) {
		const order = await orderHolding(id, force);
		if (!order) continue;
		held.push({ id, order: order.id });
		console.error(
			force
				? `⚠️ ${describeHeld(order, id)} Completing it anyway (--force).`
				: `Error: ${describeHeld(order, id)}`,
		);
	}
	if (held.length > 0 && !force) {
		fail(
			"refused",
			"Pass --force to complete it anyway. Nothing was changed.",
			{ held },
		);
	}

	// A ticket whose work-store record is bound to another source is not
	// this workspace's to close (work-store spec §7)
	const crossed: { id: string; reason: string }[] = [];
	for (const id of resolvedIds) {
		const reason = await crossSourceOf(config, id, "close");
		if (!reason) continue;
		crossed.push({ id, reason });
		console.error(`Error: ${id}: ${reason}`);
	}
	if (crossed.length > 0) {
		fail(
			"refused",
			`Not closed: ${crossed.map((c) => c.id).join(", ")} is bound to another source in the work store. Nothing was changed.`,
			{ crossSource: crossed },
		);
	}

	// Get AI summary message, shared by every ticket in the run
	let promptMessage = argMessage || "";
	if (pending.length > 0 && !promptMessage && canPrompt()) {
		promptMessage = await input({
			message: "🔧 修復說明 (如何解決此問題):",
		});
	}

	// One failing ticket must not stop the rest of the batch
	const run: DoneRun = {
		config,
		localConfig,
		data,
		fromRemote,
		commit,
		promptMessage,
	};
	for (const [index, outcome] of outcomes.entries()) {
		if (outcome?.kind !== "already-done") continue;
		outcomes[index] = await ensureCompletionComment(outcome, run);
	}
	for (const { index, task } of pending) {
		try {
			outcomes[index] = await completeTask(task, run);
		} catch (error) {
			outcomes[index] = failed(
				task.id,
				error instanceof Error ? error.message : String(error),
				classify(error).code,
			);
		}
	}

	await endRecords(outcomes, config, localConfig);

	if (outcomes.length === 1) {
		const [outcome] = outcomes;
		if (outcome.kind === "done") {
			printSingleSummary(outcome.task, commit, promptMessage);
		} else if (outcome.kind === "already-done") {
			console.log(describeOutcome(outcome));
		}
	} else {
		printBatchSummary(outcomes);
	}

	result({
		tickets: outcomes.map(outcomeData),
		commit: commit
			? {
					hash: commit.fullHash,
					shortHash: commit.shortHash,
					message: commit.message,
					url: commit.commitUrl,
				}
			: null,
		message: promptMessage || null,
	});
	exitOnFailures(outcomes);
}

doneJob().catch(reportError);
