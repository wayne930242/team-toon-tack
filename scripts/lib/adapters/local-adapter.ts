/**
 * Local adapter: the task source is the local board in the work store
 * (lib/local/store.ts). Record aliases double as source IDs (`MP-3` is
 * both); statuses and labels come from the board, users from config.toon.
 * Every write goes through the store's ops (lib/local/moves.ts).
 */

import fs from "node:fs/promises";
import os from "node:os";
import { decode } from "@toon-format/toon";
import type { WorkRecord } from "@weihung1017/work-store";
import { claimable } from "@weihung1017/work-store/rules";
import type { Config, LocalConfig } from "../../utils.js";
import {
	type Actor,
	addNote,
	createIssue as createRecord,
	describeHolder,
	editIssue,
	type IssueEdit,
	moveTo,
	relate,
	setAssignee,
} from "../local/moves.js";
import { type BoardStore, boardStore } from "../local/store.js";
import {
	type LocalBoard,
	LocalBoardError,
	type LocalComment,
	type LocalIssue,
	type LocalStatusDef,
} from "../local/types.js";
import { forUser, issueViews, type StatusPrefs } from "../local/view.js";
import { failedWrite, TttError } from "../machine/index.js";
import { getPaths } from "../paths.js";
import { closedAs } from "../ticket-state.js";
import { canceledRefusal } from "./refusals.js";
import type {
	ClaimOutcome,
	CreateIssueOptions,
	GetIssuesOptions,
	InitData,
	SourceCycle,
	SourceIssue,
	SourceLabel,
	SourceRelationType,
	SourceStatus,
	SourceTeam,
	SourceUser,
	SourceWrite,
	TaskSourceAdapter,
	UpdateIssueFields,
} from "./types.js";

type Result = SourceWrite;

function errorResult(error: unknown): Result {
	return failedWrite(error);
}

/** Linear-style branch name: `mp-3-fix-login-flow`. */
function branchName(issue: LocalIssue): string {
	const slug = issue.title
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 40)
		.replace(/-+$/, "");
	return slug
		? `${issue.identifier.toLowerCase()}-${slug}`
		: issue.identifier.toLowerCase();
}

export class LocalAdapter implements TaskSourceAdapter {
	readonly type = "local" as const;
	readonly supportsEstimate = true;
	private actor?: { id?: string; name: string };

	/**
	 * `bs` defaults to the workspace's board. Beside a remote source (a
	 * routing adapter's), source ids are `local:<alias>`, which no remote
	 * source hands out.
	 */
	constructor(
		private readonly config: Config,
		private readonly bs: BoardStore = boardStore(),
	) {}

	private sourceIdOf(issue: LocalIssue): string {
		return this.bs.options.beside
			? `local:${issue.identifier}`
			: issue.identifier;
	}

	/** The configured statuses commands move to, for the status display rule. */
	private prefs(): StatusPrefs {
		const st = this.config.status_transitions;
		const todo = Array.isArray(st?.todo) ? st?.todo[0] : st?.todo;
		return {
			...(todo ? { unstarted: todo } : {}),
			...(st?.in_progress ? { started: st.in_progress } : {}),
			...(st?.done ? { completed: st.done } : {}),
		};
	}

	/** Who is writing: the first current_user, else TTT_ACTOR or the OS user. */
	private async getActor(): Promise<{ id?: string; name: string }> {
		if (this.actor) return this.actor;
		let local: Partial<LocalConfig> = {};
		try {
			local = decode(await fs.readFile(getPaths().localPath, "utf8"), {
				strict: false,
			}) as Partial<LocalConfig>;
		} catch {
			// No local.toon: fall back below
		}
		const key = Array.isArray(local.current_user)
			? local.current_user[0]
			: local.current_user;
		const user = key ? this.config.users?.[key] : undefined;
		this.actor = user
			? { id: user.id, name: user.displayName }
			: { name: process.env.TTT_ACTOR || os.userInfo().username };
		return this.actor;
	}

	/**
	 * The author's user id: recorded with the comment, none for one written
	 * by no configured user, or, only for a comment written before ttt
	 * recorded either, the one configured user with its display name. The
	 * name alone never vouches for a new comment: TTT_ACTOR can be any name
	 */
	private authorIdOf(c: LocalComment): { authorId?: string } {
		if (c.user_id) return { authorId: c.user_id };
		// No configured author: an authorId no user has, so nobody matches
		if (c.unconfigured) return { authorId: "" };
		const named = Object.values(this.config.users ?? {}).filter(
			(u) => c.user !== undefined && u.displayName === c.user,
		);
		return named.length === 1 ? { authorId: named[0].id } : {};
	}

	private userById(id: string | undefined) {
		if (!id) return undefined;
		return Object.values(this.config.users ?? {}).find((u) => u.id === id);
	}

	private toSourceIssue(
		board: LocalBoard,
		issue: LocalIssue,
		detail: boolean,
	): SourceIssue {
		const status = board.statuses.find((s) => s.name === issue.state);
		return {
			id: issue.identifier,
			sourceId: this.sourceIdOf(issue),
			title: issue.title,
			description: issue.description,
			status: issue.state,
			statusId: status?.id ?? "",
			assigneeId: issue.assignee,
			assigneeEmail: this.userById(issue.assignee)?.email || undefined,
			assignees: emailsOf(this.userById(issue.assignee)?.email),
			priority: issue.priority,
			labels: [...issue.labels],
			parentIssueId: issue.parent,
			branchName: branchName(issue),
			estimate: issue.estimate,
			relations:
				issue.relations.length > 0
					? issue.relations.map((r) => ({ type: r.type, issueId: r.issue }))
					: undefined,
			comments:
				detail && issue.comments.length > 0
					? issue.comments.map((c) => ({
							id: c.id,
							body: c.body,
							createdAt: c.created_at,
							user: c.user,
							...this.authorIdOf(c),
						}))
					: undefined,
			...(issue.uid ? { link: `item:${issue.uid}` } : {}),
		};
	}

	private checkTeam(board: LocalBoard, teamId: string): void {
		if (teamId !== board.team.key) {
			throw new Error(
				`Team "${teamId}" is not this board's team (${board.team.key}).`,
			);
		}
	}

	private statusById(board: LocalBoard, statusId: string): LocalStatusDef {
		const status =
			board.statuses.find((s) => s.id === statusId) ??
			board.statuses.find(
				(s) => s.name.toLowerCase() === statusId.toLowerCase(),
			);
		if (!status) {
			throw new Error(
				`Status "${statusId}" is not on the board. Available: ${board.statuses.map((s) => s.name).join(", ")}`,
			);
		}
		return status;
	}

	private labelNames(board: LocalBoard, labelIds: string[]): string[] {
		return labelIds.map((id) => {
			const label =
				board.labels.find((l) => l.id === id) ??
				board.labels.find((l) => l.name.toLowerCase() === id.toLowerCase());
			if (!label) {
				throw new Error(
					`Label "${id}" is not on the board. Available: ${board.labels.map((l) => l.name).join(", ") || "(none)"}`,
				);
			}
			return label.name;
		});
	}

	private checkUser(userId: string): void {
		if (!this.userById(userId)) {
			throw new Error(`User "${userId}" is not in config.toon users.`);
		}
	}

	/** The record a source id names, or a not-on-the-board refusal. */
	private async require(
		id: string,
		records?: WorkRecord[],
	): Promise<WorkRecord> {
		const r = await this.bs.find(id, records);
		if (!r) {
			throw new LocalBoardError(`Issue ${id} is not on the local board.`);
		}
		return r;
	}

	/** Refuse a parent that would make the issue its own ancestor. */
	private async checkParent(
		child: WorkRecord | undefined,
		parentId: string,
	): Promise<WorkRecord> {
		const records = await this.bs.records();
		const parent = await this.bs.find(parentId, records);
		if (!parent)
			throw new Error(`Parent issue ${parentId} is not on the board.`);
		const byUid = new Map(records.map((r) => [r.uid, r]));
		let current: WorkRecord | undefined = parent;
		const seen = new Set<string>();
		while (current) {
			if (child && current.uid === child.uid) {
				throw new Error(
					`${parent.alias} cannot be the parent of ${child.alias}: a cycle.`,
				);
			}
			if (seen.has(current.uid)) break;
			seen.add(current.uid);
			const up: unknown = (
				current.ext?.ttt as Record<string, unknown> | undefined
			)?.parent;
			current = typeof up === "string" ? byUid.get(up) : undefined;
		}
		return parent;
	}

	async validateConnection(): Promise<void> {
		if (!(await this.bs.exists())) {
			throw new TttError(
				"not_found",
				`No local board in the work store (${this.bs.dir}): run 'ttt init --source local'.`,
			);
		}
	}

	async getTeams(): Promise<SourceTeam[]> {
		const board = await this.bs.board();
		return [{ id: board.team.key, name: board.team.name }];
	}

	async getUsers(_teamId: string): Promise<SourceUser[]> {
		return Object.values(this.config.users ?? {}).map((u) => ({
			id: u.id,
			email: u.email || undefined,
			displayName: u.displayName,
		}));
	}

	async getStatuses(teamId: string): Promise<SourceStatus[]> {
		const board = await this.bs.board();
		this.checkTeam(board, teamId);
		return board.statuses.map((s, position) => ({
			id: s.id,
			name: s.name,
			type: s.type,
			position,
		}));
	}

	async getLabels(teamId: string): Promise<SourceLabel[]> {
		const board = await this.bs.board();
		this.checkTeam(board, teamId);
		return board.labels.map((l) => ({ ...l }));
	}

	async getCurrentCycle(teamId: string): Promise<SourceCycle | null> {
		const board = await this.bs.board();
		this.checkTeam(board, teamId);
		const cycle = board.current_cycle;
		return cycle
			? {
					id: cycle.id,
					name: cycle.name,
					startDate: cycle.start_date,
					endDate: cycle.end_date,
				}
			: null;
	}

	async getIssues(options: GetIssuesOptions): Promise<SourceIssue[]> {
		const board = await this.bs.board();
		this.checkTeam(board, options.teamId);
		const statuses = options.statusNames?.length
			? new Set(options.statusNames)
			: undefined;
		const labels = options.labelNames?.length
			? new Set(options.labelNames)
			: undefined;
		const assignees = options.assigneeEmails?.length
			? new Set(options.assigneeEmails.map((e) => e.toLowerCase()))
			: undefined;
		const excluded = new Set(options.excludeLabels ?? []);
		const creatorEmails = options.creator?.emails?.map((e) => e.toLowerCase());
		const creatorNeedle = options.creator?.match?.toLowerCase();

		const all = issueViews(board, await this.bs.records(), this.prefs());
		const matches = all.filter((issue) => {
			if (options.cycleId && issue.cycle !== options.cycleId) return false;
			if (statuses && !statuses.has(issue.state)) return false;
			if (labels && !issue.labels.some((l) => labels.has(l))) return false;
			if (issue.labels.some((l) => excluded.has(l))) return false;
			if (assignees) {
				const email = this.userById(issue.assignee)?.email?.toLowerCase();
				if (!email || !assignees.has(email)) return false;
			}
			if (creatorEmails?.length || creatorNeedle) {
				const creator = this.userById(issue.creator);
				const email = creator?.email?.toLowerCase() ?? "";
				if (creatorEmails?.length) {
					if (!creatorEmails.includes(email)) return false;
				} else if (
					creatorNeedle &&
					![creator?.displayName ?? "", email, issue.creator ?? ""].some((v) =>
						v.toLowerCase().includes(creatorNeedle),
					)
				) {
					return false;
				}
			}
			return true;
		});
		// A child or blocker can be outside the requested statuses or assignees.
		const kinds = new Map(board.statuses.map((s) => [s.name, s.type]));
		const states = new Map(all.map((i) => [i.identifier, kinds.get(i.state)]));
		const children = new Map<string, NonNullable<SourceIssue["children"]>>();
		for (const issue of all) {
			const statusType = states.get(issue.identifier);
			if (!issue.parent || !statusType) continue;
			const siblings = children.get(issue.parent) ?? [];
			siblings.push({ id: issue.identifier, status: issue.state, statusType });
			children.set(issue.parent, siblings);
		}
		return matches.slice(0, options.limit ?? matches.length).map((issue) => {
			const waits = issue.relations
				.filter((r) => r.type === "blocked_by")
				.map((r) => r.issue);
			return {
				...this.toSourceIssue(board, issue, false),
				createdAt: issue.created_at,
				children: children.get(issue.identifier) ?? [],
				// A wait on work outside the board has no visible ticket id.
				blockers: waits.every((id) => states.has(id))
					? waits.filter((id) => closedAs(states.get(id)) === null)
					: undefined,
			};
		});
	}

	async getIssue(issueId: string): Promise<SourceIssue | null> {
		const board = await this.bs.board();
		const issue = await this.bs.issue(issueId, this.prefs());
		return issue ? this.toSourceIssue(board, issue, true) : null;
	}

	async searchIssue(identifier: string): Promise<SourceIssue | null> {
		return this.getIssue(identifier);
	}

	/**
	 * `ttt claim`: start the ticket for the actor. One assigned to someone
	 * else, waiting, or blocked until later is refused with the store's
	 * reason; one the actor holds already is a re-claim.
	 */
	async claimIssue(
		issue: Pick<SourceIssue, "id" | "sourceId">,
		_me: string,
	): Promise<ClaimOutcome> {
		try {
			const actor = await this.getActor();
			const user = actor.id ?? actor.name;
			const assignees = emailsOf(this.userById(actor.id)?.email);
			const record = await this.require(issue.sourceId);
			const h = record.local.holder;
			if (h?.kind === "user" && h.user === user) {
				return { kind: "reclaimed", assignees };
			}
			// Held by another person, an sb session or a device: not taken over
			if (record.local.state === "claimed") {
				return { kind: "contested", by: describeHolder(record) };
			}
			const board = await this.bs.board();
			const name = this.config.status_transitions?.in_progress;
			const status =
				board.statuses.find((s) => s.name === name && s.type === "started") ??
				board.statuses.find((s) => s.type === "started");
			if (!status) {
				return { kind: "refused", reason: "The board has no started status." };
			}
			await moveTo(this.bs, record, status, actor, { claimFor: user });
			return { kind: "claimed", assignees };
		} catch (error) {
			const failed = errorResult(error);
			return {
				kind: "refused",
				reason: failed.error ?? String(error),
				...(failed.errorCode ? { errorCode: failed.errorCode } : {}),
			};
		}
	}

	/** Who writes, as the store records a holder or author. */
	async whoAmI(): Promise<Actor> {
		return this.getActor();
	}

	/**
	 * What `claim next` may hand this user: the records the store calls
	 * claimable for them (open, no wait, time, direction or due block; never
	 * a backlog record or one a session, device or person holds). Their own
	 * (assigned to them) come first; with none, the unassigned ones.
	 */
	async claimCandidates(): Promise<SourceIssue[]> {
		const actor = await this.getActor();
		const user = actor.id ?? actor.name;
		const board = await this.bs.board();
		const records = await this.bs.records();
		// Link states over every record, offered work included (ttt sees none)
		const ctx = {
			now: Date.now(),
			who: { user },
			link: await this.bs.store.linkStates(),
		};
		const open = records.filter((r) => claimable(r, ctx));
		const mine = open.filter((r) => forUser(r) === user);
		const picked = new Set(
			(mine.length > 0 ? mine : open.filter((r) => !forUser(r))).map(
				(r) => r.uid,
			),
		);
		return issueViews(board, records, this.prefs())
			.filter((i) => i.uid && picked.has(i.uid))
			.map((i) => this.toSourceIssue(board, i, false));
	}

	async updateIssueStatus(sourceId: string, statusId: string): Promise<Result> {
		try {
			const board = await this.bs.board();
			const status = this.statusById(board, statusId);
			await moveTo(
				this.bs,
				await this.require(sourceId),
				status,
				await this.getActor(),
			);
			return { success: true };
		} catch (error) {
			return errorResult(error);
		}
	}

	async refuseCompletion(sourceId: string): Promise<string | undefined> {
		const issue = await this.getIssue(sourceId);
		const { statuses } = await this.bs.board();
		const status = statuses.find((s) => s.id === issue?.statusId);
		return issue && status && closedAs(status.type) === "dropped"
			? canceledRefusal(issue.id, "the local board", status.name)
			: undefined;
	}

	async addComment(sourceId: string, body: string): Promise<Result> {
		try {
			await addNote(
				this.bs,
				await this.require(sourceId),
				body,
				await this.getActor(),
			);
			return { success: true };
		} catch (error) {
			return errorResult(error);
		}
	}

	/** The status a new issue starts in when none is given: Todo, as configured. */
	private defaultStatus(board: LocalBoard): LocalStatusDef {
		const todo = this.config.status_transitions?.todo;
		const name = Array.isArray(todo) ? todo[0] : todo;
		return (
			board.statuses.find((s) => s.name === name) ??
			board.statuses.find((s) => s.type === "unstarted") ??
			board.statuses[0]
		);
	}

	async createIssue(
		options: CreateIssueOptions,
	): Promise<SourceWrite & { issue?: SourceIssue }> {
		try {
			const actor = await this.getActor();
			if (options.assigneeId) this.checkUser(options.assigneeId);
			const board = await this.bs.board();
			this.checkTeam(board, options.teamId);
			const status = options.statusId
				? this.statusById(board, options.statusId)
				: this.defaultStatus(board);
			const parent = options.parentIssueId
				? await this.checkParent(undefined, options.parentIssueId)
				: undefined;
			const created = await createRecord(
				this.bs,
				{
					title: options.title,
					description: options.description,
					status,
					priority: options.priority ?? 0,
					labels: this.labelNames(board, options.labelIds ?? []),
					assignee: options.assigneeId,
					estimate: options.estimate,
					parentUid: parent?.uid,
					cycle: options.cycleId,
				},
				actor,
			);
			const issue = await this.bs.issue(created.uid, this.prefs());
			return {
				success: true,
				...(issue ? { issue: this.toSourceIssue(board, issue, true) } : {}),
			};
		} catch (error) {
			return errorResult(error);
		}
	}

	/**
	 * Content first, then the assignee, then the status: a move to a started
	 * status claims for the assignee just set.
	 */
	async updateIssue(
		sourceId: string,
		fields: UpdateIssueFields,
	): Promise<Result> {
		try {
			if (fields.assigneeId) this.checkUser(fields.assigneeId);
			const board = await this.bs.board();
			let record = await this.require(sourceId);
			const edit: IssueEdit = {};
			if (fields.title !== undefined) edit.title = fields.title;
			if (fields.description !== undefined) {
				edit.description = fields.description;
			}
			if (fields.priority !== undefined) edit.priority = fields.priority;
			if (fields.labelIds !== undefined) {
				edit.labels = this.labelNames(board, fields.labelIds);
			}
			if (fields.estimate !== undefined) edit.estimate = fields.estimate;
			if (fields.parentIssueId === null) {
				edit.parentUid = null;
			} else if (fields.parentIssueId !== undefined) {
				edit.parentUid = (
					await this.checkParent(record, fields.parentIssueId)
				).uid;
			}
			// Each part is its own write: one that fails after others leaves
			// them applied, and the error names them
			const applied: string[] = [];
			try {
				if (Object.keys(edit).length > 0) {
					record = await editIssue(this.bs, record, edit);
					applied.push(
						...Object.keys(edit).map((k) => (k === "parentUid" ? "parent" : k)),
					);
				}
				if (fields.assigneeId !== undefined) {
					record = await setAssignee(
						this.bs,
						record,
						fields.assigneeId || undefined,
					);
					applied.push("assignee");
				}
				if (fields.statusId !== undefined) {
					await moveTo(
						this.bs,
						record,
						this.statusById(board, fields.statusId),
						await this.getActor(),
					);
				}
			} catch (error) {
				if (applied.length === 0) throw error;
				const failed = errorResult(error);
				return {
					...failed,
					error: `${failed.error ?? String(error)} (already applied: ${applied.join(", ")})`,
				};
			}
			return { success: true };
		} catch (error) {
			return errorResult(error);
		}
	}

	async addRelation(
		sourceId: string,
		type: SourceRelationType,
		relatedSourceId: string,
	): Promise<Result> {
		try {
			const records = await this.bs.records();
			const issue = await this.require(sourceId, records);
			const other = await this.require(relatedSourceId, records);
			if (issue.uid === other.uid) {
				throw new Error(`${issue.alias} cannot relate to itself.`);
			}
			await relate(this.bs, issue, type, other);
			return { success: true };
		} catch (error) {
			return errorResult(error);
		}
	}

	async cancelIssue(sourceId: string): Promise<Result> {
		try {
			const board = await this.bs.board();
			const canceled = board.statuses.find(
				(s) => closedAs(s.type) === "dropped",
			);
			if (!canceled) {
				return {
					success: false,
					error: "The board has no status of type canceled.",
				};
			}
			return this.updateIssueStatus(sourceId, canceled.id);
		} catch (error) {
			return errorResult(error);
		}
	}

	async getInitData(_teamId?: string): Promise<InitData> {
		const board = await this.bs.board();
		return {
			teams: await this.getTeams(),
			users: await this.getUsers(board.team.key),
			statuses: await this.getStatuses(board.team.key),
			labels: await this.getLabels(board.team.key),
			currentCycle: (await this.getCurrentCycle(board.team.key)) ?? undefined,
		};
	}
}

/** A one-assignee source's assignee set. */
function emailsOf(email: string | undefined): string[] {
	return email ? [email] : [];
}
