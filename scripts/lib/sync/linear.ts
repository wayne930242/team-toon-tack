/**
 * `ttt sync` on Linear: the team's cycle and workflow states, and the reads
 * and the write the sync (run.ts) works through.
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
import type { SourceWrite } from "../adapters/types.js";
import { fetchIssuesPaged, MAX_FETCHED_ISSUES } from "../linear.js";
import { bindingFor, bindStore } from "../local/binding.js";
import { boardStore } from "../local/store.js";
import { failedWrite } from "../machine/index.js";
import { closedAs, syncTransitions } from "../ticket-state.js";
import { type ListedIssue, readIssueBatches } from "./linear-details.js";
import type { SourceRead, SyncOptions } from "./merge.js";
import { openOutput, runSync, type SyncQuery } from "./run.js";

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
	return page.nodes.map((n) => ({ id: n.identifier, sourceId: n.id }));
}

/** What `read` gives; null when Linear says there is no such ticket. */
async function orAbsent<T>(read: Promise<T>): Promise<T | null> {
	try {
		return await read;
	} catch (error) {
		if (isLinearAbsent(error)) return null;
		throw error;
	}
}

const readIssue = (client: LinearClient, task: Task) =>
	withRetry(() => client.issue(task.linearId), { label: `fetch ${task.id}` });

async function moveIssue(
	client: LinearClient,
	task: Task,
	stateId: string,
): Promise<SourceWrite> {
	try {
		const payload = await withRetry(
			() => client.updateIssue(task.linearId, { stateId }),
			{ label: `update ${task.id}` },
		);
		return payload.success
			? { success: true }
			: {
					success: false,
					error: "Linear mutation returned success=false",
					errorCode: "refused",
				};
	} catch (error) {
		return failedWrite(error);
	}
}

/** A cached ticket the filter missed; whole only when it is closed. */
async function rereadIssue(
	client: LinearClient,
	task: Task,
): Promise<ListedIssue> {
	const readAt = Date.now();
	const issue = await readIssue(client, task);
	const { id: sourceId, identifier: id } = issue;
	const state = await issue.state;
	if (!state || !closedAs(state.type)) return { id, sourceId };
	const assignee = await issue.assignee;
	return {
		id,
		sourceId,
		readAt,
		issue: {
			id,
			sourceId,
			title: issue.title,
			status: state.name,
			statusType: state.type,
			createdAt: isoOrUndefined(issue.createdAt),
			assignees: assignee?.email ? [assignee.email] : [],
			priority: issue.priority,
			labels: [],
			url: issue.url,
		},
	};
}

export async function syncLinear(
	config: Config,
	localConfig: LocalConfig,
	options: SyncOptions,
): Promise<SourceRead[]> {
	const client = getLinearClient();
	const teamId = getTeamId(config, localConfig.team);
	await openOutput(options);

	// cycle.toon is read after the cycle query, as before the sync was split
	// by source: a change another command made meanwhile (a completion taken
	// back) is what --update pushes
	const { cycle: activeCycle, key: teamKey } = await fetchActiveCycle(
		client,
		teamId,
	);
	const existing = await loadCycleData();
	const { cycleId, cycleName } = await resolveCycle(
		activeCycle,
		config,
		existing,
	);

	const { nodes: states } = await withRetry(
		() =>
			client.workflowStates({
				filter: { team: { id: { eq: teamId } } },
			}),
		{ label: "fetch workflow states" },
	);
	const statusIds = new Map(states.map((s) => [s.name, s.id]));
	const transitions = syncTransitions(config, localConfig, [
		...statusIds.keys(),
	]);

	const reads = await runSync<ListedIssue>(
		{ config, localConfig, options, existing, transitions },
		{
			words: {
				one: "issue",
				many: "issues",
				none: "No issues found in current cycle",
				synced: `tasks for ${cycleName}`,
			},
			cycle: { cycleId: cycleId ?? `team:${teamId}`, cycleName },
			find: async (id) => {
				const issue = await withRetry(() => findLinearIssue(client, id), {
					label: `search ${id}`,
				});
				return issue && { id, sourceId: issue.id, stateId: issue.stateId };
			},
			isCopy: (task, { id }) => task.id === id,
			state: async (task, single) => {
				const issue = single ?? (await orAbsent(readIssue(client, task)));
				if (!issue) return null;
				const state = states.find((s) => s.id === issue.stateId);
				if (!state) {
					throw new Error(`${task.id} has a workflow state this team lacks`);
				}
				return { status: state.name, statusType: state.type };
			},
			writer: async () => ({
				statusIds,
				write: (task, stateId) => moveIssue(client, task, stateId),
			}),
			list: async (query, single) =>
				single ? [single.ticket] : fetchIssues(client, teamId, cycleId, query),
			reread: (task, index, total) => {
				if (index % 10 === 0)
					process.stderr.write(
						`Checking cached tickets outside the filter: ${index + 1}/${total}...\n`,
					);
				return orAbsent(rereadIssue(client, task));
			},
			read: (issues) => readIssueBatches(client, issues, options.outputPath),
		},
	);
	await bindLinearStore(client, config, localConfig, teamKey);
	return reads;
}
