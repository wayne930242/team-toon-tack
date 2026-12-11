/**
 * Every change ttt makes to a local-board record, through the work store's
 * ops and its ownership check (writer `ttt`): create, edit, assign, notes,
 * relations, and status moves. A status move the store has no single
 * transition for (Backlog → In Progress, Done → Canceled, In Progress →
 * Backlog) runs as one `transactSteps` chain under the record's lock: every
 * step is checked, only the last record is written, and a refused step
 * writes nothing, so no other writer sees a half-moved record.
 */
import { randomUUID } from "node:crypto";
import {
	OwnershipError,
	StepRefused,
	StoreRefused,
} from "@weihung1017/work-store";
import {
	claimOp,
	handOp,
	isRefusal,
	type LocalState,
	type Refusal,
	releaseOp,
	reopenOp,
	shelveOp,
	type WorkRecord,
} from "@weihung1017/work-store/rules";
import { refuseDuringMigration } from "../migration-marker.js";
import type { BoardStore } from "./store.js";
import {
	LocalBoardError,
	type LocalRelationType,
	type LocalStatusDef,
} from "./types.js";
import { assigneeOf, STATE_OF_TYPE, tierOf } from "./view.js";

/** Who writes: a configured user (id) or a name only (TTT_ACTOR, OS user). */
export interface Actor {
	id?: string;
	name: string;
}
const userOf = (a: Actor) => a.id ?? a.name;
const iso = () => new Date().toISOString();
const ttt = (r: WorkRecord): Record<string, unknown> =>
	(r.ext?.ttt as Record<string, unknown> | undefined) ?? {};
const withTtt = (r: WorkRecord, fields: Record<string, unknown>) => {
	const next = { ...ttt(r), ...fields };
	for (const [k, v] of Object.entries(next))
		if (v === undefined) delete next[k];
	r.ext = { ...(r.ext ?? {}), ttt: next };
};

/** Who holds a record, as a person reads it. */
export function describeHolder(r: WorkRecord): string {
	const h = r.local.holder;
	if (!h) return "nobody";
	if (h.kind === "session") return `sb session ${h.name ?? h.session}`;
	if (h.kind === "device") return `device ${h.label || h.device}`;
	return `user ${h.user}`;
}

/** A refusal or ownership error as a sentence about the record. */
function explain(r: WorkRecord, error: unknown): LocalBoardError {
	if (error instanceof LocalBoardError) return error;
	const l = r.local;
	if (error instanceof OwnershipError) {
		if (l.holder && l.holder.kind !== "user") {
			return new LocalBoardError(
				`${r.alias} is held by ${describeHolder(r)}; through ttt it can only be canceled (${error.message}).`,
			);
		}
		if (l.state === "done" || l.state === "dropped") {
			return new LocalBoardError(
				`${r.alias} is ${l.state === "done" ? "done" : "canceled"}; reopen it first (${error.message}).`,
			);
		}
		if (r.remote) {
			return new LocalBoardError(
				`${r.alias} is bound to ${r.remote.source} ${r.remote.id}; change it there (${error.message}).`,
			);
		}
	}
	const message = error instanceof Error ? error.message : String(error);
	return new LocalBoardError(`${r.alias}: ${message}`);
}

/** One write through `transact` as ttt; a refusal or ownership error says why. */
async function write(
	bs: BoardStore,
	r: WorkRecord,
	fn: (rec: WorkRecord) => WorkRecord | Refusal | undefined,
): Promise<WorkRecord> {
	let refusal: Refusal | undefined;
	// A migration's unfinished switch: the ids may not agree (A-F018)
	await refuseDuringMigration(bs.baseDir);
	try {
		const out = await bs.store.transact(r.uid, "ttt", (rec) => {
			const next = fn(rec);
			if (isRefusal(next)) {
				refusal = next;
				return undefined;
			}
			return next;
		});
		if (refusal) throw new LocalBoardError(`${r.alias}: ${refusal.reason}`);
		return out ?? (await fresh(bs, r));
	} catch (error) {
		throw explain(r, error);
	}
}

async function fresh(bs: BoardStore, r: WorkRecord): Promise<WorkRecord> {
	const got = await bs.store.get(r.uid, { archived: true });
	if (!got) throw new LocalBoardError(`${r.alias} is no longer in the store.`);
	return got;
}

/**
 * The context a claim checks: now, the claiming user, and link states from
 * the store, offered work and tombs included (`linkStates`): ttt does not
 * see offered records, but a wait on one is reached when it ends.
 */
async function ruleCtx(bs: BoardStore, user: string) {
	return {
		now: Date.now(),
		who: { user },
		link: await bs.store.linkStates(),
	};
}

export interface NewIssue {
	title: string;
	description?: string;
	status: LocalStatusDef;
	priority: number;
	labels: string[];
	assignee?: string;
	estimate?: number;
	parentUid?: string;
	cycle?: string;
}

/** A new record in the status asked for, minted by the store's counter. */
export async function createIssue(
	bs: BoardStore,
	input: NewIssue,
	actor: Actor,
): Promise<WorkRecord> {
	await refuseDuringMigration(bs.baseDir);
	const state = STATE_OF_TYPE[input.status.type];
	const now = iso();
	const local: WorkRecord["local"] = {
		state,
		title: input.title,
		...(input.description ? { body: input.description } : {}),
		...(input.estimate !== undefined ? { points: input.estimate } : {}),
		priority: tierOf(input.priority),
	};
	if (state === "claimed") {
		local.holder = { kind: "user", user: input.assignee ?? userOf(actor) };
	} else if (state === "done" || state === "dropped") {
		local.ended = now;
	} else if (input.assignee) {
		local.for = { user: input.assignee };
	}
	const ext: Record<string, unknown> = {
		status: input.status.name,
		labels: [...input.labels],
		priority: input.priority,
		...(input.parentUid ? { parent: input.parentUid } : {}),
		...(input.cycle ? { cycle: input.cycle } : {}),
		...(state === "claimed" ? { started_at: now } : {}),
		...((state === "done" || state === "dropped") && input.assignee
			? { assignee: input.assignee }
			: {}),
	};
	try {
		return await bs.store.create("ttt", {
			by: { ...(actor.id ? { user: actor.id } : {}), name: actor.name },
			local,
			ext: { ttt: ext },
		});
	} catch (error) {
		if (error instanceof StoreRefused) throw new LocalBoardError(error.message);
		throw error;
	}
}

export interface IssueEdit {
	title?: string;
	/** "" clears it */
	description?: string;
	priority?: number;
	estimate?: number;
	labels?: string[];
	/** A uid; null clears it */
	parentUid?: string | null;
	cycle?: string;
}

/** Content and `ext.ttt` fields in one write. */
export async function editIssue(
	bs: BoardStore,
	r: WorkRecord,
	edit: IssueEdit,
): Promise<WorkRecord> {
	return write(bs, r, (rec) => {
		const l = rec.local;
		if (edit.title !== undefined) l.title = edit.title;
		if (edit.description !== undefined) {
			if (edit.description) l.body = edit.description;
			else delete l.body;
		}
		if (edit.estimate !== undefined) l.points = edit.estimate;
		const fields: Record<string, unknown> = {};
		if (edit.priority !== undefined) {
			l.priority = tierOf(edit.priority);
			fields.priority = edit.priority;
		}
		if (edit.labels !== undefined) fields.labels = [...edit.labels];
		if (edit.parentUid !== undefined)
			fields.parent = edit.parentUid ?? undefined;
		if (edit.cycle !== undefined) fields.cycle = edit.cycle;
		if (Object.keys(fields).length) withTtt(rec, fields);
		return rec;
	});
}

/**
 * Assign or unassign. An open or backlog record takes `for {user}`; one a
 * person holds is handed to the new assignee (handOp, one write); an ended
 * one keeps it in `ext.ttt.assignee`.
 */
export async function setAssignee(
	bs: BoardStore,
	r: WorkRecord,
	user: string | undefined,
): Promise<WorkRecord> {
	const l = r.local;
	if (l.state === "done" || l.state === "dropped") {
		return write(bs, r, (rec) => {
			withTtt(rec, { assignee: user });
			return rec;
		});
	}
	if (l.state === "open" || l.state === "backlog") {
		return write(bs, r, (rec) => {
			if (user) rec.local.for = { user };
			else delete rec.local.for;
			return rec;
		});
	}
	if (l.holder?.kind !== "user")
		throw explain(r, new OwnershipError("ttt", ["local.holder"]));
	if (l.holder.user === user) return r;
	if (!user) {
		throw new LocalBoardError(
			`${r.alias} is in progress with ${l.holder.user}; a started issue keeps its holder. Move it back to a todo status first.`,
		);
	}
	// A user hands the claim to another user in one write; `for` follows
	return write(bs, r, (rec) => handOp(rec, { kind: "user", user }, Date.now()));
}

/** Append a comment to `local.notes`, keeping its id, author and time. */
export async function addNote(
	bs: BoardStore,
	r: WorkRecord,
	text: string,
	actor: Actor,
): Promise<WorkRecord> {
	return write(bs, r, (rec) => {
		rec.local.notes = [
			...(rec.local.notes ?? []),
			{
				id: randomUUID(),
				at: iso(),
				text,
				by: {
					...(actor.id ? { user: actor.id } : { unconfigured: true }),
					name: actor.name,
				},
			},
		];
		return rec;
	});
}

/**
 * `blocks` and `blocked_by` are one wait: the blocked record waits on
 * `item:<uid>` of the other. `related` is kept on both, in `ext.ttt`.
 */
export async function relate(
	bs: BoardStore,
	from: WorkRecord,
	type: LocalRelationType,
	to: WorkRecord,
): Promise<void> {
	if (type === "related") {
		for (const [a, b] of [
			[from, to],
			[to, from],
		] as const) {
			await write(bs, a, (rec) => {
				const related = (ttt(rec).related as string[] | undefined) ?? [];
				if (related.includes(b.uid)) return undefined;
				withTtt(rec, { related: [...related, b.uid] });
				return rec;
			});
		}
		return;
	}
	const [blocked, blocker] = type === "blocks" ? [to, from] : [from, to];
	await write(bs, blocked, (rec) => {
		const token = `item:${blocker.uid}`;
		const waits = rec.local.waits ?? [];
		if (waits.includes(token)) return undefined;
		rec.local.waits = [...waits, token];
		return rec;
	});
}

type Step = (rec: WorkRecord) => WorkRecord | Refusal;
interface NamedStep {
	name: string;
	op: Step;
}

/**
 * The ops from `r`'s state to `target`, in order: empty when it is there.
 * An unheld record ends done or canceled in one op (row 18); a held one
 * only by a person's own claim, or canceled (B2).
 */
function plan(
	r: WorkRecord,
	target: LocalState,
	claimUser: string,
	ctx: Awaited<ReturnType<typeof ruleCtx>>,
): NamedStep[] {
	const s = r.local.state;
	const now = Date.now();
	if (s === target) return [];
	const reopen: NamedStep = { name: "reopen", op: (rec) => reopenOp(rec, now) };
	if (s === "done" || s === "dropped") {
		return [reopen, ...plan(stub(r, "open"), target, claimUser, ctx)];
	}
	const end = (outcome: "done" | "dropped"): NamedStep => ({
		name: outcome === "done" ? "finish" : "cancel",
		op: (rec) =>
			releaseOp(rec, {
				now,
				why: `${outcome === "done" ? "done" : "canceled"} through ttt`,
				outcome,
			}),
	});
	if (target === "dropped") return [end("dropped")];
	const shelve = (to: "backlog" | "open"): NamedStep => ({
		name: to === "backlog" ? "shelve" : "unshelve",
		op: (rec) => shelveOp(rec, to, now),
	});
	const claim: NamedStep = {
		name: "claim",
		op: (rec) =>
			claimOp(
				rec,
				{ kind: "user", user: claimUser },
				{ ...ctx, who: { user: claimUser } },
			),
	};
	if (s === "backlog" || s === "open") {
		if (target === "done") return [end("done")];
		if (target === "backlog") return [shelve("backlog")];
		if (target === "open") return [shelve("open")];
		return s === "backlog" ? [shelve("open"), claim] : [claim];
	}
	// claimed
	if (r.local.holder?.kind !== "user") {
		throw new LocalBoardError(
			`${r.alias} is held by ${describeHolder(r)}; through ttt it can only be canceled.`,
		);
	}
	if (target === "done") return [end("done")];
	const back: NamedStep = {
		name: "return",
		op: (rec) =>
			releaseOp(rec, {
				now,
				why: "moved back through ttt",
				outcome: "returned",
			}),
	};
	return target === "backlog" ? [back, shelve("backlog")] : [back];
}

/** `r` as planning sees it after a step lands on `state`. */
const stub = (r: WorkRecord, state: LocalState): WorkRecord => ({
	...r,
	local: { ...r.local, state, holder: undefined },
});

export interface MoveHooks {
	/**
	 * Who a claim the move needs is for. `ttt claim` passes the actor, so a
	 * ticket assigned to someone else is refused as directed; a status move
	 * (`ttt status`, `ttt done`) leaves it out and starts the ticket for its
	 * assignee, else the actor.
	 */
	claimFor?: string;
}

/**
 * Move a record to `status`: the chain of ops from its state to the
 * status's as one `transactSteps` write, the last op also naming the
 * status in `ext.ttt`. A refused step writes nothing: the error names it
 * and says the record is as it was.
 */
export async function moveTo(
	bs: BoardStore,
	start: WorkRecord,
	status: LocalStatusDef,
	actor: Actor,
	hooks: MoveHooks = {},
): Promise<WorkRecord> {
	const target = STATE_OF_TYPE[status.type];
	await refuseDuringMigration(bs.baseDir);
	const r = await fresh(bs, start);
	const claimUser = hooks.claimFor ?? assigneeOf(r) ?? userOf(actor);
	const steps = plan(r, target, claimUser, await ruleCtx(bs, claimUser));
	if (steps.length === 0) {
		if (ttt(r).status === status.name) return r;
		return write(bs, r, (rec) => {
			withTtt(rec, { status: status.name });
			return rec;
		});
	}
	const fields: Record<string, unknown> = { status: status.name };
	const names = steps.map((s) => s.name);
	if (names.includes("claim") && !ttt(r).started_at) fields.started_at = iso();
	// Who did it: an unassigned record ended done keeps the one who ended it
	if (target === "done") fields.assignee = assigneeOf(r) ?? claimUser;
	if (target === "dropped") fields.assignee = assigneeOf(r);
	const last = steps.length - 1;
	const ops: Step[] = steps.map((s, i) =>
		i < last
			? s.op
			: (rec) => {
					const out = s.op(rec);
					if (isRefusal(out)) return out;
					withTtt(out, fields);
					return out;
				},
	);
	try {
		const out = await bs.store.transactSteps(r.uid, "ttt", ops);
		return out ?? (await fresh(bs, r));
	} catch (error) {
		if (error instanceof StepRefused) {
			const at = names[error.step - 1] ?? `step ${error.step}`;
			throw new LocalBoardError(
				`${r.alias} was not moved to ${status.name}: ${at} refused (${error.refusal.reason}). Nothing was written; it is still ${where(r)}.`,
			);
		}
		const e = explain(r, error);
		if (steps.length === 1) throw e;
		throw new LocalBoardError(
			`${e.message} Nothing was written; it is still ${where(r)}.`,
		);
	}
}

/** Where a record stands, for an error. */
const where = (r: WorkRecord) =>
	`${r.local.state}${r.local.holder ? `, held by ${describeHolder(r)}` : ""}`;
