/**
 * The sync (run.ts) through a source adapter, for Trello and the forges. A
 * source plugs its own parts in as hooks: its names, the cycle it stands in
 * for, and what it downloads per ticket.
 */
import {
	type Attachment,
	type Comment,
	type Config,
	getUserIdentities,
	type LocalConfig,
	loadCycleData,
	type Task,
} from "../../utils.js";
import {
	createAdapter,
	type SourceIssue,
	sourceOf,
} from "../adapters/index.js";
import {
	NO_CLAIMER,
	type SourceWrite,
	type TaskSourceAdapter,
} from "../adapters/types.js";
import { clearIssueImages } from "../files.js";
import { MAX_FETCHED_ISSUES } from "../linear-paging.js";
import { classify, exitAs, fail } from "../machine/index.js";
import { syncTransitions } from "../ticket-state.js";
import type { SourceRead, SyncOptions } from "./merge.js";
import { type Listed, openOutput, runSync, type TicketRead } from "./run.js";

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
	/** What one ticket and several are called ("card", "cards") */
	noun: { one: string; many: string };
	/** The line printed when the adapter cannot connect */
	connectionHelp: string;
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
	const { name, type: sourceType } = sourceOf(config);
	const { noun } = hooks;
	const adapter = createAdapter(config);
	try {
		await adapter.validateConnection();
	} catch (error) {
		// The refusal's own code: 401/403 are credentials, 5xx the source
		const { code, message } = classify(error);
		console.error(`Error: Failed to connect to ${name}: ${message}`);
		console.error(hooks.connectionHelp);
		exitAs(code, `Failed to connect to ${name}: ${message}`);
	}
	await openOutput(options);

	const team = config.teams[localConfig.team];
	if (!team?.id) {
		fail("not_found", `Error: Team "${localConfig.team}" not found in config.`);
	}
	const teamId = team.id;
	// Only a config without status_transitions needs the source's statuses here
	const known = config.status_transitions
		? undefined
		: await adapter.getStatuses(teamId);
	const transitions = syncTransitions(
		config,
		localConfig,
		known?.map((s) => s.name) ?? [],
	);
	const reread = async (task: Task): Promise<ListedIssue | null> => {
		const readAt = Date.now();
		const issue = await adapter.getIssue(task.sourceId ?? task.linearId);
		return issue && listed(issue, readAt);
	};
	const existing = await loadCycleData();
	const cycle = hooks.cycleOf(teamId, team.name);

	return runSync<ListedIssue>(
		{ config, localConfig, options, existing, transitions },
		{
			words: {
				...noun,
				none: `No ${noun.many} found`,
				synced: `${noun.many} from ${cycle.cycleName}`,
			},
			cycle,
			sourceType,
			find: async (id) => {
				const readAt = Date.now();
				const issue = await adapter.searchIssue(id);
				return issue && listed(issue, readAt);
			},
			isCopy: (task, { id, issue }) =>
				task.id === id || (task.sourceId ?? task.linearId) === issue.sourceId,
			state: async (task, single) =>
				(single ?? (await reread(task)))?.issue ?? null,
			writer: async () => {
				const statuses = known ?? (await adapter.getStatuses(teamId));
				const statusIds = new Map(statuses.map((s) => [s.name, s.id]));
				const [me] = getUserIdentities(config, localConfig);
				// A source with its own claim write claims an in-progress push
				const claimId = statusIds.get(transitions.in_progress);
				return {
					statusIds,
					write: (task, statusId) =>
						statusId === claimId
							? pushClaim(adapter, task, statusId, me)
							: adapter.updateIssueStatus(
									task.sourceId ?? task.linearId,
									statusId,
								),
				};
			},
			list: async (query, single) => {
				console.log(`Fetching ${noun.many} ${query.description}...`);
				const readAt = Date.now();
				if (single) {
					// A ticket the push just moved is read again for its new status
					const { issue } = single.ticket;
					const moved =
						single.moved && (await adapter.getIssue(issue.sourceId));
					return [moved ? listed(moved, readAt) : single.ticket];
				}
				const issues = await adapter.getIssues({
					teamId,
					statusNames: query.statusNames,
					labelNames: query.labels,
					assigneeEmails: query.me.length > 0 ? query.me : undefined,
					excludeLabels: localConfig.exclude_labels,
					limit: FETCH_LIMIT,
				});
				return capFetched(issues).map((issue) => listed(issue, readAt));
			},
			reread,
			read: (issues) =>
				readThrough(adapter, issues, options.outputPath, hooks.downloadFiles),
		},
	);
}

/** Move a ticket to the in-progress status, by the source's own claim write where it has one. */
async function pushClaim(
	adapter: TaskSourceAdapter,
	task: Task,
	statusId: string,
	me: string | undefined,
): Promise<SourceWrite> {
	const sourceId = task.sourceId ?? task.linearId;
	if (!adapter.claimIssue) return adapter.updateIssueStatus(sourceId, statusId);
	// A claim needs a claimer: a bare label would fake one
	if (!me) return { success: false, error: NO_CLAIMER, errorCode: "refused" };
	const claim = await adapter.claimIssue({ id: task.id, sourceId }, me);
	switch (claim.kind) {
		case "contested":
			return {
				success: false,
				error: `contested by ${claim.by}`,
				errorCode: "conflict",
			};
		case "refused":
			return {
				success: false,
				error: claim.reason,
				errorCode: claim.errorCode ?? "refused",
			};
		default:
			return { success: true };
	}
}

/** An issue as the adapter gave it, and when its status was read. */
interface ListedIssue extends Listed {
	issue: SourceIssue;
	readAt: number;
}
const listed = (issue: SourceIssue, readAt: number): ListedIssue => ({
	id: issue.id,
	issue,
	readAt,
});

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
					full?.attachments?.map((a) => ({ ...a })) ?? [];
				await clearIssueImages(outputPath, issue.id);
				await downloadFiles?.(issue, full, attachments, comments, outputPath);
				return { attachments, comments };
			},
		};
	}
}
