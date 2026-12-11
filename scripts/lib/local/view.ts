/**
 * How the local board shows a work-store record: the status display rule,
 * the priority and assignee it stands for, and its relations by alias.
 * Pure: reads only the records and the board.
 */
import type {
	Holder,
	LocalState,
	Note,
	Priority,
	WorkRecord,
} from "@weihung1017/work-store/rules";
import type {
	LocalBoard,
	LocalComment,
	LocalHolder,
	LocalIssue,
	LocalRelation,
	LocalStatusDef,
	LocalStatusType,
} from "./types.js";

/** The board status type each record state stands for. */
export const TYPE_OF_STATE: Record<LocalState, LocalStatusType> = {
	backlog: "backlog",
	open: "unstarted",
	claimed: "started",
	done: "completed",
	dropped: "canceled",
};
export const STATE_OF_TYPE: Record<LocalStatusType, LocalState> = {
	backlog: "backlog",
	unstarted: "open",
	started: "claimed",
	completed: "done",
	canceled: "dropped",
};

/** Linear's priority numbers (1 urgent … 4 low, 0 none) as store tiers. */
const TIER_OF: Record<number, Priority> = {
	0: "normal",
	1: "urgent",
	2: "high",
	3: "normal",
	4: "low",
};
const NUMBER_OF: Record<Priority, number> = {
	urgent: 1,
	high: 2,
	normal: 3,
	low: 4,
};
export const tierOf = (priority: number): Priority =>
	TIER_OF[priority] ?? "normal";

/** The configured status names a command moves to, by type, where set. */
export type StatusPrefs = Partial<Record<LocalStatusType, string>>;

/**
 * The board's status for a record state: the configured one for its type,
 * else the board's first of that type. A board with no backlog status
 * shows a backlog record in its todo status.
 */
export function defaultStatus(
	board: Pick<LocalBoard, "statuses">,
	state: LocalState,
	prefs: StatusPrefs = {},
): LocalStatusDef {
	const ofType = (type: LocalStatusType) =>
		board.statuses.find((s) => s.name === prefs[type] && s.type === type) ??
		board.statuses.find((s) => s.type === type);
	return (
		ofType(TYPE_OF_STATE[state]) ??
		(state === "backlog" ? ofType("unstarted") : undefined) ??
		board.statuses[0]
	);
}

const extTtt = (r: WorkRecord): Record<string, unknown> =>
	(r.ext?.ttt as Record<string, unknown> | undefined) ?? {};
const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);
const strs = (v: unknown) =>
	Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];

/**
 * The status shown for a record: `ext.ttt.status` only while that status's
 * type matches the record's state. Otherwise the board's default status for
 * the state, so an sb claim or return of a ttt-made record never leaves a
 * stale "Todo" or "In Review" beside it.
 */
export function statusOf(
	board: Pick<LocalBoard, "statuses">,
	r: WorkRecord,
	prefs: StatusPrefs = {},
): LocalStatusDef {
	const named = board.statuses.find((s) => s.name === str(extTtt(r).status));
	return named && named.type === TYPE_OF_STATE[r.local.state]
		? named
		: defaultStatus(board, r.local.state, prefs);
}

/** `ext.ttt.priority` while it stands for the record's tier, else the tier's number. */
export function priorityOf(r: WorkRecord): number {
	const kept = extTtt(r).priority;
	const tier = r.local.priority;
	if (typeof kept === "number" && tierOf(kept) === (tier ?? "normal")) {
		return kept;
	}
	return tier ? NUMBER_OF[tier] : 0;
}

/** The person a record is assigned to, as the board shows it. */
export function assigneeOf(r: WorkRecord): string | undefined {
	const l = r.local;
	if (l.state === "claimed") {
		return l.holder?.kind === "user" ? l.holder.user : undefined;
	}
	if (l.state === "done" || l.state === "dropped") {
		return str(extTtt(r).assignee);
	}
	return forUser(r);
}

/** The person a record is assigned to before anyone starts it (`for {user}`). */
export function forUser(r: WorkRecord): string | undefined {
	return str((r.local.for as { user?: unknown } | undefined)?.user);
}

function holderView(h: Holder): LocalHolder {
	if (h.kind === "session") {
		return {
			kind: "session",
			id: h.session,
			...(h.name ? { name: h.name } : {}),
		};
	}
	if (h.kind === "user") {
		return { kind: "user", id: h.user, ...(h.name ? { name: h.name } : {}) };
	}
	return { kind: "device", id: h.device, name: str(h.name) ?? h.label };
}

export const numberOf = (alias: string) =>
	Number(/-(\d+)$/.exec(alias)?.[1] ?? 0);

function commentOf(note: Note, i: number): LocalComment {
	const by = (note.by ?? {}) as Record<string, unknown>;
	return {
		id: str(note.id) ?? `note-${i + 1}`,
		body: note.text,
		...(str(by.name) ? { user: by.name as string } : {}),
		...(str(by.user) ? { user_id: by.user as string } : {}),
		...(by.unconfigured === true ? { unconfigured: true } : {}),
		created_at: note.at,
	};
}

/** What a wait on a record ttt does not see shows as. */
export const OTHER_WORK = "other work";

/** Every record as a board issue; `records` gives the aliases of links. */
export function issueViews(
	board: LocalBoard,
	records: readonly WorkRecord[],
	prefs: StatusPrefs = {},
): LocalIssue[] {
	const alias = new Map(records.map((r) => [r.uid, r.alias]));
	const blocks = new Map<string, string[]>();
	for (const r of records) {
		for (const w of r.local.waits ?? []) {
			if (!w.startsWith("item:")) continue;
			const list = blocks.get(w.slice(5)) ?? [];
			list.push(r.uid);
			blocks.set(w.slice(5), list);
		}
	}
	return records
		.map((r) => issueView(board, r, alias, blocks.get(r.uid) ?? [], prefs))
		.sort(
			(a, b) =>
				numberOf(a.identifier) - numberOf(b.identifier) ||
				a.identifier.localeCompare(b.identifier),
		);
}

function issueView(
	board: LocalBoard,
	r: WorkRecord,
	alias: ReadonlyMap<string, string>,
	blocking: string[],
	prefs: StatusPrefs,
): LocalIssue {
	const t = extTtt(r);
	const l = r.local;
	const named = (uid: string) => alias.get(uid) ?? uid;
	const relations: LocalRelation[] = [
		...blocking.map((uid) => ({ type: "blocks" as const, issue: named(uid) })),
		// A wait on a record ttt does not see (work sb offered to sessions, or
		// one swept away) is shown without its uid
		...(l.waits ?? [])
			.filter((w) => w.startsWith("item:"))
			.map((w) => ({
				type: "blocked_by" as const,
				issue: alias.get(w.slice(5)) ?? OTHER_WORK,
			})),
		...strs(t.related).map((uid) => ({
			type: "related" as const,
			issue: named(uid),
		})),
	];
	const by = (r.by ?? {}) as Record<string, unknown>;
	const holder = l.holder;
	const parent = str(t.parent);
	return {
		uid: r.uid,
		identifier: r.alias,
		...(r.aliases.length ? { aliases: [...r.aliases] } : {}),
		number: numberOf(r.alias),
		title: l.title,
		...(l.body ? { description: l.body } : {}),
		state: statusOf(board, r, prefs).name,
		priority: priorityOf(r),
		labels: strs(t.labels),
		...(assigneeOf(r) ? { assignee: assigneeOf(r) } : {}),
		...(holder ? { holder: holderView(holder) } : {}),
		...(l.points !== undefined ? { estimate: l.points } : {}),
		...(parent ? { parent: named(parent) } : {}),
		relations,
		comments: (l.notes ?? []).map(commentOf),
		...(str(t.cycle) ? { cycle: str(t.cycle) } : {}),
		...(str(by.user) ? { creator: str(by.user) } : {}),
		created_at: r.created,
		updated_at: r.updated,
		...(str(t.started_at) ? { started_at: str(t.started_at) } : {}),
		...(l.state === "done" && l.ended ? { completed_at: l.ended } : {}),
		...(l.state === "dropped" && l.ended ? { canceled_at: l.ended } : {}),
	};
}
