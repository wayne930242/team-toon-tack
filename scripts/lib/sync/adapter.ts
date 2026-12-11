/**
 * `ttt sync` through a source adapter, for sources whose sync is the same
 * phases (Trello, and the forges): push (--update), fetch, keep local work,
 * convert, merge, save. A source plugs its own parts in as hooks: its
 * names, the cycle it stands in for, and what it downloads per ticket.
 */
import {
	type Attachment,
	type Comment,
	type Config,
	getUserIdentities,
	type LocalConfig,
	loadCycleData,
	type Task,
	type TaskSourceType,
} from "../../utils.js";
import { createAdapter, type SourceIssue } from "../adapters/index.js";
import { NO_CLAIMER, type SourceCycle } from "../adapters/types.js";
import { clearAllOutput, clearIssueImages, ensureOutputDir } from "../files.js";
import { MAX_FETCHED_ISSUES } from "../linear-paging.js";
import { classify, exitAs, fail, TttError } from "../machine/index.js";
import { assigneeFields } from "../remote-task.js";
import { getSyncStatuses, mapRemoteToLocalStatus } from "../status-helpers.js";
import { recordCurrentCycle } from "./cycle.js";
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
	updateTarget,
} from "./push.js";

/** One issue past the cap is asked for, so a cut-off list is known. */
export const FETCH_LIMIT = MAX_FETCHED_ISSUES + 1;

/** At most the cap; warns, as Linear's sync does, when more matched. */
export function capFetched(issues: SourceIssue[]): SourceIssue[] {
	if (issues.length <= MAX_FETCHED_ISSUES) return issues;
	console.warn(
		`\nWarning: stopped at ${MAX_FETCHED_ISSUES} issues; more matched the filter.`,
	);
	return issues.slice(0, MAX_FETCHED_ISSUES);
}

export interface AdapterSyncHooks {
	/** The source's name in messages ("Pushed 3 status updates to Trello.") */
	sourceName: string;
	sourceType: TaskSourceType;
	/** What one ticket and several are called ("card", "cards") */
	noun: { one: string; many: string };
	/** Lines printed when the adapter cannot connect */
	connectionHelp: string[];
	/** The cycle a source without cycles stands in for (a board, a repo) */
	cycleOf: (
		teamId: string,
		teamName: string | undefined,
	) => {
		cycleId: string;
		cycleName: string;
	};
	currentCycle?: (teamId: string) => Promise<SourceCycle | null>;
	/** Identifier reads already include the detail; use the fresh read after a push. */
	singleReadIsFull?: boolean;
	/**
	 * Download one ticket's files next to its attachments (setting their
	 * localPath); absent when the source keeps none
	 */
	downloadFiles?: (
		issue: SourceIssue,
		full: SourceIssue | null,
		attachments: Attachment[],
		comments: Comment[],
		outputPath: string,
	) => Promise<void>;
}

export async function syncThroughAdapter(
	config: Config,
	localConfig: LocalConfig,
	options: SyncOptions,
	hooks: AdapterSyncHooks,
) {
	const { shouldUpdate, syncAll, singleIssueId, outputPath } = options;
	const { sourceName, noun } = hooks;

	// Create adapter
	const adapter = createAdapter(config);

	// Validate connection
	try {
		await adapter.validateConnection();
	} catch (error) {
		// The refusal's own code: 401/403 are credentials, 5xx the source
		const { code, message } = classify(error);
		console.error(`Error: Failed to connect to ${sourceName}: ${message}`);
		for (const line of hooks.connectionHelp) console.error(line);
		exitAs(code, `Failed to connect to ${sourceName}: ${message}`);
	}

	// Ensure output directory exists
	await ensureOutputDir(outputPath);

	// Clear previous output for full sync (not single-issue)
	if (!singleIssueId) {
		await clearAllOutput(outputPath);
	}

	// Build excluded labels set
	const excludedLabels = new Set(localConfig.exclude_labels ?? []);

	// Get team (board) ID
	const teamId = config.teams[localConfig.team]?.id;
	if (!teamId) {
		fail("not_found", `Error: Team "${localConfig.team}" not found in config.`);
	}

	// Get status transitions
	const statusTransitions = config.status_transitions || {
		todo: "Todo",
		in_progress: "In Progress",
		done: "Done",
	};
	const syncStatuses = getSyncStatuses(statusTransitions);
	const pullMode = localConfig.status_source === "local" ? "local" : "remote";

	// Load existing data
	const existingData = await loadCycleData();
	const cycleScope =
		hooks.currentCycle && !singleIssueId
			? await recordCurrentCycle(
					config,
					await hooks.currentCycle(teamId),
					existingData,
					{ clearWhenNone: true },
				)
			: undefined;
	const isClosed = (issue: SourceIssue) =>
		issue.closed ?? issue.status === statusTransitions.done;

	// A single-ticket sync looks the ticket up before anything is pushed:
	// one the source lacks, or a failed lookup, exits 1 and changes nothing
	let singleIssue: SourceIssue | null = null;
	if (singleIssueId) {
		console.log(`Fetching ${noun.one} ${singleIssueId}...`);
		// A lookup that fails throws: the sync exits 1 and changes nothing
		singleIssue = await adapter.searchIssue(singleIssueId);
		if (!singleIssue) {
			fail("not_found", `${capitalize(noun.one)} ${singleIssueId} not found.`, {
				id: singleIssueId,
			});
		}
	}

	// Phase 1: Push local status changes if --update (in a single-ticket
	// sync, that ticket's only)
	let pushed: PushResult | undefined;
	if (shouldUpdate && existingData) {
		const toPush = singleIssue
			? existingData.tasks.filter(
					(t) =>
						t.id === singleIssue.id ||
						(t.sourceId ?? t.linearId) === singleIssue.sourceId,
				)
			: existingData.tasks;
		announcePush(sourceName);
		// Status ids come from the source
		const statuses = await adapter.getStatuses(teamId);
		const statusIdMap = new Map(statuses.map((s) => [s.name, s.id]));
		// A source with its own claim write claims an in-progress push
		const claimId = statusIdMap.get(statusTransitions.in_progress);
		const [me] = getUserIdentities(config, localConfig);
		pushed = await pushLocalStatuses(toPush, {
			sourceName,
			// A single-ticket sync read the ticket in its lookup
			read: async (task) => {
				const read =
					singleIssue ??
					(await adapter.getIssue(task.sourceId ?? task.linearId));
				return (
					read && {
						status: read.status,
						closed: isClosed(read),
					}
				);
			},
			targetFor: (task) => updateTarget(task, statusTransitions, localConfig),
			statusId: (name) => statusIdMap.get(name),
			write: async (task, statusId) => {
				const sourceId = task.sourceId ?? task.linearId;
				if (!adapter.claimIssue || statusId !== claimId) {
					return adapter.updateIssueStatus(sourceId, statusId);
				}
				// A claim needs a claimer: a bare label would fake one
				if (!me) {
					return { success: false, error: NO_CLAIMER, errorCode: "refused" };
				}
				const claim = await adapter.claimIssue({ id: task.id, sourceId }, me);
				if (claim.kind === "claimed" || claim.kind === "reclaimed") {
					return { success: true };
				}
				return claim.kind === "contested"
					? {
							success: false,
							error: `contested by ${claim.by}`,
							errorCode: "conflict",
						}
					: {
							success: false,
							error: claim.reason,
							errorCode: claim.errorCode ?? "refused",
						};
			},
		});
	}

	// A failure past the push still records the reviews it moved (F009)
	try {
		// Phase 2: Fetch issues
		const statusDesc = syncAll
			? "all statuses"
			: `${syncStatuses.join("/")} status`;
		const filterLabels = localConfig.labels;
		const userEmails = getUserIdentities(config, localConfig);
		const labelDesc =
			filterLabels && filterLabels.length > 0
				? ` with labels: ${filterLabels.join(", ")}`
				: "";
		const assigneeDesc =
			userEmails.length > 0 ? ` assigned to ${userEmails.join(", ")}` : "";
		console.log(
			`Fetching ${noun.many} (${statusDesc})${assigneeDesc}${labelDesc}...`,
		);

		let issues: SourceIssue[];
		// Local work the lookup could not read: kept as it was
		const keptAsIs: Task[] = [];
		if (singleIssue) {
			// A ticket the push just moved is read again for its new status
			const moved = pushed && pushed.pushed > 0;
			const observed = moved
				? await adapter.getIssue(singleIssue.sourceId)
				: null;
			if (hooks.singleReadIsFull && moved && !observed) {
				throw new TttError(
					"not_found",
					`${singleIssue.id} was updated at ${sourceName}, but is not found after the write; cycle.toon keeps its previous copy. Run 'ttt sync ${singleIssue.id}' to check it.`,
				);
			}
			issues = [observed ?? singleIssue];
		} else {
			issues = capFetched(
				await adapter.getIssues({
					teamId,
					cycleId: cycleScope?.cycleId,
					statusNames: syncAll ? undefined : syncStatuses,
					labelNames: filterLabels,
					assigneeEmails: userEmails.length > 0 ? userEmails : undefined,
					excludeLabels: localConfig.exclude_labels,
					limit: FETCH_LIMIT,
				}),
			);
			// Local work that left the filter (sent to review), or a ticket
			// whose local status waits for a push, stays while it is open
			const have = new Set(issues.map((i) => i.id));
			for (const task of existingData?.tasks ?? []) {
				const keep =
					isLocalWork(task) ||
					awaitsPush(task, statusTransitions, localConfig, pushed?.failed);
				if (have.has(task.id) || !keep) continue;
				try {
					const read = await adapter.getIssue(task.sourceId ?? task.linearId);
					if (read && !isClosed(read)) issues.push(read);
				} catch (error) {
					const message =
						error instanceof Error ? error.message : String(error);
					console.warn(
						`\nWarning: could not read ${task.id} (${message}); kept as it was.`,
					);
					keptAsIs.push(task);
				}
			}
		}

		if (issues.length === 0) {
			console.log(`No ${noun.many} found${labelDesc}.`);
		} else {
			console.log(`Found ${issues.length} ${noun.many}. Processing...`);
		}

		// Phase 3: Convert to tasks
		const mayAwaitPush = cachedAwaitsPush(
			existingData,
			statusTransitions,
			localConfig,
			pushed?.failed,
		);
		const reads: SourceRead[] = [];
		let processedCount = 0;
		const totalIssues = issues.length;

		for (const issue of issues) {
			processedCount++;
			process.stdout.write(
				`\r  Processing ${processedCount}/${totalIssues}...`,
			);

			// A ticket an excluded label hides is read only when its cached
			// copy waits for a push; the merge decides whether it stays
			const hidden = issue.labels.some((name) => excludedLabels.has(name));
			if (hidden && !mayAwaitPush(issue.id)) continue;

			// Fetch full issue details (comments, attachments) per ticket
			const fullIssue =
				hooks.singleReadIsFull && (singleIssue || issue.comments !== undefined)
					? issue
					: await adapter.getIssue(issue.sourceId);
			const comments: Comment[] =
				fullIssue?.comments?.map((c) => ({ ...c })) ?? [];
			const attachments: Attachment[] =
				fullIssue?.attachments?.map((a) => ({
					id: a.id,
					title: a.title,
					url: a.url,
					sourceType: a.sourceType,
				})) ?? [];

			await clearIssueImages(outputPath, issue.id);
			await hooks.downloadFiles?.(
				issue,
				fullIssue,
				attachments,
				comments,
				outputPath,
			);

			// What the source says; the merge decides the local fields
			reads.push({
				closed: isClosed(issue),
				hidden,
				task: {
					id: issue.id,
					linearId: issue.sourceId, // For backwards compatibility
					sourceId: issue.sourceId,
					sourceType: hooks.sourceType,
					title: issue.title,
					status: issue.status,
					localStatus: issue.closed
						? "completed"
						: mapRemoteToLocalStatus(
								issue.status,
								statusTransitions,
								localConfig,
							),
					...assigneeFields(issue, userEmails),
					...(issue.ref ? { ref: { ...issue.ref } } : {}),
					priority: issue.priority,
					labels: issue.labels,
					description: issue.description,
					parentIssueId: fullIssue?.parentIssueId ?? issue.parentIssueId,
					...(issue.estimate !== undefined ? { points: issue.estimate } : {}),
					url: issue.url,
					attachments: attachments.length > 0 ? attachments : undefined,
					comments: comments.length > 0 ? comments : undefined,
				},
			});
		}

		const current = cycleScope?.cycleId
			? cycleScope
			: !cycleScope && hooks.currentCycle && config.current_cycle
				? {
						cycleId: config.current_cycle.id,
						cycleName: config.current_cycle.name,
					}
				: undefined;
		const cycle = current?.cycleId
			? { cycleId: current.cycleId, cycleName: current.cycleName }
			: hooks.cycleOf(teamId, config.teams[localConfig.team]?.name);
		await saveSynced(cycle, {
			base: existingData,
			reads,
			keepAsIs: new Set(keptAsIs.map((t) => t.id)),
			singleIssueId,
			pushed,
			priorityOrder: config.priority_order,
			ctx: { mode: pullMode, transitions: statusTransitions, localConfig },
		});

		if (singleIssueId) {
			console.log(`\n✅ Synced ${noun.one} ${singleIssueId}.`);
		} else {
			console.log(
				`\n✅ Synced ${reads.length + keptAsIs.length} ${noun.many} from ${cycle.cycleName}.`,
			);
		}
	} catch (error) {
		await recordPushedReviews(existingData, pushed);
		throw error;
	}
	reportPushFailures(pushed, sourceName);
}

function capitalize(word: string): string {
	return word.charAt(0).toUpperCase() + word.slice(1);
}
