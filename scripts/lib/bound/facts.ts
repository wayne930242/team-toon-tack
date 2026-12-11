/**
 * A remote ticket as the work store records it (work-store spec §4,
 * `remote`): the facts a source read gives, where the ticket sits in the
 * store's binding, and the `remote` field built from them. Pure: no store,
 * no source.
 */
import type { Remote, StoreInfo } from "@weihung1017/work-store";
import type { Config, LocalConfig, Task } from "../../utils.js";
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
	url?: string;
	/** When the source created the ticket (D6 ranking) */
	created?: string;
	ref?: TicketRef;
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

/** The facts a source read gives; `me` are the user's owner identities. */
export function factsOfIssue(
	issue: SourceIssue,
	config: Config,
	localConfig: LocalConfig,
	me: string[],
): TicketFacts {
	return {
		id: issue.id,
		title: issue.title,
		status: issue.status,
		type: statusType(issue.status, config, localConfig, issue.statusType),
		priority: issue.priority,
		assignee: assigneeFields(issue, me).assignee,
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
		assignee: task.assignee,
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
 * Trello's board. Undefined when the store has no binding, or the ticket
 * is a Linear ticket of a team outside it.
 */
export function targetOf(
	info: StoreInfo,
	facts: Pick<TicketFacts, "id" | "ref">,
): string | undefined {
	const b = info.binding;
	if (!b) return undefined;
	switch (b.source) {
		case "linear": {
			const key = facts.id.replace(/-\d+$/, "").toUpperCase();
			return b.targets.find((t) => t.toUpperCase() === key);
		}
		case "github":
			return facts.ref ? facts.ref.project : b.targets[0];
		case "gitlab":
			return facts.ref
				? `${facts.ref.host}/${facts.ref.project}`
				: b.targets[0];
		default:
			return b.targets[0];
	}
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
): Remote | undefined {
	const target = targetOf(info, facts);
	if (!target || !info.binding) return undefined;
	return {
		source: info.binding.source,
		target,
		id: facts.id,
		...(facts.url ? { url: facts.url } : {}),
		...(facts.created ? { created: facts.created } : {}),
		cache: cacheOf(facts, now),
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
	for (const k of ["title", "status", "type", "priority", "assignee"]) {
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
