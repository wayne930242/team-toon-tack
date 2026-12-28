/**
 * `ttt sync` on Linear: cycle, workflow states, push (--update), fetch,
 * convert, merge, save.
 */

import type { LinearClient } from "@linear/sdk";
import {
	type Config,
	type CycleData,
	type CycleInfo,
	getLinearClient,
	getTeamId,
	type LocalConfig,
	loadCycleData,
	saveConfig,
	type Task,
	withRetry,
} from "../../utils.js";
import {
	findLinearIssue,
	isLinearAbsent,
	isoOrUndefined,
} from "../adapters/linear-adapter.js";
import { clearAllOutput, ensureOutputDir } from "../files.js";
import { fetchIssuesPaged, MAX_FETCHED_ISSUES } from "../linear.js";
import { bindingFor, bindStore } from "../local/binding.js";
import { boardStore } from "../local/store.js";
import { fail, failedWrite } from "../machine/index.js";
import { isClosedStatus, syncTransitions } from "../ticket-state.js";
import { type ListedIssue, readIssueBatches } from "./linear-details.js";
import type { SourceRead, SyncOptions } from "./merge.js";
import {
	announcePush,
	pushLocalStatuses,
	type SourceState,
	updateTarget,
} from "./push.js";
import {
	type KeptWork,
	keepLocalWork,
	pastPush,
	type Reread,
	readTickets,
	type SyncQuery,
	type SyncRun,
	saveReads,
	syncQuery,
} from "./run.js";

/** Linear types every state, so its name does not matter here. */
const isClosed = (state: { name: string; type: string }) =>
	isClosedStatus(state.name, state.type, "");

type ActiveCycle = Awaited<
	Awaited<ReturnType<LinearClient["team"]>>["activeCycle"]
>;

/**
 * The team's active cycle (undefined for a team without cycles) and its
 * key, which the work store's binding names it by.
 */
async function fetchActiveCycle(
	client: LinearClient,
	teamId: string,
): Promise<{ cycle: ActiveCycle; key?: string }> {
	process.stderr.write("Fetching latest cycle...\n");
	const team = await withRetry(() => client.team(teamId), {
		label: "fetch team",
	});
	const cycle = await withRetry(async () => team.activeCycle ?? undefined, {
		label: "fetch active cycle",
	});
	return { cycle, key: team.key };
}

/**
 * Bind the work store to the team and its QA teams by their keys. A QA team
 * Linear does not answer for is left out, with a note; the sync stands.
 */
async function bindLinearStore(
	client: LinearClient,
	config: Config,
	localConfig: LocalConfig,
	teamKey: string | undefined,
): Promise<void> {
	if (!teamKey) return;
	const keys = [teamKey];
	for (const qa of localConfig.qa_pm_teams ?? []) {
		const id = config.teams[qa.team]?.id;
		if (!id) continue;
		try {
			keys.push((await client.team(id)).key);
		} catch (error) {
			console.error(
				`⚠ QA team ${qa.team} is left out of the work store's binding: ${error instanceof Error ? error.message : error}`,
			);
		}
	}
	const want = bindingFor(config, localConfig, keys);
	if (want) await bindStore(boardStore(), want);
}

/**
 * Record the team's active cycle in config.toon, moving a changed one to
 * the history. Returns the cycle id and name, or none for a team without
 * cycles.
 */
async function resolveCycle(
	activeCycle: ActiveCycle,
	config: Config,
	existingData: CycleData | null,
): Promise<{ cycleId?: string; cycleName: string }> {
	if (!activeCycle) {
		console.log("No active cycle on this team — syncing without cycle filter.");
		return { cycleName: "No Cycle" };
	}

	const cycleId = activeCycle.id;
	const cycleName = activeCycle.name ?? `Cycle #${activeCycle.number}`;
	const newCycleInfo: CycleInfo = {
		id: cycleId,
		name: cycleName,
		start_date: activeCycle.startsAt?.toISOString().split("T")[0] ?? "",
		end_date: activeCycle.endsAt?.toISOString().split("T")[0] ?? "",
	};

	const oldCycleId = config.current_cycle?.id ?? existingData?.cycleId;

	if (oldCycleId && oldCycleId !== cycleId) {
		const oldCycleName =
			config.current_cycle?.name ?? existingData?.cycleName ?? "Unknown";
		console.log(`Cycle changed: ${oldCycleName} → ${cycleName}`);

		if (config.current_cycle) {
			config.cycle_history = config.cycle_history ?? [];
			config.cycle_history = config.cycle_history.filter(
				(c) => c.id !== config.current_cycle?.id,
			);
			config.cycle_history.unshift(config.current_cycle);
			if (config.cycle_history.length > 10) {
				config.cycle_history = config.cycle_history.slice(0, 10);
			}
		}

		config.current_cycle = newCycleInfo;
		await saveConfig(config);
		console.log("Config updated with new cycle (old cycle saved to history).");
	} else {
		if (!config.current_cycle || config.current_cycle.id !== cycleId) {
			config.current_cycle = newCycleInfo;
			await saveConfig(config);
		}
		console.log(`Current cycle: ${cycleName}`);
	}
	return { cycleId, cycleName };
}

/**
 * The one issue a single-ticket sync names, with its workflow state. One
 * Linear lacks exits 1 before anything is pushed or written.
 */
async function findSingleIssue(
	client: LinearClient,
	singleIssueId: string,
): Promise<ListedIssue & { stateId?: string }> {
	console.log(`Fetching issue ${singleIssueId}...`);
	const issue = await withRetry(() => findLinearIssue(client, singleIssueId), {
		label: `search ${singleIssueId}`,
	});
	if (!issue) {
		fail("not_found", `Issue ${singleIssueId} not found.`, {
			id: singleIssueId,
		});
	}
	return { id: issue.identifier, uuid: issue.id, stateId: issue.stateId };
}

/** The issues to sync: every one the query matches. */
async function fetchIssues(
	client: LinearClient,
	teamId: string,
	cycleId: string | undefined,
	query: SyncQuery,
): Promise<ListedIssue[]> {
	process.stderr.write(`Fetching issues ${query.description}...\n`);

	// Label and assignee are optional; cycle is skipped if the team has no
	// active cycle (Linear lets teams disable cycles entirely). No configured
	// user means team-wide sync.
	const issueFilter: Record<string, unknown> = {
		team: { id: { eq: teamId } },
	};
	if (cycleId) {
		issueFilter.cycle = { id: { eq: cycleId } };
	}
	if (query.statusNames) {
		issueFilter.state = { name: { in: query.statusNames } };
	}
	if (query.labels && query.labels.length > 0) {
		issueFilter.labels = { name: { in: query.labels } };
	}
	if (query.me.length > 0) {
		issueFilter.assignee = { email: { in: query.me } };
	}

	// Paginate so a large cycle isn't silently truncated to one page.
	const page = await fetchIssuesPaged(client, issueFilter, "fetch issues");

	if (page.truncated) {
		console.warn(
			`\nWarning: stopped at ${MAX_FETCHED_ISSUES} issues; more matched the filter.`,
		);
	}
	return page.nodes.map((n) => ({ id: n.identifier, uuid: n.id }));
}

/** A cached ticket the filter missed, as Linear has it now. */
async function rereadIssue(
	client: LinearClient,
	task: Task,
	index: number,
	total: number,
): Promise<Reread<ListedIssue>> {
	if (index % 10 === 0)
		process.stderr.write(
			`Checking cached tickets outside the filter: ${index + 1}/${total}...\n`,
		);
	try {
		const readAt = Date.now();
		const issue = await withRetry(() => client.issue(task.linearId), {
			label: `fetch ${task.id}`,
		});
		const { id: uuid, identifier: id } = issue;
		const state = await issue.state;
		if (!state || !isClosed(state)) return { open: { id, uuid } };
		const assignee = await issue.assignee;
		return {
			ended: {
				closed: true,
				type: state.type,
				created: isoOrUndefined(issue.createdAt),
				readAt,
				task: {
					...task,
					id,
					title: issue.title,
					status: state.name,
					assignee: assignee?.email,
					priority: issue.priority,
					url: issue.url,
				},
			},
		};
	} catch (error) {
		if (isLinearAbsent(error)) return null;
		throw error;
	}
}

export async function syncLinear(
	config: Config,
	localConfig: LocalConfig,
	options: SyncOptions,
): Promise<SourceRead[]> {
	const { shouldUpdate, singleIssueId, outputPath } = options;
	const client = getLinearClient();
	const teamId = getTeamId(config, localConfig.team);

	await ensureOutputDir(outputPath);
	// Clear previous output for full sync (not single-issue)
	if (!singleIssueId) {
		await clearAllOutput(outputPath);
	}

	// Phase 1: the active cycle, if the team uses cycles. cycle.toon is read
	// after the cycle query, as before the sync was split by source: a change
	// another command made meanwhile (a completion taken back) is what
	// --update pushes
	const { cycle: activeCycle, key: teamKey } = await fetchActiveCycle(
		client,
		teamId,
	);
	const existingData = await loadCycleData();
	const { cycleId, cycleName } = await resolveCycle(
		activeCycle,
		config,
		existingData,
	);

	// Phase 2: workflow states and the status mappings
	const workflowStates = await withRetry(
		() =>
			client.workflowStates({
				filter: { team: { id: { eq: teamId } } },
			}),
		{ label: "fetch workflow states" },
	);
	const stateMap = new Map(workflowStates.nodes.map((s) => [s.name, s.id]));
	const stateById = new Map(workflowStates.nodes.map((s) => [s.id, s]));
	/** An issue's state as the push reads it: its name and whether it is closed */
	const sourceState = (id: string, stateId?: string): SourceState => {
		const state = stateId ? stateById.get(stateId) : undefined;
		if (!state) throw new Error(`${id} has a workflow state this team lacks`);
		return {
			status: state.name,
			closed: isClosed(state),
		};
	};
	const statusTransitions = syncTransitions(config, localConfig, [
		...stateMap.keys(),
	]);

	// A single-ticket sync looks the ticket up before anything is pushed
	const single = singleIssueId
		? await findSingleIssue(client, singleIssueId)
		: undefined;

	// Phase 2.5: push local status changes (--update; in a single-ticket
	// sync, that ticket's only)
	const run: SyncRun = {
		config,
		localConfig,
		options,
		existing: existingData,
		transitions: statusTransitions,
	};
	if (shouldUpdate && existingData) {
		const toPush = single
			? existingData.tasks.filter((t) => t.id === single.id)
			: existingData.tasks;
		announcePush("Linear");
		run.pushed = await pushLocalStatuses(toPush, {
			sourceName: "Linear",
			// A single-ticket sync read the ticket in its lookup
			read: async (task) => {
				if (single) return sourceState(task.id, single.stateId);
				try {
					const issue = await withRetry(() => client.issue(task.linearId), {
						label: `fetch ${task.id}`,
					});
					return sourceState(task.id, issue.stateId);
				} catch (error) {
					if (isLinearAbsent(error)) return null;
					throw error;
				}
			},
			targetFor: (task) => updateTarget(task, statusTransitions, localConfig),
			statusId: (name) => stateMap.get(name),
			write: async (task, stateId) => {
				try {
					const payload = await withRetry(
						() => client.updateIssue(task.linearId, { stateId }),
						{ label: `update ${task.id}` },
					);
					if (!payload.success) {
						return {
							success: false,
							error: "Linear mutation returned success=false",
							errorCode: "refused",
						};
					}
					return { success: true };
				} catch (error) {
					return failedWrite(error);
				}
			},
		});
	}

	const synced = await pastPush(run, "Linear", async () => {
		// Phase 4: fetch the issues with full content
		const query = syncQuery(run);
		const listed = single
			? [single]
			: await fetchIssues(client, teamId, cycleId, query);
		// A full sync keeps local work that left the filter but is still open
		const kept: KeptWork<ListedIssue> = single
			? { open: [], ended: [], asIs: [] }
			: await keepLocalWork(run, listed, (task, index, total) =>
					rereadIssue(client, task, index, total),
				);
		const found = [...listed, ...kept.open];

		if (found.length === 0) {
			console.log(`No issues found in current cycle${query.labelDesc}.`);
		} else {
			console.log(`Found ${found.length} issues. Processing...`);
		}

		const reads = await readTickets(
			run,
			query.me,
			readIssueBatches(client, found, outputPath),
		);
		await saveReads(
			run,
			{ cycleId: cycleId ?? `team:${teamId}`, cycleName },
			reads,
			kept.asIs,
		);

		if (singleIssueId) {
			console.log(`\n✅ Synced issue ${singleIssueId}.`);
		} else {
			console.log(
				`\n✅ Synced ${reads.length + kept.asIs.length} tasks for ${cycleName}.`,
			);
		}
		return [...reads, ...kept.ended];
	});
	await bindLinearStore(client, config, localConfig, teamKey);
	return synced;
}
