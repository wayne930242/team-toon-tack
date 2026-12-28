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
	type TaskSourceType,
} from "../../utils.js";
import { createAdapter, type SourceIssue } from "../adapters/index.js";
import { NO_CLAIMER, type TaskSourceAdapter } from "../adapters/types.js";
import { clearAllOutput, clearIssueImages, ensureOutputDir } from "../files.js";
import { MAX_FETCHED_ISSUES } from "../linear-paging.js";
import { classify, exitAs, fail } from "../machine/index.js";
import { sourceIssueToTask } from "../remote-task.js";
import { isClosedStatus, syncTransitions } from "../ticket-state.js";
import type { SourceRead, SyncOptions } from "./merge.js";
import { announcePush, pushLocalStatuses, updateTarget } from "./push.js";
import {
	type KeptWork,
	keepLocalWork,
	pastPush,
	readTickets,
	type SyncRun,
	saveReads,
	syncQuery,
	type TicketRead,
} from "./run.js";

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
): Promise<SourceRead[]> {
	const { shouldUpdate, singleIssueId, outputPath } = options;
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

	// Get team (board) ID
	const teamId = config.teams[localConfig.team]?.id;
	if (!teamId) {
		fail("not_found", `Error: Team "${localConfig.team}" not found in config.`);
	}

	// Only a config without status_transitions needs the source's statuses here
	const known = config.status_transitions
		? undefined
		: await adapter.getStatuses(teamId);
	const statusTransitions = syncTransitions(
		config,
		localConfig,
		known?.map((s) => s.name) ?? [],
	);
	const isClosed = (issue: SourceIssue) =>
		isClosedStatus(issue.status, issue.statusType, statusTransitions.done);

	// Load existing data
	const existingData = await loadCycleData();
	const run: SyncRun = {
		config,
		localConfig,
		options,
		existing: existingData,
		transitions: statusTransitions,
	};

	// A single-ticket sync looks the ticket up before anything is pushed:
	// one the source lacks, or a failed lookup, exits 1 and changes nothing
	let singleIssue: SourceIssue | null = null;
	const singleReadAt = Date.now();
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
		const statuses = known ?? (await adapter.getStatuses(teamId));
		const statusIdMap = new Map(statuses.map((s) => [s.name, s.id]));
		// A source with its own claim write claims an in-progress push
		const claimId = statusIdMap.get(statusTransitions.in_progress);
		const [me] = getUserIdentities(config, localConfig);
		run.pushed = await pushLocalStatuses(toPush, {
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

	return pastPush(run, sourceName, async () => {
		// Phase 2: Fetch issues
		const query = syncQuery(run);
		console.log(`Fetching ${noun.many} ${query.description}...`);

		let listed: ListedIssue[];
		let kept: KeptWork<ListedIssue> = { open: [], ended: [], asIs: [] };
		const listedAt = Date.now();
		if (singleIssue) {
			// A ticket the push just moved is read again for its new status
			const reread = run.pushed?.pushed
				? await adapter.getIssue(singleIssue.sourceId)
				: null;
			listed = [
				reread
					? { id: reread.id, issue: reread, readAt: listedAt }
					: { id: singleIssue.id, issue: singleIssue, readAt: singleReadAt },
			];
		} else {
			const issues = capFetched(
				await adapter.getIssues({
					teamId,
					statusNames: query.statusNames,
					labelNames: query.labels,
					assigneeEmails: query.me.length > 0 ? query.me : undefined,
					excludeLabels: localConfig.exclude_labels,
					limit: FETCH_LIMIT,
				}),
			);
			listed = issues.map((issue) => ({
				id: issue.id,
				issue,
				readAt: listedAt,
			}));
			kept = await keepLocalWork<ListedIssue>(run, listed, async (task) => {
				const readAt = Date.now();
				const issue = await adapter.getIssue(task.sourceId ?? task.linearId);
				if (!issue) return null;
				if (!isClosed(issue)) return { open: { id: issue.id, issue, readAt } };
				return {
					ended: {
						closed: true,
						type: issue.statusType,
						created: issue.createdAt,
						board: issue.boardId,
						readAt,
						task: sourceIssueToTask(issue, hooks.sourceType, query.me),
					},
				};
			});
		}
		const found = [...listed, ...kept.open];

		if (found.length === 0) {
			console.log(`No ${noun.many} found${query.labelDesc}.`);
		} else {
			console.log(`Found ${found.length} ${noun.many}. Processing...`);
		}

		// Phase 3: Convert to tasks
		const reads = await readTickets(
			run,
			query.me,
			readThrough(adapter, found, outputPath, hooks.downloadFiles),
			hooks.sourceType,
		);

		const cycle = hooks.cycleOf(teamId, config.teams[localConfig.team]?.name);
		await saveReads(run, cycle, reads, kept.asIs);

		if (singleIssueId) {
			console.log(`\n✅ Synced ${noun.one} ${singleIssueId}.`);
		} else {
			console.log(
				`\n✅ Synced ${reads.length + kept.asIs.length} ${noun.many} from ${cycle.cycleName}.`,
			);
		}
		return [...reads, ...kept.ended];
	});
}

/** An issue as the adapter gave it, and when its status was read. */
interface ListedIssue {
	id: string;
	issue: SourceIssue;
	readAt: number;
}

/** Each issue, with its details (comments, attachments) read one by one. */
async function* readThrough(
	adapter: TaskSourceAdapter,
	found: ListedIssue[],
	outputPath: string,
	downloadFiles: AdapterSyncHooks["downloadFiles"],
): AsyncGenerator<TicketRead> {
	for (const [index, { issue, readAt }] of found.entries()) {
		process.stdout.write(`\r  Processing ${index + 1}/${found.length}...`);
		yield {
			issue,
			readAt,
			content: async () => {
				const full = await adapter.getIssue(issue.sourceId);
				const comments: Comment[] =
					full?.comments?.map((c) => ({ ...c })) ?? [];
				const attachments: Attachment[] =
					full?.attachments?.map(({ id, title, url, sourceType }) => ({
						id,
						title,
						url,
						sourceType,
					})) ?? [];
				await clearIssueImages(outputPath, issue.id);
				await downloadFiles?.(issue, full, attachments, comments, outputPath);
				return { attachments, comments };
			},
		};
	}
}

function capitalize(word: string): string {
	return word.charAt(0).toUpperCase() + word.slice(1);
}
