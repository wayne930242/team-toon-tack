/**
 * `ttt sync` on Linear: cycle, workflow states, push (--update), fetch,
 * convert, merge, save.
 */
import type { Issue, LinearClient } from "@linear/sdk";
import {
	type Attachment,
	type Comment,
	type Config,
	type CycleData,
	type CycleInfo,
	getLinearClient,
	getTeamId,
	getUserEmails,
	type LocalConfig,
	loadCycleData,
	type StatusTransitions,
	saveConfig,
	type Task,
	withRetry,
} from "../../utils.js";
import { isLinearAbsent } from "../adapters/linear-adapter.js";
import {
	clearAllOutput,
	clearIssueImages,
	downloadLinearImage,
	ensureOutputDir,
	isLinearImageUrl,
} from "../files.js";
import { fetchIssuesPaged, MAX_FETCHED_ISSUES } from "../linear.js";
import { getSyncStatuses, mapRemoteToLocalStatus } from "../status-helpers.js";
import { downloadEmbeddedImages } from "./images.js";
import { recordPushedReviews, type SourceRead, saveSynced } from "./merge.js";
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

export interface SyncOptions {
	shouldUpdate: boolean;
	syncAll: boolean;
	singleIssueId?: string;
	outputPath: string;
}

const DEFAULT_TRANSITIONS: StatusTransitions = {
	todo: "Todo",
	in_progress: "In Progress",
	done: "Done",
	testing: "Testing",
};

type ActiveCycle = Awaited<
	Awaited<ReturnType<LinearClient["team"]>>["activeCycle"]
>;

/** The team's active cycle, or undefined for a team without cycles. */
async function fetchActiveCycle(
	client: LinearClient,
	teamId: string,
): Promise<ActiveCycle> {
	console.log("Fetching latest cycle...");
	const team = await withRetry(() => client.team(teamId), {
		label: "fetch team",
	});
	return withRetry(async () => team.activeCycle ?? undefined, {
		label: "fetch active cycle",
	});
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
	const searchResult = await withRetry(
		() => client.searchIssues(singleIssueId),
		{ label: `search ${singleIssueId}` },
	);
	const matchingIssue = searchResult.nodes.find(
		(i) => i.identifier === singleIssueId,
	);

	if (!matchingIssue) {
		console.error(`Issue ${singleIssueId} not found.`);
		process.exit(1);
	}
	return matchingIssue;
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
	console.log(`Fetching issues ${filterParts.description}...`);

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

/** Local work: a ticket this machine holds in progress or in review. */
export function isLocalWork(task: Task): boolean {
	return task.localStatus === "in-progress" || task.localStatus === "in-review";
}

/**
 * Local work a full sync's filter missed (sent to review, reassigned, moved
 * out of the cycle) that is still open at the source: it stays in
 * cycle.toon with its local fields, as does a ticket whose local status
 * waits for a push (`keep`). A ticket the lookup cannot read stays as it
 * is; one closed at the source, or gone, leaves.
 */
async function openLocalWork(
	client: LinearClient,
	existing: CycleData | null,
	fetched: Array<{ identifier: string }>,
	keep: (task: Task) => boolean,
): Promise<{ nodes: Array<{ id: string; identifier: string }>; asIs: Task[] }> {
	const have = new Set(fetched.map((n) => n.identifier));
	const nodes: Array<{ id: string; identifier: string }> = [];
	const asIs: Task[] = [];
	for (const task of existing?.tasks ?? []) {
		if (have.has(task.id) || !(isLocalWork(task) || keep(task))) continue;
		try {
			const issue = await withRetry(() => client.issue(task.linearId), {
				label: `fetch ${task.id}`,
			});
			const state = await issue.state;
			if (state?.type === "completed" || state?.type === "canceled") continue;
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
	return { nodes, asIs };
}

/** Read one issue with its assignee and labels. */
async function readIssue(
	client: LinearClient,
	issueNode: { id: string; identifier: string },
) {
	// Fetch full issue to get all relations (searchIssues returns IssueSearchResult which lacks some methods)
	const issueLabel = issueNode.identifier;
	const issue: Issue = await withRetry(() => client.issue(issueNode.id), {
		label: `fetch ${issueLabel}`,
	});

	const assignee = await withRetry(() => Promise.resolve(issue.assignee), {
		label: `fetch ${issueLabel} assignee`,
	});

	const labels = await withRetry(() => issue.labels(), {
		label: `fetch ${issueLabel} labels`,
	});
	const labelNames = labels.nodes.map((l: { name: string }) => l.name);

	return { issue, issueLabel, assigneeEmail: assignee?.email, labelNames };
}

/** Read the rest of one issue and download its images. */
async function readIssueDetails(
	issue: Issue,
	issueLabel: string,
	outputPath: string,
) {
	const state = await withRetry(() => Promise.resolve(issue.state), {
		label: `fetch ${issueLabel} state`,
	});
	const parent = await withRetry(() => Promise.resolve(issue.parent), {
		label: `fetch ${issueLabel} parent`,
	});
	const attachmentsData = await withRetry(() => issue.attachments(), {
		label: `fetch ${issueLabel} attachments`,
	});
	const commentsData = await withRetry(() => issue.comments(), {
		label: `fetch ${issueLabel} comments`,
	});

	// Clear old images for this issue before downloading new ones
	await clearIssueImages(outputPath, issue.identifier);

	// Build attachments list and download Linear images
	const attachments: Attachment[] = [];
	for (const a of attachmentsData.nodes as Array<{
		id: string;
		title: string;
		url: string;
		sourceType?: string | null;
	}>) {
		const attachment: Attachment = {
			id: a.id,
			title: a.title,
			url: a.url,
			sourceType: a.sourceType ?? undefined,
		};

		// Download Linear domain images
		if (isLinearImageUrl(a.url)) {
			const localPath = await downloadLinearImage(
				a.url,
				issue.identifier,
				a.id,
				outputPath,
			);
			if (localPath) {
				attachment.localPath = localPath;
			}
		}

		attachments.push(attachment);
	}

	const comments: Comment[] = await Promise.all(
		commentsData.nodes.map(async (c) => {
			const user = await withRetry(() => Promise.resolve(c.user), {
				label: `fetch ${issueLabel} comment user`,
			});
			return {
				id: c.id,
				body: c.body,
				createdAt: c.createdAt.toISOString(),
				user: user?.displayName ?? user?.email,
			};
		}),
	);

	await downloadEmbeddedImages(
		[
			issue.description ?? undefined,
			...comments
				.map((comment) => comment.body)
				.filter((body): body is string => Boolean(body)),
		],
		issue.identifier,
		attachments,
		outputPath,
		downloadLinearImage,
		"Embedded",
		"description",
		isLinearImageUrl,
	);

	return { state, parent, attachments, comments };
}

export async function syncLinear(
	config: Config,
	localConfig: LocalConfig,
	options: SyncOptions,
): Promise<void> {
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
	const activeCycle = await fetchActiveCycle(client, teamId);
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
			closed: state.type === "completed" || state.type === "canceled",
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
						throw new Error("Linear mutation returned success=false");
					}
					return { success: true };
				} catch (error) {
					return { success: false, error };
				}
			},
		});
	}

	// A failure past the push still records the reviews it moved (F009)
	try {
		// Phase 4: fetch the issues with full content
		const filterLabels = localConfig.labels;
		const syncStatuses = getSyncStatuses(statusTransitions);
		const userEmails = await getUserEmails();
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
			? { nodes: [], asIs: [] }
			: await openLocalWork(client, existingData, fetched, (task) =>
					awaitsPush(task, statusTransitions, localConfig, pushed?.failed),
				);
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
		const reads: SourceRead[] = [];
		let processedCount = 0;

		for (const issueNode of nodes) {
			processedCount++;
			process.stdout.write(
				`\r  Processing ${processedCount}/${nodes.length}...`,
			);

			const { issue, issueLabel, assigneeEmail, labelNames } = await readIssue(
				client,
				issueNode,
			);

			// A ticket an excluded label hides is read only when its cached copy
			// waits for a push; the merge decides whether it stays
			const hidden = labelNames.some((name: string) =>
				excludedLabels.has(name),
			);
			if (hidden && !mayAwaitPush(issueLabel)) continue;

			const { state, parent, attachments, comments } = await readIssueDetails(
				issue,
				issueLabel,
				outputPath,
			);

			// What the source says; the merge decides the local fields. A plain
			// sync never writes to the source (local changes go up with --update)
			const status = state ? state.name : "Unknown";
			const closed = state?.type === "completed" || state?.type === "canceled";
			reads.push({
				closed,
				hidden,
				task: {
					id: issue.identifier,
					linearId: issue.id,
					title: issue.title,
					status,
					localStatus:
						state?.type === "completed"
							? "completed"
							: mapRemoteToLocalStatus(status, statusTransitions, localConfig),
					assignee: assigneeEmail,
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
}
