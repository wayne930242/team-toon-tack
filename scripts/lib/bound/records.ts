/**
 * The handoff points write the work store (work-store spec §9 row 4): the
 * record of a remote ticket is bound, refreshed, claimed, returned and
 * ended where ttt claims, hands off, closes, creates or syncs it.
 *
 * Each write goes through the store's ops and ownership check: the record's
 * `remote` and the end or reopen a remote close or reopen makes are the
 * `sync` writer's; a claim, a hand within the user kind and a return are
 * `ttt`'s, the side of a user holder. A record held by an sb session or a
 * device keeps its holder: only sb moves it. A record offered to sessions
 * (`local.reach`) is absent to ttt: `list()` leaves it out and the store
 * refuses every ttt and sync write on it.
 *
 * The source has already moved when these run, so a store write that
 * fails is reported on stderr and the command's own result stands; no
 * source is called here.
 */
import os from "node:os";
import {
	type Holder,
	type NewRecord,
	openStore,
	type Remote,
	type Step,
	StoreBusy,
	type StoreInfo,
	type WorkRecord,
} from "@weihung1017/work-store";
import {
	bindOp,
	claimOp,
	handOp,
	refuseCrossSource,
	releaseOp,
	reopenOp,
	resolveBare,
	shelveOp,
} from "@weihung1017/work-store/rules";
import {
	type Config,
	getCurrentUserKeys,
	getUserIdentities,
	type LocalConfig,
} from "../../utils.js";
import { type BoardStore, boardStore } from "../local/store.js";
import {
	closedAs,
	refreshedRemote,
	remoteOf,
	sameId,
	type TicketFacts,
} from "./facts.js";

export interface BoundContext {
	bs: BoardStore;
	/** The user a claim records as the holder: a ttt user id */
	user: string;
	/** The user's owner identities: a ticket assigned to one of them is theirs */
	identities: string[];
	log: (line: string) => void;
}

/** The context of the workspace a command runs in. */
export function boundContext(
	config: Config,
	localConfig: LocalConfig,
	bs: BoardStore = boardStore(),
): BoundContext {
	const identities = getUserIdentities(config, localConfig);
	const [key] = getCurrentUserKeys(localConfig);
	const user =
		(key ? config.users[key]?.id || key : undefined) ??
		identities[0] ??
		(process.env.TTT_ACTOR || os.userInfo().username);
	return { bs, user, identities, log: (line) => console.error(line) };
}

const ended = (r: WorkRecord) =>
	r.local.state === "done" || r.local.state === "dropped";
const iso = (ms: number) => new Date(ms).toISOString();
const messageOf = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

/** The record bound to this ticket. */
export function findBound(
	records: readonly WorkRecord[],
	remote: Pick<Remote, "source" | "target" | "id">,
): WorkRecord | undefined {
	return records.find(
		(r) =>
			r.remote?.source === remote.source &&
			r.remote.target === remote.target &&
			sameId(r.remote.id, remote.id),
	);
}

/** The ticket sb's migration kept beside an unbound item (`ext.sb.ticket`, spec §8). */
const sbTicketOf = (r: WorkRecord): string | undefined => {
	const t = (r.ext?.sb as Record<string, unknown> | undefined)?.ticket;
	return typeof t === "string" && t ? t : undefined;
};

/** A live, unbound record sb's migration tied to this ticket. */
function findSbTicket(
	records: readonly WorkRecord[],
	id: string,
): WorkRecord | undefined {
	return records.find((r) => {
		const t = sbTicketOf(r);
		return !r.remote && !ended(r) && t !== undefined && sameId(t, id);
	});
}

/**
 * Why a close or handoff of ticket `id` is refused: a record bound to that
 * id under another source or a target outside the binding (or with no
 * binding at all), and none bound to it within the binding. Read only.
 */
export async function crossSourceRefusal(
	bs: BoardStore,
	id: string,
	op: "close" | "handoff",
): Promise<string | undefined> {
	const info = await bs.info();
	if (!info) return undefined;
	const { records } = await bs.store.list();
	const named = records.filter((r) => r.remote && sameId(r.remote.id, id));
	const refusals = named.map((r) => ({
		r,
		refusal: refuseCrossSource(r, info, op),
	}));
	if (refusals.length === 0 || refusals.some((x) => !x.refusal)) {
		return undefined;
	}
	const [{ r, refusal }] = refusals;
	return `work-store record ${r.alias} is bound to ${r.remote?.source} ${r.remote?.target} ${r.remote?.id}: ${refusal?.reason}`;
}

/** What one sync did to the store, by kind of change. */
export interface BoundSummary {
	created: number;
	bound: number;
	refreshed: number;
	ended: number;
	reopened: number;
	failed: number;
}

/** A source read of a ticket, as `ttt sync` hands it over. */
export interface SyncedTicket {
	facts: TicketFacts;
	/** A display filter hides it: its record is refreshed, none is created */
	hidden?: boolean;
}

/**
 * The bound records of one workspace's store: read once, then written
 * record by record. Undefined (from `open`) when the store has no binding:
 * a local board, or a workspace no ttt 4 sync or init bound yet.
 */
export class BoundRecords {
	readonly summary: BoundSummary = {
		created: 0,
		bound: 0,
		refreshed: 0,
		ended: 0,
		reopened: 0,
		failed: 0,
	};

	private constructor(
		readonly ctx: BoundContext,
		readonly info: StoreInfo,
		private records: WorkRecord[],
	) {}

	static async open(ctx: BoundContext): Promise<BoundRecords | undefined> {
		const info = await ctx.bs.info();
		if (!info?.binding) return undefined;
		const { records } = await ctx.bs.store.list();
		return new BoundRecords(ctx, info, records);
	}

	/** The ticket is the user's, or nobody's. */
	mineOrFree(facts: TicketFacts): boolean {
		if (!facts.assignee) return true;
		return this.ctx.identities.some((i) => sameId(i, facts.assignee ?? ""));
	}

	private remember(r: WorkRecord | undefined): WorkRecord | undefined {
		if (!r) return r;
		const at = this.records.findIndex((x) => x.uid === r.uid);
		if (at >= 0) this.records[at] = r;
		else this.records.push(r);
		return r;
	}

	/** One write of `steps` by `writer`; a refusal or a busy lock is reported, not thrown. */
	private async write(
		r: WorkRecord,
		writer: "ttt" | "sync",
		steps: Step[],
		id: string,
	): Promise<WorkRecord | undefined> {
		try {
			return this.remember(
				await this.ctx.bs.store.transactSteps(r.uid, writer, steps),
			);
		} catch (error) {
			this.summary.failed++;
			this.ctx.log(
				`⚠ work store: ${id} (${r.alias}) not recorded: ${messageOf(error)}`,
			);
			return undefined;
		}
	}

	/**
	 * Record a read of the ticket: refresh the record bound to it (ending it
	 * when the ticket closed, reopening it with `reopen` when it is open
	 * again), else bind the live record sb's migration tied to it, else,
	 * with `create`, make one: done or dropped for a closed ticket, backlog
	 * for a backlog one, else open. Returns the record after.
	 */
	async apply(
		facts: TicketFacts,
		o: { create: boolean; reopen: boolean },
	): Promise<WorkRecord | undefined> {
		const now = Date.now();
		const remote = remoteOf(this.info, facts, now);
		if (!remote) return undefined;
		const closed = closedAs(facts.type);
		const hit = findBound(this.records, remote);
		if (hit) return this.update(hit, remote, facts, now, o.reopen);

		const sb = findSbTicket(this.records, facts.id);
		if (sb) {
			const steps: Step[] = [(r) => bindOp(r, remote, this.info, now)];
			if (closed) steps.push(this.endStep(facts, closed, now));
			const out = await this.write(sb, "sync", steps, facts.id);
			if (out) {
				this.summary.bound++;
				if (closed) this.summary.ended++;
			}
			return out;
		}
		if (!o.create) return undefined;

		const state = closed ?? (facts.type === "backlog" ? "backlog" : "open");
		const input: NewRecord = {
			by: { user: this.ctx.user },
			local: {
				state,
				title: facts.title || facts.id,
				...(closed ? { ended: iso(now) } : {}),
			},
			remote: { ...remote, bound: iso(now) },
		};
		try {
			const made = await this.createOnce(remote, input);
			if (!made.created) {
				return this.update(made.record, remote, facts, now, o.reopen);
			}
			this.summary.created++;
			return this.remember(made.record);
		} catch (error) {
			this.summary.failed++;
			this.ctx.log(
				`⚠ work store: no record made for ${facts.id}: ${messageOf(error)}`,
			);
			return undefined;
		}
	}

	private endStep(
		facts: TicketFacts,
		outcome: "done" | "dropped",
		now: number,
	): Step {
		return (r) =>
			releaseOp(r, {
				now,
				why: `${facts.id} is ${facts.status} at the source`,
				outcome,
			});
	}

	/** Refresh a bound record; the end goes last, so a holder's claim ends in the chain's last step. */
	private async update(
		r: WorkRecord,
		remote: Remote,
		facts: TicketFacts,
		now: number,
		reopen: boolean,
	): Promise<WorkRecord | undefined> {
		const closed = closedAs(facts.type);
		const refresh: Step = (x) => ({
			...x,
			remote: refreshedRemote(x.remote ?? remote, remote),
		});
		const steps: Step[] = [];
		let change: "ended" | "reopened" | "refreshed" = "refreshed";
		if (closed && !ended(r)) {
			steps.push(refresh, this.endStep(facts, closed, now));
			change = "ended";
		} else if (!closed && ended(r) && reopen) {
			steps.push((x) => reopenOp(x, now), refresh);
			change = "reopened";
		} else {
			steps.push(refresh);
		}
		const out = await this.write(r, "sync", steps, facts.id);
		if (out) this.summary[change]++;
		return out;
	}

	/**
	 * Create the ticket's record under the store lock, which every ttt
	 * create of a bound record takes, so two runs never make two records for
	 * one ticket; one made meanwhile is returned instead. A busy lock is
	 * retried for up to 10 s.
	 */
	private async createOnce(
		remote: Remote,
		input: NewRecord,
	): Promise<{ record: WorkRecord; created: boolean }> {
		const store = openStore(this.ctx.bs.dir);
		const deadline = Date.now() + 10_000;
		for (;;) {
			try {
				return store.exclusive(() => {
					const hit = findBound(store.list().records, remote);
					return hit
						? { record: hit, created: false }
						: { record: store.create("sync", input), created: true };
				});
			} catch (error) {
				if (!(error instanceof StoreBusy) || Date.now() > deadline) {
					throw error;
				}
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
		}
	}

	/**
	 * The user's claim on the record: an open one is claimed (a backlog one
	 * unshelved first), another user's is handed over, and one an sb session
	 * or a device holds keeps its holder.
	 */
	async claimFor(
		r: WorkRecord,
		facts: TicketFacts,
	): Promise<WorkRecord | undefined> {
		const now = Date.now();
		const user = this.ctx.user;
		const l = r.local;
		if (l.state === "claimed" && l.holder) {
			const h = l.holder;
			if (h.kind === "user" && h.user === user) return r;
			if (h.kind === "user") {
				return this.write(
					r,
					"ttt",
					[(x) => handOp(x, { kind: "user", user }, now)],
					facts.id,
				);
			}
			this.ctx.log(
				`ℹ work store: ${facts.id} (${r.alias}) stays with ${describeHolder(h)}; sb moves its claim.`,
			);
			return r;
		}
		const link = await this.ctx.bs.store.linkStates();
		const claim: Step = (x) =>
			claimOp(x, { kind: "user", user }, { now, who: { user }, link });
		if (l.state === "open") return this.write(r, "ttt", [claim], facts.id);
		if (l.state === "backlog") {
			return this.write(
				r,
				"ttt",
				[(x) => shelveOp(x, "open", now), claim],
				facts.id,
			);
		}
		return r;
	}

	/** A claim at the source: the record is bound (made, or reopened), then claimed for the user. */
	async claim(facts: TicketFacts): Promise<WorkRecord | undefined> {
		const r = await this.apply(facts, { create: true, reopen: true });
		return r && !ended(r) ? this.claimFor(r, facts) : r;
	}

	/** A close at the source: a completed or canceled ticket ends its record, made if missing. */
	async close(facts: TicketFacts): Promise<WorkRecord | undefined> {
		return this.apply(facts, {
			create: closedAs(facts.type) !== null,
			reopen: false,
		});
	}

	/** A handoff: the record is bound; with `released`, the user's claim goes back to open. */
	async handoff(
		facts: TicketFacts,
		released: boolean,
	): Promise<WorkRecord | undefined> {
		const r = await this.apply(facts, { create: true, reopen: false });
		const h = r?.local.holder;
		if (!r || !released || h?.kind !== "user" || h.user !== this.ctx.user) {
			return r;
		}
		const now = Date.now();
		return this.write(
			r,
			"ttt",
			[
				(x) =>
					releaseOp(x, {
						now,
						why: "released with the handoff",
						outcome: "returned",
					}),
			],
			facts.id,
		);
	}

	/**
	 * A ticket ttt created: bound to `item` (a promotion keeps the record,
	 * its uid and its `item:` waiters), else a record of its own; one
	 * created in a started status for the user is claimed for them.
	 */
	async created(
		facts: TicketFacts,
		item?: WorkRecord,
	): Promise<WorkRecord | undefined> {
		let r: WorkRecord | undefined;
		if (item) {
			const now = Date.now();
			const remote = remoteOf(this.info, facts, now);
			if (!remote) {
				this.ctx.log(
					`⚠ work store: ${facts.id} is outside the store's binding; ${item.alias} stays unbound.`,
				);
				return undefined;
			}
			r = await this.write(
				item,
				"sync",
				[(x) => bindOp(x, remote, this.info, now)],
				facts.id,
			);
			if (r) this.summary.bound++;
		} else {
			r = await this.apply(facts, { create: true, reopen: false });
		}
		if (
			r &&
			facts.type === "started" &&
			facts.assignee &&
			this.mineOrFree(facts)
		) {
			r = await this.claimFor(r, facts);
		}
		return r;
	}

	/**
	 * Tickets bound here, or tied by sb's migration, that are still live
	 * and absent from `seen`: a sync reads them at the source to learn
	 * whether they closed.
	 */
	absent(seen: ReadonlySet<string>): string[] {
		const b = this.info.binding;
		const ids = new Set<string>();
		for (const r of this.records) {
			if (ended(r)) continue;
			let id: string | undefined;
			if (r.remote) {
				const inBinding =
					r.remote.source === b?.source && b.targets.includes(r.remote.target);
				if (inBinding) id = r.remote.id;
			} else {
				const t = sbTicketOf(r);
				if (t && resolveBare(t, this.info, new Map()).kind === "ticket") id = t;
			}
			if (id && !seen.has(id.toUpperCase())) ids.add(id);
		}
		return [...ids];
	}
}

/** Who holds a record, in words. */
function describeHolder(h: Holder): string {
	if (h.kind === "session") return `sb session ${h.name ?? h.session}`;
	if (h.kind === "device") return `device ${h.label}`;
	return `user ${h.user}`;
}

/**
 * `ttt sync`'s part (the `sync` writer): every ticket read refreshes its
 * record, ending it when the ticket closed and reopening it when it is
 * open again; sb's migrated records naming a ticket get bound; a Todo
 * ticket that is the user's or unassigned gets a record when it has none.
 * A full sync then reads, through `read`, each ticket still live in the
 * store that the sync did not read, so a ticket closed outside the sync's
 * filter ends its record too. Returns what changed, or undefined when the
 * store has no binding.
 */
export async function syncBound(
	ctx: BoundContext,
	tickets: readonly SyncedTicket[],
	o: {
		full: boolean;
		read?: (id: string) => Promise<TicketFacts | null>;
	},
): Promise<BoundSummary | undefined> {
	const br = await BoundRecords.open(ctx);
	if (!br) return undefined;
	for (const { facts, hidden } of tickets) {
		const todo = facts.type === "unstarted" && br.mineOrFree(facts);
		await br.apply(facts, { create: !hidden && todo, reopen: true });
	}
	if (o.full && o.read) {
		const seen = new Set(tickets.map((t) => t.facts.id.toUpperCase()));
		const ids = br.absent(seen);
		if (ids.length > 0) {
			ctx.log(
				`Checking ${ids.length} work-store record(s) outside the sync at the source...`,
			);
		}
		for (const id of ids) {
			let facts: TicketFacts | null;
			try {
				facts = await o.read(id);
			} catch (error) {
				ctx.log(
					`⚠ work store: could not read ${id} (${messageOf(error)}); its record is left as it is.`,
				);
				continue;
			}
			if (!facts) {
				ctx.log(
					`⚠ work store: ${id} is not at the source; its record is left as it is.`,
				);
				continue;
			}
			await br.apply(facts, { create: false, reopen: true });
		}
	}
	return br.summary;
}
