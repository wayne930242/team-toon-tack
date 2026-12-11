/**
 * Every change ttt makes to a local-board record, through the work store's
 * ops and its ownership check (writer `ttt`): create, edit, assign, notes,
 * relations, and status moves. A status move the store has no single
 * transition for (Todo → Done, Backlog → In Progress, Done → Canceled) runs
 * as a chain of single-op writes; one that fails part-way says where the
 * record was left, and a claim the chain made is returned, never left
 * claimed by the user unsaid.
 */
import { randomUUID } from "node:crypto";
import { OwnershipError, StoreRefused } from "@weihung1017/work-store";
import {
	claimOp,
	type Holder,
	isRefusal,
	type LocalState,
	linkStateFrom,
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

function describeHolder(r: WorkRecord): string {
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

/** The context a claim checks: now, the claiming user, links from the store. */
async function ruleCtx(bs: BoardStore, user: string) {
	const { records } = await bs.store.list({ archived: true });
	const info = await bs.info();
	return {
		now: Date.now(),
		who: { user },
		link: linkStateFrom(records, await bs.store.tombs(), info?.binding),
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
 * person holds is returned and claimed again by the new assignee (a chain);
 * an ended one keeps it in `ext.ttt.assignee`.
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
	// Return, assign, and claim again for the new assignee
	const returned = await write(bs, r, (rec) => {
		const out = releaseOp(rec, {
			now: Date.now(),
			why: `reassigned to ${user}`,
			outcome: "returned",
		});
		if (isRefusal(out)) return out;
		out.local.for = { user };
		return out;
	});
	try {
		return await claimFor(bs, returned, user);
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new LocalBoardError(
			`${r.alias} was returned to todo and assigned to ${user}, but not claimed again for them: ${reason}`,
		);
	}
}

async function claimFor(
	bs: BoardStore,
	r: WorkRecord,
	user: string,
): Promise<WorkRecord> {
	const ctx = await ruleCtx(bs, user);
	const holder: Holder = { kind: "user", user };
	return write(bs, r, (rec) => {
		const out = claimOp(rec, holder, ctx);
		if (isRefusal(out)) return out;
		if (!ttt(out).started_at) withTtt(out, { started_at: iso() });
		return out;
	});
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

/** The next single op from `s` toward `target`, or undefined when there. */
function nextStep(
	r: WorkRecord,
	target: LocalState,
	claimUser: string,
	ctx: Awaited<ReturnType<typeof ruleCtx>>,
): { name: string; op: Step } | undefined {
	const s = r.local.state;
	const now = Date.now();
	if (s === target) return undefined;
	if (s === "done" || s === "dropped") {
		return { name: "reopen", op: (rec) => reopenOp(rec, now) };
	}
	if (target === "dropped") {
		return {
			name: "cancel",
			op: (rec) =>
				releaseOp(rec, {
					now,
					why: "canceled through ttt",
					outcome: "dropped",
				}),
		};
	}
	if (s === "backlog") {
		return { name: "unshelve", op: (rec) => shelveOp(rec, "open", now) };
	}
	if (s === "open") {
		if (target === "backlog") {
			return { name: "shelve", op: (rec) => shelveOp(rec, "backlog", now) };
		}
		return {
			name: "claim",
			op: (rec) =>
				claimOp(
					rec,
					{ kind: "user", user: claimUser },
					{ ...ctx, who: { user: claimUser } },
				),
		};
	}
	// claimed
	if (r.local.holder?.kind !== "user") {
		throw new LocalBoardError(
			`${r.alias} is held by ${describeHolder(r)}; through ttt it can only be canceled.`,
		);
	}
	if (target === "done") {
		return {
			name: "finish",
			op: (rec) =>
				releaseOp(rec, { now, why: "done through ttt", outcome: "done" }),
		};
	}
	return {
		name: "return",
		op: (rec) =>
			releaseOp(rec, {
				now,
				why: "moved back through ttt",
				outcome: "returned",
			}),
	};
}

export interface MoveHooks {
	/**
	 * Who a claim the move needs is for. `ttt claim` passes the actor, so a
	 * ticket assigned to someone else is refused as directed; a status move
	 * (`ttt status`, `ttt done`) leaves it out and starts the ticket for its
	 * assignee, else the actor.
	 */
	claimFor?: string;
	/** Test seam: runs after each step of a chain, before the next. */
	afterStep?: (step: string, r: WorkRecord) => void | Promise<void>;
}

/**
 * Move a record to `status`: the chain of single-op writes from its state
 * to the status's, the last one also naming the status in `ext.ttt`. The
 * claim, when one is needed, is for the assignee, else the actor.
 */
export async function moveTo(
	bs: BoardStore,
	start: WorkRecord,
	status: LocalStatusDef,
	actor: Actor,
	hooks: MoveHooks = {},
): Promise<WorkRecord> {
	const target = STATE_OF_TYPE[status.type];
	const claimUser = hooks.claimFor ?? assigneeOf(start) ?? userOf(actor);
	let r = start;
	const done: string[] = [];
	try {
		for (let i = 0; i < 6; i++) {
			const ctx = await ruleCtx(bs, claimUser);
			const step = nextStep(r, target, claimUser, ctx);
			if (!step) break;
			const before = r;
			const last = stateAfter(step.name, target) === target;
			r = await write(bs, r, (rec) => {
				const out = step.op(rec);
				if (isRefusal(out)) return out;
				const fields: Record<string, unknown> = {};
				if (step.name === "claim" && !ttt(out).started_at)
					fields.started_at = iso();
				if (step.name === "finish" || step.name === "cancel") {
					fields.assignee = assigneeOf(before);
				}
				if (last) fields.status = status.name;
				if (Object.keys(fields).length) withTtt(out, fields);
				return out;
			});
			done.push(step.name);
			await hooks.afterStep?.(step.name, r);
		}
		if (r.local.state !== target) {
			throw new LocalBoardError(`${r.alias} did not reach ${status.name}.`);
		}
		if (ttt(r).status !== status.name) {
			r = await write(bs, r, (rec) => {
				withTtt(rec, { status: status.name });
				return rec;
			});
		}
		return r;
	} catch (error) {
		if (done.length === 0) throw explain(r, error);
		throw await partial(bs, start, r, status, done, error);
	}
}

/** The state a step lands on. */
function stateAfter(step: string, target: LocalState): LocalState {
	switch (step) {
		case "reopen":
		case "unshelve":
		case "return":
			return "open";
		case "shelve":
			return "backlog";
		case "claim":
			return "claimed";
		case "finish":
			return "done";
		default:
			return target === "dropped" ? "dropped" : target;
	}
}

/**
 * A chain that stopped part-way: a claim it made is returned, and the
 * error says where the record was left.
 */
async function partial(
	bs: BoardStore,
	start: WorkRecord,
	written: WorkRecord,
	status: LocalStatusDef,
	done: string[],
	error: unknown,
): Promise<LocalBoardError> {
	const reason = error instanceof Error ? error.message : String(error);
	let now = written;
	let stale = "";
	try {
		now = await fresh(bs, start);
	} catch {
		stale = " (as last written; the record cannot be read now)";
	}
	let undone = "";
	if (
		done.includes("claim") &&
		now.local.state === "claimed" &&
		now.local.holder?.kind === "user" &&
		start.local.state !== "claimed"
	) {
		try {
			now = await write(bs, now, (rec) =>
				releaseOp(rec, {
					now: Date.now(),
					why: `move to ${status.name} stopped`,
					outcome: "returned",
				}),
			);
			undone = " The claim this move made was returned.";
		} catch (e) {
			undone = ` Its claim could not be returned (${e instanceof Error ? e.message : e}): it is still claimed by ${describeHolder(now)}.`;
		}
	}
	const where = `${now.local.state}${now.local.holder ? `, held by ${describeHolder(now)}` : ""}${stale}`;
	return new LocalBoardError(
		`${start.alias} was not moved to ${status.name}: ${reason} After ${done.join(", ")} it is left ${where}.${undone}`,
	);
}
