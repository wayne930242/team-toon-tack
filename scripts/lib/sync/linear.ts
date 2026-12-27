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
	getUserIdentities,
	type LocalConfig,
	loadCycleData,
	type StatusTransitions,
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
import {
	getSyncStatuses,
	isClosedStatus,
	localStatusOf,
} from "../status-helpers.js";
import { readIssueBatches, readIssueContent } from "./linear-details.js";
import {
	isLocalWork,
	recordPushedReviews,
	type SourceRead,
	type SyncOptions,
	saveSynced,
} from "./merge.js";
import {
	announcePush,
	awaitsPush,
	cachedAwaitsPush,
	type PushResult,
	pushLocalStatuses,
	reportPushFailures,
	type SourceState,
	updateTarget,
} from "./push.js";

export { isLocalWork, type SyncOptions } from "./merge.js";

const DEFAULT_TRANSITIONS: StatusTransitions = {
	todo: "Todo",
	in_progress: "In Progress",
	done: "Done",
	testing: "Testing",
};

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
): Promise<{ id: string; identifier: string; stateId?: string }> {
	console.log(`Fetching issue ${singleIssueId}...`);
	const issue = await withRetry(() => findLinearIssue(client, singleIssueId), {
		label: `search ${singleIssueId}`,
	});
	if (!issue) {
		fail("not_found", `Issue ${singleIssueId} not found.`, {
			id: singleIssueId,
		});
	}
	return issue;
}

/** The issues to sync: every one the filter matches. */
async function fetchIssues(
	client: LinearClient,
	filterParts: {
		teamId: string;
		cycleId?: string;
		syncAll: boolean;
		syncStatuses: string[];
		filterLabels?: string[];
		userEmails: string[];
		description: string;
	},
): Promise<Array<{ id: string; identifier: string }>> {
	const { teamId, cycleId, syncAll, syncStatuses, filterLabels, userEmails } =
		filterParts;
	process.stderr.write(`Fetching issues ${filterParts.description}...\n`);

	// Label and assignee are optional; cycle is skipped if the team has no
	// active cycle (Linear lets teams disable cycles entirely). No configured
	// user means team-wide sync.
	const issueFilter: Record<string, unknown> = {
		team: { id: { eq: teamId } },
	};
	if (cycleId) {
		issueFilter.cycle = { id: { eq: cycleId } };
	}
	if (!syncAll) {
		issueFilter.state = { name: { in: syncStatuses } };
	}
	if (filterLabels && filterLabels.length > 0) {
		issueFilter.labels = { name: { in: filterLabels } };
	}
	if (userEmails.length > 0) {
		issueFilter.assignee = { email: { in: userEmails } };
	}

	// Paginate so a large cycle isn't silently truncated to one page.
	const page = await fetchIssuesPaged(client, issueFilter, "fetch issues");

	if (page.truncated) {
		console.warn(
			`\nWarning: stopped at ${MAX_FETCHED_ISSUES} issues; more matched the filter.`,
		);
	}
	return page.nodes;
}

/**
 * Local work a full sync's filter missed (sent to review, reassigned, moved
 * out of the cycle) that is still open at the source: it stays in
 * cycle.toon with its local fields, as does a ticket whose local status
 * waits for a push (`keep`). A ticket the lookup cannot read stays as it
 * is; one closed at the source, or gone, leaves, and the reads of the
 * closed ones (`ended`) end their work-store records.
 */
async function openLocalWork(
	client: LinearClient,
	existing: CycleData | null,
	fetched: Array<{ identifier: string }>,
	keep: (task: Task) => boolean,
): Promise<{
	nodes: Array<{ id: string; identifier: string }>;
	asIs: Task[];
	ended: SourceRead[];
}> {
	const have = new Set(fetched.map((n) => n.identifier));
	const nodes: Array<{ id: string; identifier: string }> = [];
	const asIs: Task[] = [];
	const ended: SourceRead[] = [];
	const missed = (existing?.tasks ?? []).filter(
		(task) => !have.has(task.id) && (isLocalWork(task) || keep(task)),
	);
	for (const [index, task] of missed.entries()) {
		if (index % 10 === 0)
			process.stderr.write(
				`Checking cached tickets outside the filter: ${index + 1}/${missed.length}...\n`,
			);
		try {
			const readAt = Date.now();
			const issue = await withRetry(() => client.issue(task.linearId), {
				label: `fetch ${task.id}`,
			});
			const state = await issue.state;
			if (state && isClosed(state)) {
				const assignee = await issue.assignee;
				ended.push({
					closed: true,
					type: state.type,
					created: isoOrUndefined(issue.createdAt),
					readAt,
					task: {
						...task,
						id: issue.identifier,
						title: issue.title,
						status: state.name,
						assignee: assignee?.email,
						priority: issue.priority,
						url: issue.url,
					},
				});
				continue;
			}
			nodes.push({ id: issue.id, identifier: issue.identifier });
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			if (isLinearAbsent(error)) continue;
			console.warn(
				`\nWarning: could not read ${task.id} (${message}); kept as it was.`,
			);
			asIs.push(task);
		}
	}
	return { nodes, asIs, ended };
}

export async function syncLinear(
	config: Config,
	localConfig: LocalConfig,
	options: SyncOptions,
): Promise<SourceRead[]> {
	const { shouldUpdate, syncAll, singleIssueId, outputPath } = options;
	const client = getLinearClient();
	const teamId = getTeamId(config, localConfig.team);

	await ensureOutputDir(outputPath);
	// Clear previous output for full sync (not single-issue)
	if (!singleIssueId) {
		await clearAllOutput(outputPath);
	}

	const excludedLabels = new Set(localConfig.exclude_labels ?? []);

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
	const statusTransitions = config.status_transitions || DEFAULT_TRANSITIONS;
	const pullMode = localConfig.status_source === "local" ? "local" : "remote";

	// A single-ticket sync looks the ticket up before anything is pushed
	const single = singleIssueId
		? await findSingleIssue(client, singleIssueId)
		: undefined;

	// Phase 2.5: push local status changes (--update; in a single-ticket
	// sync, that ticket's only)
	let pushed: PushResult | undefined;
	if (shouldUpdate && existingData) {
		const toPush = single
			? existingData.tasks.filter((t) => t.id === single.identifier)
			: existingData.tasks;
		announcePush("Linear");
		pushed = await pushLocalStatuses(toPush, {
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

	// What the sync read, for the work store (lib/bound)
	const reads: SourceRead[] = [];
	let ended: SourceRead[] = [];
	// A failure past the push still records the reviews it moved (F009)
	try {
		// Phase 4: fetch the issues with full content
		const filterLabels = localConfig.labels;
		const syncStatuses = getSyncStatuses(statusTransitions);
		const userEmails = getUserIdentities(config, localConfig);
		const labelDesc =
			filterLabels && filterLabels.length > 0
				? ` with labels: ${filterLabels.join(", ")}`
				: "";
		const assigneeDesc =
			userEmails.length > 0 ? ` assigned to ${userEmails.join(", ")}` : "";
		const statusDesc = syncAll
			? "all statuses"
			: `${syncStatuses.join("/")} status`;

		const fetched = single
			? [single]
			: await fetchIssues(client, {
					teamId,
					cycleId,
					syncAll,
					syncStatuses,
					filterLabels,
					userEmails,
					description: `(${statusDesc})${assigneeDesc}${labelDesc}`,
				});
		// A full sync keeps local work that left the filter but is still open
		const kept = singleIssueId
			? { nodes: [], asIs: [], ended: [] }
			: await openLocalWork(client, existingData, fetched, (task) =>
					awaitsPush(task, statusTransitions, localConfig, pushed?.failed),
				);
		ended = kept.ended;
		const nodes = [...fetched, ...kept.nodes];

		if (nodes.length === 0) {
			console.log(`No issues found in current cycle${labelDesc}.`);
		} else {
			console.log(`Found ${nodes.length} issues. Processing...`);
		}

		const mayAwaitPush = cachedAwaitsPush(
			existingData,
			statusTransitions,
			localConfig,
			pushed?.failed,
		);

		for await (const issue of readIssueBatches(client, nodes)) {
			const { state, parent } = issue;
			const labelNames = issue.labels.nodes.map((l) => l.name);

			// A ticket an excluded label hides is read only when its cached copy
			// waits for a push; the merge decides whether it stays
			const hidden = labelNames.some((name: string) =>
				excludedLabels.has(name),
			);
			if (hidden && !mayAwaitPush(issue.identifier)) continue;

			const { attachments, comments } = await readIssueContent(
				issue,
				outputPath,
			);

			// What the source says; the merge decides the local fields. A plain
			// sync never writes to the source (local changes go up with --update)
			const status = state ? state.name : "Unknown";
			reads.push({
				closed: state ? isClosed(state) : false,
				type: state?.type,
				created: issue.createdAt,
				readAt: issue.readAt,
				hidden,
				task: {
					id: issue.identifier,
					linearId: issue.id,
					title: issue.title,
					status,
					localStatus: localStatusOf(
						status,
						state?.type,
						statusTransitions,
						localConfig,
					),
					assignee: issue.assignee?.email,
					priority: issue.priority,
					labels: labelNames,
					description: issue.description ?? undefined,
					parentIssueId: parent ? parent.identifier : undefined,
					url: issue.url,
					attachments: attachments.length > 0 ? attachments : undefined,
					comments: comments.length > 0 ? comments : undefined,
				},
			});
		}

		await saveSynced(
			{ cycleId: cycleId ?? `team:${teamId}`, cycleName },
			{
				base: existingData,
				reads,
				keepAsIs: new Set(kept.asIs.map((t) => t.id)),
				singleIssueId,
				pushed,
				priorityOrder: config.priority_order,
				ctx: { mode: pullMode, transitions: statusTransitions, localConfig },
			},
		);

		if (singleIssueId) {
			console.log(`\n✅ Synced issue ${singleIssueId}.`);
		} else {
			console.log(
				`\n✅ Synced ${reads.length + kept.asIs.length} tasks for ${cycleName}.`,
			);
		}
	} catch (error) {
		await recordPushedReviews(existingData, pushed);
		throw error;
	}
	reportPushFailures(pushed, "Linear");
	await bindLinearStore(client, config, localConfig, teamKey);
	return [...reads, ...ended];
}
