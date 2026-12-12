/**
 * A remote ticket as the work store records it (work-store spec §4,
 * `remote`): the facts a source read gives, where the ticket sits in the
 * store's binding, and the `remote` field built from them. Pure: no store,
 * no source.
 */
import type { Remote, StoreInfo } from "@weihung1017/work-store";
import {
	type Config,
	getCurrentUserKeys,
	getUserIdentities,
	type LocalConfig,
	type Task,
} from "../../utils.js";
import type { SourceIssue, TicketRef } from "../adapters/types.js";
import { assigneeFields } from "../remote-task.js";
import {
	getReviewStatuses,
	getStatusTransitions,
	normalizeTodoStatuses,
} from "../status-helpers.js";

/** One ticket as a command or a sync read it. */
export interface TicketFacts {
	/** The display id (MP-1, SKALD-42, a Trello shortLink) */
	id: string;
	title: string;
	status: string;
	/**
	 * The status's kind, by Linear's state types: backlog, unstarted,
	 * started, completed, canceled (triage too). Undefined when unknown
	 */
	type?: string;
	priority?: number;
	/** Who stands for the ticket: the current user among its assignees, else the first */
	assignee?: string;
	/** Present exactly when the source assigns the ticket to someone. */
	mine?: boolean;
	url?: string;
	/** When the source created the ticket (D6 ranking) */
	created?: string;
	ref?: TicketRef;
	/** A Trello card's board */
	board?: string;
	/**
	 * When the source was read, in ms: a read older than the record's last
	 * one is not applied. Defaults to the time of the store write
	 */
	readAt?: number;
}

/**
 * The kind of a status: the source's own word when it gave one, else the
 * configured statuses (Trello's lists), else the status transitions (done
 * is completed, in progress and the review statuses are started, the todo
 * statuses unstarted). Undefined when none of them knows it.
 */
export function statusType(
	status: string,
	config: Config,
	localConfig: LocalConfig,
	given?: string,
): string | undefined {
	if (given) return given;
	const configured = Object.values(config.statuses ?? {}).find(
		(s) => s.name === status,
	)?.type;
	if (configured) return configured;
	const t = getStatusTransitions(config);
	if (status === t.done) return "completed";
	if (
		status === t.in_progress ||
		getReviewStatuses(t, localConfig).includes(status)
	) {
		return "started";
	}
	if (normalizeTodoStatuses(t.todo).includes(status)) return "unstarted";
	return undefined;
}

/** How a closed ticket ends its record: completed is done, canceled dropped. */
export function closedAs(type: string | undefined): "done" | "dropped" | null {
	if (type === "completed") return "done";
	if (type === "canceled") return "dropped";
	return null;
}

/** Trello identifies members by id, never by email. Keep this comparison local
 * to the work store: it does not change a command's source or cycle filter. */
function ownership(
	owners: Pick<SourceIssue, "assignees" | "assigneeEmail" | "trelloMemberIds">,
	me: string[],
	config: Config,
	localConfig: LocalConfig,
) {
	if (owners.trelloMemberIds) {
		return assignedTo(
			owners.trelloMemberIds,
			undefined,
			getCurrentUserKeys(localConfig)
				.map((key) => config.users[key]?.id)
				.filter((id): id is string => !!id),
		);
	}
	return assignedTo(owners.assignees, owners.assigneeEmail, me);
}

function assignedTo(
	assignees: string[],
	assigneeEmail: string | undefined,
	me: string[],
) {
	const { assignee } = assigneeFields({ assignees, assigneeEmail }, me);
	return {
		assignee,
		mine: assignee ? me.some((id) => sameId(id, assignee)) : undefined,
	};
}

/** The facts a source read gives; `me` are the user's owner identities. */
export function factsOfIssue(
	issue: SourceIssue,
	config: Config,
	localConfig: LocalConfig,
	me: string[],
	readAt?: number,
): TicketFacts {
	return {
		...(issue.boardId ? { board: issue.boardId } : {}),
		...(readAt !== undefined ? { readAt } : {}),
		id: issue.id,
		title: issue.title,
		status: issue.status,
		type: statusType(issue.status, config, localConfig, issue.statusType),
		priority: issue.priority,
		...ownership(issue, me, config, localConfig),
		url: issue.url,
		created: issue.createdAt,
		ref: issue.ref,
	};
}

/** The facts a cached ticket gives, with `status` where a command moved it. */
export function factsOfTask(
	task: Task,
	config: Config,
	localConfig: LocalConfig,
	over: Partial<TicketFacts> = {},
): TicketFacts {
	const status = over.status ?? task.status;
	return {
		id: task.id,
		title: task.title,
		priority: task.priority,
		...ownership(
			{
				assignees: task.assignees ?? [],
				assigneeEmail: task.assignee,
				trelloMemberIds: task.trelloMemberIds,
			},
			getUserIdentities(config, localConfig),
			config,
			localConfig,
		),
		url: task.url,
		ref: task.ref,
		...over,
		status,
		type: statusType(status, config, localConfig, over.type),
	};
}

/**
 * The binding target a ticket sits in: a Linear ticket's team key (one of
 * the targets, QA teams included), a forge ticket's repo or host/project,
 * a Trello card's board. Undefined when the store has no binding, the
 * ticket sits outside it, or its place is unknown among several targets.
 */
export function targetOf(
	info: StoreInfo,
	facts: Pick<TicketFacts, "id" | "ref" | "board">,
): string | undefined {
	const b = info.binding;
	if (!b) return undefined;
	const only = b.targets.length === 1 ? b.targets[0] : undefined;
	let target: string | undefined;
	switch (b.source) {
		case "linear": {
			const key = facts.id.replace(/-\d+$/, "").toUpperCase();
			return b.targets.find((t) => t.toUpperCase() === key);
		}
		case "github":
			target = facts.ref ? facts.ref.project : only;
			break;
		case "gitlab":
			target = facts.ref ? `${facts.ref.host}/${facts.ref.project}` : only;
			break;
		default:
			target = facts.board ?? only;
	}
	return target && b.targets.includes(target) ? target : undefined;
}

/**
 * The record's `remote` for this read: source and target from the
 * binding, and the ticket's fields as a cache read now. Undefined when the
 * ticket is outside the binding.
 */
export function remoteOf(
	info: StoreInfo,
	facts: TicketFacts,
	now: number,
	target = targetOf(info, facts),
): Remote | undefined {
	if (!target || !info.binding) return undefined;
	return {
		source: info.binding.source,
		target,
		id: facts.id,
		...(facts.url ? { url: facts.url } : {}),
		...(facts.created ? { created: facts.created } : {}),
		cache: cacheOf(facts, facts.readAt ?? now),
	};
}

function cacheOf(
	facts: TicketFacts,
	now: number,
): NonNullable<Remote["cache"]> {
	return {
		title: facts.title,
		status: facts.status,
		...(facts.type ? { type: facts.type } : {}),
		...(facts.priority !== undefined ? { priority: facts.priority } : {}),
		...(facts.assignee ? { assignee: facts.assignee } : {}),
		...(facts.mine !== undefined ? { mine: facts.mine } : {}),
		read: new Date(now).toISOString(),
	};
}

/** Two display ids name the same ticket (ids differ only by case). */
export const sameId = (a: string, b: string) =>
	a.toUpperCase() === b.toUpperCase();

/**
 * A bound record's `remote` after a fresh read: the read's url and cache
 * fields replace the old ones (one the read lacks goes), the creation time
 * and bind time stay, and fields ttt does not know are kept.
 */
export function refreshedRemote(old: Remote, fresh: Remote): Remote {
	const cache: Record<string, unknown> = { ...(old.cache ?? {}) };
	for (const k of ["title", "status", "type", "priority", "assignee", "mine"]) {
		delete cache[k];
	}
	return {
		...old,
		...(fresh.url ? { url: fresh.url } : {}),
		...(old.created || fresh.created
			? { created: old.created ?? fresh.created }
			: {}),
		cache: { ...cache, ...fresh.cache },
	};
}

/**
 * The ticket after a release of the user's claim: who is still assigned,
 * and, when the release took the in-progress label off (nobody left),
 * the todo status.
 */
export function releasedFacts(
	facts: TicketFacts,
	outcome: { assignees: string[]; labelKept: boolean },
	todoStatus: string,
	me: string[],
): TicketFacts {
	return {
		...facts,
		...assignedTo(outcome.assignees, undefined, me),
		...(outcome.labelKept ? {} : { status: todoStatus, type: "unstarted" }),
	};
}
