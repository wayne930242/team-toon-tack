/**
 * What each command records in the work store about the remote tickets it
 * touched (records.ts does the writing). A local-board workspace has no
 * binding, so nothing here writes to it: its records are its tickets.
 */
import type { Config, LocalConfig, Task } from "../../utils.js";
import { createAdapter, sourceCapabilities } from "../adapters/index.js";
import type { SourceIssue } from "../adapters/types.js";
import { boardStore } from "../local/store.js";
import {
	getStatusTransitions,
	normalizeTodoStatuses,
} from "../status-helpers.js";
import type { SourceRead } from "../sync/merge.js";
import { factsOfIssue, factsOfTask, type TicketFacts } from "./facts.js";
import {
	type BoundContext,
	BoundRecords,
	type BoundSummary,
	boundContext,
	crossSourceRefusal,
	syncBound,
} from "./records.js";

/** A workspace whose source is remote: a local board's records are its tickets. */
const remoteWorkspace = (config: Config) =>
	!sourceCapabilities(config).localBoard;

/** The bound records of this workspace, or undefined (a local board, no binding yet, an unreadable store). */
async function openBound(
	config: Config,
	localConfig: LocalConfig,
	ctx?: BoundContext,
): Promise<BoundRecords | undefined> {
	if (!remoteWorkspace(config)) return undefined;
	try {
		return await BoundRecords.open(ctx ?? boundContext(config, localConfig));
	} catch (error) {
		console.error(
			`⚠ work store: not read (${error instanceof Error ? error.message : String(error)}); its records are not updated.`,
		);
		return undefined;
	}
}

/** The facts of a source read, for one ticket; `readAt` is when it was read. */
export function issueFacts(
	issue: SourceIssue,
	config: Config,
	localConfig: LocalConfig,
	readAt?: number,
): TicketFacts {
	return factsOfIssue(
		issue,
		config,
		localConfig,
		boundContext(config, localConfig).identities,
		readAt,
	);
}

/** The status a ticket goes back to when its claim is released: the first todo status. */
export function todoStatusOf(config: Config): string {
	return normalizeTodoStatuses(getStatusTransitions(config).todo)[0] ?? "Todo";
}

/** The facts of a cached ticket, with what a command just learned. */
export function taskFacts(
	task: Task,
	config: Config,
	localConfig: LocalConfig,
	over: Partial<TicketFacts> = {},
): TicketFacts {
	return factsOfTask(task, config, localConfig, over);
}

/**
 * Refuse a close or handoff of a ticket whose work-store record is bound
 * to another source (work-store spec §7): the reason, or undefined.
 */
export async function crossSourceOf(
	config: Config,
	id: string,
	op: "close" | "handoff",
): Promise<string | undefined> {
	if (!remoteWorkspace(config)) return undefined;
	return crossSourceRefusal(boardStore(), id, op);
}

/** `ttt claim`: each ticket the user now holds at the source (or here, in local mode). */
export async function recordClaims(
	config: Config,
	localConfig: LocalConfig,
	tickets: TicketFacts[],
): Promise<void> {
	if (tickets.length === 0) return;
	const br = await openBound(config, localConfig);
	for (const facts of tickets) await br?.claim(facts);
}

/** `ttt done` and `ttt order close`: each ticket closed at the source. */
export async function recordCloses(
	config: Config,
	localConfig: LocalConfig,
	tickets: TicketFacts[],
): Promise<void> {
	if (tickets.length === 0) return;
	const br = await openBound(config, localConfig);
	for (const facts of tickets) await br?.close(facts);
}

/** `ttt handoff`: the ticket handed off, with the user's claim given back when `released`. */
export async function recordHandoff(
	config: Config,
	localConfig: LocalConfig,
	facts: TicketFacts,
	released: boolean,
): Promise<void> {
	const br = await openBound(config, localConfig);
	await br?.handoff(facts, released);
}

/** `ttt status --set`: a ticket the source took back to a todo status, with the user's claim given back. */
export async function recordBackToTodo(
	config: Config,
	localConfig: LocalConfig,
	facts: TicketFacts,
): Promise<void> {
	const br = await openBound(config, localConfig);
	await br?.backToTodo(facts);
}

/** `ttt create`: the new ticket's record, or `item` bound to it. */
export async function recordCreated(
	config: Config,
	localConfig: LocalConfig,
	facts: TicketFacts,
	item?: Parameters<BoundRecords["created"]>[1],
): Promise<void> {
	const br = await openBound(config, localConfig);
	await br?.created(facts, item);
}

/**
 * `ttt sync`: every ticket the sync read refreshes, binds, ends or reopens
 * its record, and a Todo ticket of the user's or nobody's gets one; a full
 * sync also reads at the source each live record's ticket it did not read.
 */
export async function recordSync(
	config: Config,
	localConfig: LocalConfig,
	reads: readonly SourceRead[],
	full: boolean,
): Promise<BoundSummary | undefined> {
	if (!remoteWorkspace(config)) return undefined;
	const ctx = boundContext(config, localConfig);
	let adapter: ReturnType<typeof createAdapter> | undefined;
	try {
		return await syncBound(
			ctx,
			reads.map((r) => ({
				facts: factsOfTask(r.task, config, localConfig, {
					...(r.type ? { type: r.type } : {}),
					...(r.created ? { created: r.created } : {}),
					...(r.board ? { board: r.board } : {}),
					...(r.readAt !== undefined ? { readAt: r.readAt } : {}),
				}),
				hidden: r.hidden,
			})),
			{
				full,
				read: async (id) => {
					adapter ??= createAdapter(config);
					const issue = await adapter.searchIssue(id);
					return issue
						? factsOfIssue(issue, config, localConfig, ctx.identities)
						: null;
				},
			},
		);
	} catch (error) {
		console.error(
			`⚠ work store: not updated (${error instanceof Error ? error.message : String(error)}).`,
		);
		return undefined;
	}
}
