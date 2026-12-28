/**
 * `ttt sync`, the same for every source: look a single ticket up, push
 * (--update), list, keep local work the filter missed, read, merge, save,
 * report. A source opens itself in its own order (connection, statuses,
 * cycle, cycle.toon), then hands over a port: its reads, its status write
 * and its words, never a phase.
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
import { sourceOf } from "../adapters/registry.js";
import type { SourceIssue, TaskSourceType } from "../adapters/types.js";
import { clearAllOutput, ensureOutputDir } from "../files.js";
import { fail } from "../machine/index.js";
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
	announcePush,
	awaitsPush,
	type PushPlan,
	type PushResult,
	pushLocalStatuses,
	reportPushFailures,
	updateTarget,
} from "./push.js";

/** What one sync works with, once its source is open. */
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

function syncQuery(run: SyncRun): SyncQuery {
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

/** A ticket as the source has it. */
type SourceTicket = Omit<SourceIssue, "statusId">;

/** A ticket the source listed or read again. */
export interface Listed {
	id: string;
	/** The ticket itself, when the listing brought it */
	issue?: SourceTicket;
	/** When its status was read, in ms */
	readAt?: number;
}

/** One ticket the sync takes, its content not read yet. */
export interface TicketRead {
	issue: SourceTicket;
	readAt?: number;
	/** Its attachments and comments, with the files downloaded */
	content: () => Promise<{ attachments: Attachment[]; comments: Comment[] }>;
}

/**
 * Local work a full sync's filter missed (sent to review, reassigned, moved
 * out of the cycle), and a ticket whose local status waits for a push: `open`
 * at the source, it stays in cycle.toon with its local fields; `ended`, closed
 * there, it leaves, and its read ends its work-store record; `asIs`, one the
 * lookup cannot read, stays as it is. One the source no longer has leaves.
 */
async function keepLocalWork<T extends Listed>(
	run: SyncRun,
	port: SyncPort<T>,
	listed: T[],
	me: string[],
) {
	const { transitions, localConfig, pushed } = run;
	const have = new Set(listed.map((t) => t.id));
	const missed = (run.existing?.tasks ?? []).filter(
		(task) =>
			!have.has(task.id) &&
			(isLocalWork(task) ||
				awaitsPush(task, transitions, localConfig, pushed?.failed)),
	);
	const open: T[] = [];
	const ended: SourceRead[] = [];
	const asIs: string[] = [];
	for (const [index, task] of missed.entries()) {
		try {
			const ticket = await port.reread(task, index, missed.length);
			if (!ticket) continue;
			const read =
				ticket.issue && sourceRead(run, port, ticket.issue, ticket.readAt, me);
			if (read?.closed) ended.push(read);
			else open.push(ticket);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			console.warn(
				`\nWarning: could not read ${task.id} (${message}); kept as it was.`,
			);
			asIs.push(task.id);
		}
	}
	return { open, ended, asIs };
}

/** What the source says of a ticket; the merge decides the local fields. */
function sourceRead(
	{ transitions, localConfig }: SyncRun,
	{ sourceType }: Pick<SyncPort<Listed>, "sourceType">,
	issue: SourceTicket,
	readAt: number | undefined,
	me: string[],
): SourceRead {
	const { status, statusType } = issue;
	return {
		closed: isClosedStatus(status, statusType, transitions.done),
		type: statusType,
		created: issue.createdAt,
		board: issue.boardId,
		readAt,
		task: {
			id: issue.id,
			linearId: issue.sourceId, // For backwards compatibility
			...(sourceType ? { sourceId: issue.sourceId, sourceType } : {}),
			title: issue.title,
			status,
			localStatus: localStatusOf(status, statusType, transitions, localConfig),
			...assigneeFields(issue, me),
			...(issue.ref ? { ref: { ...issue.ref } } : {}),
			priority: issue.priority,
			labels: issue.labels,
			description: issue.description,
			parentIssueId: issue.parentIssueId,
			url: issue.url,
		},
	};
}

/** Read every ticket whole, but for the ones an excluded label hides. */
async function readTickets<T extends Listed>(
	run: SyncRun,
	port: SyncPort<T>,
	found: T[],
	me: string[],
): Promise<SourceRead[]> {
	const { existing, transitions, localConfig, pushed } = run;
	const excluded = new Set(localConfig.exclude_labels ?? []);
	const cached = new Map(existing?.tasks.map((t) => [t.id, t]));
	const reads: SourceRead[] = [];
	for await (const { issue, readAt, content } of port.read(found)) {
		// A hidden ticket is read only when its cached copy waits for a push;
		// the merge decides whether it stays
		const hidden = issue.labels.some((name) => excluded.has(name));
		const copy = cached.get(issue.id);
		if (
			hidden &&
			!(copy && awaitsPush(copy, transitions, localConfig, pushed?.failed))
		) {
			continue;
		}
		const { attachments, comments } = await content();
		const read = sourceRead(run, port, issue, readAt, me);
		if (attachments.length > 0) read.task.attachments = attachments;
		if (comments.length > 0) read.task.comments = comments;
		reads.push({ ...read, hidden });
	}
	return reads;
}

/**
 * One source as the sync works with it. `T` is a ticket it listed, whose
 * content is not read yet.
 */
export interface SyncPort<T extends Listed> {
	words: {
		/** What one ticket and several are called ("card", "cards") */
		one: string;
		many: string;
		/** A full sync that matched nothing ("No cards found") */
		none: string;
		/** What it synced, after the count ("cards from Dev") */
		synced: string;
	};
	/** The cycle cycle.toon is saved under, or what stands in for it */
	cycle: { cycleId: string; cycleName: string };
	/** The source its cached tickets name; Linear's name none */
	sourceType?: TaskSourceType;
	/** The ticket a single-ticket sync names; null when the source lacks it */
	find(id: string): Promise<T | null>;
	/** True when `task` is the cached copy of `ticket` */
	isCopy(task: Task, ticket: T): boolean;
	/** A cached ticket's status before a push; `single` is it, already read */
	state(
		task: Task,
		single?: T,
	): Promise<Pick<SourceIssue, "status" | "statusType"> | null>;
	/** What a push writes with, asked for once it is announced */
	writer(): Promise<{
		statusIds: ReadonlyMap<string, string>;
		write: PushPlan["write"];
	}>;
	/** The tickets the query matches, or the single one, which a push `moved` */
	list(query: SyncQuery, single?: { ticket: T; moved: boolean }): Promise<T[]>;
	/** A cached ticket the list missed, with its `issue` when it is closed there; null when the source lacks it */
	reread(task: Task, index: number, total: number): Promise<T | null>;
	/** Each ticket as the source has it */
	read(tickets: T[]): AsyncIterable<TicketRead>;
}

/** The folder of downloaded files, emptied for a full sync. */
export async function openOutput(options: SyncOptions): Promise<void> {
	await ensureOutputDir(options.outputPath);
	if (!options.singleIssueId) await clearAllOutput(options.outputPath);
}

/** The ticket a single-ticket sync names; one the source lacks exits. */
async function lookUp<T extends Listed>(
	port: SyncPort<T>,
	id: string,
): Promise<T> {
	const { one } = port.words;
	console.log(`Fetching ${one} ${id}...`);
	const ticket = await port.find(id);
	if (!ticket) {
		const noun = one.charAt(0).toUpperCase() + one.slice(1);
		fail("not_found", `${noun} ${id} not found.`, { id });
	}
	return ticket;
}

/** Push the local statuses; in a single-ticket sync, that ticket's only. */
async function push<T extends Listed>(
	{ config, transitions, localConfig }: SyncRun,
	port: SyncPort<T>,
	tasks: Task[],
	single: T | undefined,
): Promise<PushResult> {
	const { name: sourceName } = sourceOf(config);
	announcePush(sourceName);
	const { statusIds, write } = await port.writer();
	return pushLocalStatuses(
		single ? tasks.filter((task) => port.isCopy(task, single)) : tasks,
		{
			sourceName,
			read: async (task) => {
				const at = await port.state(task, single);
				return (
					at && {
						status: at.status,
						closed: isClosedStatus(at.status, at.statusType, transitions.done),
					}
				);
			},
			targetFor: (task) => updateTarget(task, transitions, localConfig),
			statusId: (name) => statusIds.get(name),
			write,
		},
	);
}

/** Read the tickets, merge them into cycle.toon as it is then, and save it. */
async function pull<T extends Listed>(
	run: SyncRun,
	port: SyncPort<T>,
	single: T | undefined,
): Promise<SourceRead[]> {
	const { config, localConfig, transitions, pushed } = run;
	const { singleIssueId } = run.options;
	const { words } = port;
	const query = syncQuery(run);
	const listed = await port.list(
		query,
		single && { ticket: single, moved: !!pushed?.pushed },
	);
	const { open, ended, asIs } = single
		? { open: [], ended: [], asIs: [] }
		: await keepLocalWork(run, port, listed, query.me);
	const found = [...listed, ...open];
	console.log(
		found.length === 0
			? `${words.none}${query.labelDesc}.`
			: `Found ${found.length} ${words.many}. Processing...`,
	);

	const reads = await readTickets(run, port, found, query.me);
	await saveSynced(port.cycle, {
		base: run.existing,
		reads,
		keepAsIs: new Set(asIs),
		singleIssueId,
		pushed,
		priorityOrder: config.priority_order,
		ctx: {
			mode: writesSource(localConfig) ? "remote" : "local",
			transitions,
			localConfig,
		},
	});
	console.log(
		singleIssueId
			? `\n✅ Synced ${words.one} ${singleIssueId}.`
			: `\n✅ Synced ${reads.length + asIs.length} ${words.synced}.`,
	);
	return [...reads, ...ended];
}

/** Sync through an open source; returns what it read, for the work store. */
export async function runSync<T extends Listed>(
	run: SyncRun,
	port: SyncPort<T>,
): Promise<SourceRead[]> {
	const { existing, options } = run;
	// The lookup comes before the push: one that fails, or finds nothing,
	// changes nothing (A-F007)
	const single = options.singleIssueId
		? await lookUp(port, options.singleIssueId)
		: undefined;
	if (options.shouldUpdate && existing) {
		run.pushed = await push(run, port, existing.tasks, single);
	}
	let reads: SourceRead[];
	try {
		reads = await pull(run, port, single);
	} catch (error) {
		// A failure past the push still records the reviews it moved (F009)
		await recordPushedReviews(existing, run.pushed);
		throw error;
	}
	reportPushFailures(run.pushed, sourceOf(run.config).name);
	return reads;
}
