/**
 * The steps every `ttt sync` takes after it fetched, whatever the source:
 * keep local work the filter missed, skip hidden tickets, build the reads,
 * merge and save them, and report. A source only reads.
 */
import {
	type Attachment,
	type Comment,
	type Config,
	type CycleData,
	getUserIdentities,
	type LocalConfig,
	type Task,
} from "../../utils.js";
import type { SourceIssue, TaskSourceType } from "../adapters/types.js";
import { assigneeFields } from "../remote-task.js";
import {
	getSyncStatuses,
	isClosedStatus,
	localStatusOf,
	type SyncTransitions,
	writesSource,
} from "../ticket-state.js";
import {
	isLocalWork,
	recordPushedReviews,
	type SourceRead,
	type SyncOptions,
	saveSynced,
} from "./merge.js";
import {
	awaitsPush,
	cachedAwaitsPush,
	type PushResult,
	reportPushFailures,
} from "./push.js";

/** What one sync works with, from its push to its report. */
export interface SyncRun {
	config: Config;
	localConfig: LocalConfig;
	options: SyncOptions;
	/** cycle.toon as the sync read it */
	existing: CycleData | null;
	transitions: SyncTransitions;
	/** The push the sync ran first (--update) */
	pushed?: PushResult;
}

/** What a full sync asks the source for. */
export interface SyncQuery {
	/** Status names; undefined for every status (--all) */
	statusNames?: string[];
	labels?: string[];
	/** The current user's owner identities; empty for everyone's tickets */
	me: string[];
	labelDesc: string;
	/** The whole query in words, for the "Fetching ..." line */
	description: string;
}

export function syncQuery(run: SyncRun): SyncQuery {
	const { config, localConfig, options } = run;
	const statuses = getSyncStatuses(run.transitions);
	const { labels } = localConfig;
	const me = getUserIdentities(config, localConfig);
	const labelDesc =
		labels && labels.length > 0 ? ` with labels: ${labels.join(", ")}` : "";
	const assigneeDesc = me.length > 0 ? ` assigned to ${me.join(", ")}` : "";
	const statusDesc = options.syncAll
		? "all statuses"
		: `${statuses.join("/")} status`;
	return {
		statusNames: options.syncAll ? undefined : statuses,
		labels,
		me,
		labelDesc,
		description: `(${statusDesc})${assigneeDesc}${labelDesc}`,
	};
}

/** A cached ticket read again: open there, closed there, or gone (null). */
export type Reread<T> = { open: T } | { ended: SourceRead } | null;

export interface KeptWork<T> {
	open: T[];
	/** Closed at the source: they leave cycle.toon, and the caller ends their work-store records */
	ended: SourceRead[];
	/** The lookup failed: they stay as cycle.toon holds them */
	asIs: Task[];
}

/**
 * Local work a full sync's filter missed (sent to review, reassigned, moved
 * out of the cycle), and a ticket whose local status waits for a push: it
 * stays in cycle.toon while it is open at the source.
 */
export async function keepLocalWork<T>(
	run: SyncRun,
	listed: readonly { id: string }[],
	reread: (task: Task, index: number, total: number) => Promise<Reread<T>>,
): Promise<KeptWork<T>> {
	const { transitions, localConfig, pushed } = run;
	const have = new Set(listed.map((t) => t.id));
	const missed = (run.existing?.tasks ?? []).filter(
		(task) =>
			!have.has(task.id) &&
			(isLocalWork(task) ||
				awaitsPush(task, transitions, localConfig, pushed?.failed)),
	);
	const kept: KeptWork<T> = { open: [], ended: [], asIs: [] };
	for (const [index, task] of missed.entries()) {
		try {
			const read = await reread(task, index, missed.length);
			if (!read) continue;
			if ("open" in read) kept.open.push(read.open);
			else kept.ended.push(read.ended);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			console.warn(
				`\nWarning: could not read ${task.id} (${message}); kept as it was.`,
			);
			kept.asIs.push(task);
		}
	}
	return kept;
}

/** One ticket as the source has it, its content not read yet. */
export interface TicketRead {
	issue: Omit<SourceIssue, "statusId">;
	/** When its status was read, in ms */
	readAt: number;
	/** Its attachments and comments, with the files downloaded */
	content: () => Promise<{ attachments: Attachment[]; comments: Comment[] }>;
}

/**
 * What the source says of each ticket; the merge decides the local fields.
 * With `sourceType`, the cached tickets carry their source's fields.
 */
export async function readTickets(
	run: SyncRun,
	me: string[],
	tickets: AsyncIterable<TicketRead>,
	sourceType?: TaskSourceType,
): Promise<SourceRead[]> {
	const { transitions, localConfig } = run;
	const excluded = new Set(localConfig.exclude_labels ?? []);
	const mayAwaitPush = cachedAwaitsPush(
		run.existing,
		transitions,
		localConfig,
		run.pushed?.failed,
	);
	const reads: SourceRead[] = [];
	for await (const { issue, readAt, content } of tickets) {
		// A ticket an excluded label hides is read only when its cached copy
		// waits for a push; the merge decides whether it stays
		const hidden = issue.labels.some((name) => excluded.has(name));
		if (hidden && !mayAwaitPush(issue.id)) continue;
		const { attachments, comments } = await content();
		const { status, statusType } = issue;
		reads.push({
			closed: isClosedStatus(status, statusType, transitions.done),
			type: statusType,
			created: issue.createdAt,
			board: issue.boardId,
			readAt,
			hidden,
			task: {
				id: issue.id,
				linearId: issue.sourceId, // For backwards compatibility
				...(sourceType ? { sourceId: issue.sourceId, sourceType } : {}),
				title: issue.title,
				status,
				localStatus: localStatusOf(
					status,
					statusType,
					transitions,
					localConfig,
				),
				...assigneeFields(issue, me),
				...(issue.ref ? { ref: { ...issue.ref } } : {}),
				priority: issue.priority,
				labels: issue.labels,
				description: issue.description,
				parentIssueId: issue.parentIssueId,
				url: issue.url,
				attachments: attachments.length > 0 ? attachments : undefined,
				comments: comments.length > 0 ? comments : undefined,
			},
		});
	}
	return reads;
}

/** Merge the reads into cycle.toon as it is now, and save it. */
export function saveReads(
	run: SyncRun,
	cycle: { cycleId: string; cycleName: string },
	reads: SourceRead[],
	asIs: Task[],
): Promise<void> {
	const { config, localConfig, transitions } = run;
	return saveSynced(cycle, {
		base: run.existing,
		reads,
		keepAsIs: new Set(asIs.map((t) => t.id)),
		singleIssueId: run.options.singleIssueId,
		pushed: run.pushed,
		priorityOrder: config.priority_order,
		ctx: {
			mode: writesSource(localConfig) ? "remote" : "local",
			transitions,
			localConfig,
		},
	});
}

/**
 * The part of a sync past its push: a failure in it still records the
 * reviews the push moved (F009); after it, a push that failed is reported.
 */
export async function pastPush<T>(
	run: SyncRun,
	sourceName: string,
	step: () => Promise<T>,
): Promise<T> {
	let done: T;
	try {
		done = await step();
	} catch (error) {
		await recordPushedReviews(run.existing, run.pushed);
		throw error;
	}
	reportPushFailures(run.pushed, sourceName);
	return done;
}
