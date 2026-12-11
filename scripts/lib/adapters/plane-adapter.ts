import type { Config } from "../../utils.js";
import { classify, failedWrite, TttError } from "../machine/index.js";
import { canonical, textToHtml } from "./plane/html.js";
import {
	decodeWireId,
	planeTicketInput,
	UUID,
	WORKSPACE_SLUG,
	wireId,
} from "./plane/ids.js";
import {
	activeCycle,
	mapIssue,
	mapMember,
	mapState,
	type PlaneSourceUser,
	priorities,
	statusType,
	workItemId,
} from "./plane/map.js";
import {
	childrenComplete,
	type PermissionCache,
	resolveParent,
} from "./plane/parent.js";
import { PlaneTransport, type Query } from "./plane/transport.js";
import type {
	PlaneComment,
	PlaneCycle,
	PlaneLabel,
	PlaneMember,
	PlaneProject,
	PlaneRelationDefinition,
	PlaneState,
	PlaneUser,
	PlaneWorkItem,
} from "./plane/types.js";
import {
	EMPTY_URL_POLICY,
	evidenceAdmissible,
	strict,
	type UrlPolicy,
	unusableName,
} from "./plane/urls.js";
import type {
	CreateIssueOptions,
	CreateIssueResult,
	CreatorFilter,
	GetIssuesOptions,
	InitData,
	SourceIssue,
	SourceRelationType,
	SourceWrite,
	TaskSourceAdapter,
	UpdateIssueFields,
} from "./types.js";

const PERSON = "/api/v2/users/me/";
export const EXPAND_ITEM = "state,assignees,labels,parent,estimate_point";
const defaultTransport = new PlaneTransport();
const lower = (text: string) => text.toLowerCase();
const same = (a: string, b: string) => lower(a) === lower(b);

interface ProjectLists {
	states: PlaneState;
	labels: PlaneLabel;
}
interface Lists extends ProjectLists {
	projects: PlaneProject;
}
interface Raw<T> {
	usable: T[];
	omitted: string[];
}
interface Session {
	principal?: Promise<PlaneUser>;
	projects?: Promise<PlaneProject[]>;
	members?: Promise<PlaneMember[]>;
	states: Map<string, Promise<PlaneState[]>>;
	labels: Map<string, Promise<PlaneLabel[]>>;
	parentIds: Map<string, string | null>;
	permissions: PermissionCache;
}
const sessions = new WeakMap<PlaneTransport, Map<string, Session>>();
function sessionOf(transport: PlaneTransport, workspace: string): Session {
	let scopes = sessions.get(transport);
	if (!scopes) {
		scopes = new Map();
		sessions.set(transport, scopes);
	}
	let scope = scopes.get(workspace);
	if (!scope) {
		scope = {
			states: new Map(),
			labels: new Map(),
			parentIds: new Map(),
			permissions: { projectGrants: new Map() },
		};
		scopes.set(workspace, scope);
	}
	return scope;
}

export function matchesCreator(
	row: PlaneWorkItem,
	users: ReadonlyMap<string, PlaneSourceUser>,
	creator?: CreatorFilter,
): boolean {
	if (!creator) return true;
	const user = row.created_by_id ? users.get(row.created_by_id) : undefined;
	if (
		creator.emails?.length &&
		!creator.emails.some((email) => user?.email && same(user.email, email))
	)
		return false;
	return (
		!creator.match ||
		[user?.email, user?.displayName, user?.fullName].some((name) =>
			name?.toLowerCase().includes(creator.match?.toLowerCase() ?? ""),
		)
	);
}

function assertObservedState(row: PlaneWorkItem): void {
	if (
		!row.state ||
		![
			"backlog",
			"unstarted",
			"started",
			"completed",
			"cancelled",
			"triage",
		].includes(row.state.group)
	) {
		throw new TttError(
			"network",
			"Plane did not return the work item's state group",
		);
	}
}

function assertProject(project: string): void {
	if (!UUID.test(project))
		throw new TttError(
			"not_found",
			"Invalid Plane project id; run 'ttt init --source plane'.",
		);
}

export class PlaneAdapter implements TaskSourceAdapter {
	readonly type = "plane";
	readonly supportsEstimate = true;
	readonly root: string;
	private readonly session: Session;
	// Only a batch-list row, consumed by the one detail read in that batch.
	// Identifier lookups and post-write reads are never stored here.
	private readonly listed = new Map<string, PlaneWorkItem>();
	private roster?: Map<string, PlaneSourceUser>;

	constructor(
		readonly workspace: string,
		private readonly config: Pick<Config, "teams" | "users">,
		readonly transport = defaultTransport,
		readonly policy: UrlPolicy = EMPTY_URL_POLICY,
	) {
		if (!WORKSPACE_SLUG.test(workspace))
			throw new TttError("usage", "invalid config: source.plane.workspace");
		this.root = `/api/v2/workspaces/${workspace}/`;
		this.session = sessionOf(transport, workspace);
	}

	projectPath(project: string): string {
		assertProject(project);
		return `${this.root}projects/${project}/`;
	}
	itemPath(project: string, item: string): string {
		decodeWireId(wireId(project, item));
		return `${this.projectPath(project)}work-items/${item}/`;
	}

	principal(): Promise<PlaneUser> {
		this.session.principal ??= this.transport
			.get<PlaneUser>(PERSON)
			.catch((error) => {
				this.session.principal = undefined;
				throw error;
			});
		return this.session.principal;
	}
	async validateConnection(): Promise<void> {
		await this.principal();
	}
	async principalIdentity(): Promise<string> {
		return strict((await this.principal()).email ?? "");
	}
	canonicalBody(body: string): string {
		return canonical(body, this.policy);
	}
	evidenceAdmissible(body: string): boolean {
		return evidenceAdmissible(body);
	}

	private async projectRows<K extends keyof ProjectLists>(
		kind: K,
		project: string,
	): Promise<ProjectLists[K][]> {
		const cache = this.session[kind] as Map<string, Promise<ProjectLists[K][]>>;
		let rows = cache.get(project);
		if (!rows) {
			rows = this.transport
				.listAll<ProjectLists[K]>(`${this.projectPath(project)}${kind}/`)
				.catch((error) => {
					cache.delete(project);
					throw error;
				});
			cache.set(project, rows);
		}
		return rows;
	}

	private async activeProjects(): Promise<PlaneProject[]> {
		this.session.projects ??= this.transport
			.listAll<PlaneProject>(`${this.root}projects/`)
			.catch((error) => {
				this.session.projects = undefined;
				throw error;
			});
		return (await this.session.projects).filter((row) => !row.archived_at);
	}

	async listRaw(kind: "projects"): Promise<Raw<PlaneProject>>;
	async listRaw<K extends keyof ProjectLists>(
		kind: K,
		project: string,
	): Promise<Raw<ProjectLists[K]>>;
	async listRaw(
		kind: keyof Lists,
		project?: string,
	): Promise<Raw<Lists[keyof Lists]>> {
		const rows =
			kind === "projects"
				? await this.activeProjects()
				: await this.projectRows(kind, project ?? "");
		return {
			usable: rows.filter((row) => !unusableName(row.name)),
			omitted: rows
				.filter((row) => unusableName(row.name))
				.map((row) => strict(row.id)),
		};
	}

	async getTeams() {
		return (await this.listRaw("projects")).usable.map(({ id, name }) => ({
			id,
			name,
		}));
	}
	async getUsers(_teamId: string): Promise<PlaneSourceUser[]> {
		this.session.members ??= this.transport
			.listAll<PlaneMember>(`${this.root}members/`, { expand: "member" })
			.catch((error) => {
				this.session.members = undefined;
				throw error;
			});
		const users = (await this.session.members).map(mapMember);
		this.roster = new Map(users.map((user) => [user.id, user]));
		return users;
	}
	async getStatuses(teamId: string) {
		return (await this.listRaw("states", teamId)).usable
			.map(mapState)
			.sort((a, b) => a.position - b.position);
	}
	async getLabels(teamId: string) {
		return (await this.listRaw("labels", teamId)).usable.map(
			({ id, name, color }) => ({ id, name, color: color && strict(color) }),
		);
	}
	async getCurrentCycle(teamId: string) {
		return activeCycle(
			await this.transport.listAll<PlaneCycle>(
				`${this.projectPath(teamId)}cycles/`,
			),
			Date.now(),
		);
	}
	async getInitData(teamId?: string): Promise<InitData> {
		const teams = await this.getTeams();
		const project = teamId ?? teams[0]?.id;
		if (!project)
			return {
				teams,
				users: await this.getUsers(""),
				statuses: [],
				labels: [],
			};
		const users = await this.getUsers(project);
		return {
			teams,
			users,
			statuses: await this.getStatuses(project),
			labels: await this.getLabels(project),
			currentCycle: (await this.getCurrentCycle(project)) ?? undefined,
		};
	}

	private identifier(project: string): string | undefined {
		return Object.keys(this.config.teams)
			.find((key) => this.config.teams[key].id === project)
			?.toUpperCase();
	}

	private async rowByIdentifier(input: string): Promise<PlaneWorkItem | null> {
		const parsed = planeTicketInput(input);
		if (!parsed.ok) return null;
		return this.readRow(`${this.root}work-items/${parsed.id}/`, parsed.id);
	}
	private async readRow(
		path: string,
		id?: string,
	): Promise<PlaneWorkItem | null> {
		try {
			const row = await this.transport.get<PlaneWorkItem>(path, {
				fields: "all",
				expand: EXPAND_ITEM,
			});
			if (row.archived_at) return null;
			assertObservedState(row);
			return { ...row, identifier: row.identifier ?? id };
		} catch (error) {
			if (classify(error).code === "not_found") return null;
			throw error;
		}
	}

	private usersForMap(): ReadonlyMap<string, PlaneSourceUser> {
		return (
			this.roster ??
			new Map(Object.values(this.config.users).map((user) => [user.id, user]))
		);
	}

	mapRow(
		row: PlaneWorkItem,
		options: { parentIssueId?: string; comments?: PlaneComment[] } = {},
	): SourceIssue {
		const project = this.identifier(row.project_id);
		const id = workItemId(row, project);
		if (id !== row.id) this.session.parentIds.set(row.id, id);
		return mapIssue(row, {
			slug: this.workspace,
			policy: this.policy,
			users: this.usersForMap(),
			project,
			...options,
		});
	}

	private resolveParent(row: PlaneWorkItem) {
		return resolveParent(
			row,
			workItemId(row, this.identifier(row.project_id)),
			{
				identity: this.session.parentIds,
				lookup: (id) => this.rowByIdentifier(id),
				projects: this.config.teams,
			},
		);
	}

	async getIssues(options: GetIssuesOptions): Promise<SourceIssue[]> {
		const {
			teamId,
			limit = 500,
			statusNames,
			labelNames,
			assigneeEmails,
			creator,
			excludeLabels,
		} = options;
		const query: Query = {
			fields: "all",
			expand: EXPAND_ITEM,
			cycle_id: options.cycleId,
			order_by: "-created_at",
		};
		const statuses = statusNames ? await this.getStatuses(teamId) : [];
		if (statusNames) {
			const ids = statuses
				.filter(({ name }) => statusNames.includes(name))
				.map(({ id }) => id);
			if (!ids.length) return [];
			query.state_id__in = ids.join(",");
		}
		const users = await this.getUsers(teamId);
		if (assigneeEmails?.length) {
			const ids = users
				.filter(
					({ email }) =>
						email && assigneeEmails.some((value) => same(value, email)),
				)
				.map(({ id }) => id);
			if (!ids.length) return [];
			query.assignee_id__in = ids.join(",");
		}
		if (labelNames?.length) {
			const ids = (await this.getLabels(teamId))
				.filter(({ name }) => labelNames.some((wanted) => same(wanted, name)))
				.map(({ id }) => id);
			if (!ids.length) return [];
			query.label_id__in = ids.join(",");
		}
		const issues: SourceIssue[] = [];
		this.listed.clear();
		for await (const rows of this.transport.pages<PlaneWorkItem>(
			`${this.projectPath(teamId)}work-items/`,
			query,
		)) {
			for (const row of rows) {
				const id = workItemId(row, this.identifier(row.project_id));
				if (!row.archived_at && id !== row.id)
					this.session.parentIds.set(row.id, id);
			}
			for (const row of rows) {
				if (
					row.archived_at ||
					row.is_draft ||
					!matchesCreator(row, this.usersForMap(), creator)
				)
					continue;
				if (
					row.labels?.some(({ name }) =>
						excludeLabels?.some((excluded) => same(excluded, name)),
					)
				)
					continue;
				assertObservedState(row);
				const issue = this.mapRow(row, {
					parentIssueId: await this.resolveParent(row),
				});
				this.listed.set(issue.sourceId, row);
				issues.push(issue);
				if (issues.length >= limit) return issues;
			}
		}
		return issues;
	}

	private async detail(row: PlaneWorkItem): Promise<SourceIssue> {
		const id = workItemId(row, this.identifier(row.project_id));
		if (id !== row.id) this.session.parentIds.set(row.id, id);
		const comments = await this.transport.listAll<PlaneComment>(
			`${this.itemPath(row.project_id, row.id)}comments/`,
			{ expand: "actor" },
		);
		const parentIssueId = await this.resolveParent(row);
		return this.mapRow(row, {
			comments: comments.filter((comment) => !comment.hidden_at),
			parentIssueId,
		});
	}

	async getIssue(sourceId: string): Promise<SourceIssue | null> {
		const { project, item } = decodeWireId(sourceId);
		const row =
			this.listed.get(sourceId) ??
			(await this.readRow(this.itemPath(project, item)));
		this.listed.delete(sourceId);
		return row && this.detail(row);
	}
	async searchIssue(id: string): Promise<SourceIssue | null> {
		const row = await this.rowByIdentifier(id);
		return row && this.detail(row);
	}

	private async translate<K extends keyof ProjectLists>(
		kind: K,
		project: string,
		id: string,
	): Promise<string> {
		const rows = (await this.listRaw(kind, project)).usable;
		if (rows.some((row) => row.id === id)) return id;
		const label = kind === "states" ? "state" : "label";
		const ident = this.identifier(project) ?? project;
		for (const other of new Set([
			...this.session[kind].keys(),
			...Object.values(this.config.teams).map((team) => team.id),
		])) {
			if (other === project) continue;
			const existing = (await this.listRaw(kind, other)).usable.find(
				(row) => row.id === id,
			);
			if (!existing) continue;
			const match = rows.find((row) => row.name === existing.name);
			if (!match)
				throw new TttError(
					"not_found",
					`project ${ident} has no ${label} "${strict(existing.name)}"`,
				);
			if (
				"group" in match &&
				"group" in existing &&
				match.group !== existing.group
			) {
				throw new TttError(
					"refused",
					`project ${ident} has "${strict(match.name)}" in group ${statusType(match.group)}, but the target is ${statusType(existing.group)}; not moved.`,
				);
			}
			return match.id;
		}
		throw new TttError(
			"not_found",
			`project ${ident} has no matching ${label}`,
		);
	}

	private async estimatePointId(
		project: string,
		value: number,
	): Promise<string> {
		const path = this.projectPath(project);
		const ident = this.identifier(project) ?? project;
		const { estimate_id: scale } = await this.transport.get<{
			estimate_id?: string | null;
		}>(path, { fields: "estimate_id" });
		if (!scale)
			throw new TttError(
				"refused",
				`Plane project ${ident} has no active estimate scale.`,
			);
		if (!UUID.test(scale))
			throw new TttError(
				"network",
				"Plane returned an invalid estimate scale id.",
			);
		const points = await this.transport.listAll<{ id: string; value: string }>(
			`${path}estimates/${scale}/points/`,
			{ fields: "id,value" },
		);
		const matches = points.filter((point) => point.value === String(value));
		if (matches.length !== 1)
			throw new TttError(
				"refused",
				`Plane project ${ident} has ${matches.length ? "more than one" : "no"} point with estimate value ${value}.`,
			);
		if (!UUID.test(matches[0].id))
			throw new TttError(
				"network",
				"Plane returned an invalid estimate point id.",
			);
		return matches[0].id;
	}

	private async fields(project: string, value: UpdateIssueFields) {
		const parent =
			typeof value.parentIssueId === "string"
				? decodeWireId(value.parentIssueId)
				: value.parentIssueId;
		return {
			name: value.title,
			description_html:
				value.description === undefined
					? undefined
					: textToHtml(value.description),
			assignee_ids:
				value.assigneeId === undefined ? undefined : [value.assigneeId],
			priority:
				value.priority === undefined ? undefined : priorities[value.priority],
			state_id:
				value.statusId === undefined
					? undefined
					: await this.translate("states", project, value.statusId),
			label_ids:
				value.labelIds === undefined
					? undefined
					: await Promise.all(
							value.labelIds.map((id) => this.translate("labels", project, id)),
						),
			parent_id: parent ? parent.item : parent,
			estimate_point_id:
				value.estimate === undefined
					? undefined
					: await this.estimatePointId(project, value.estimate),
		};
	}

	async updateIssue(
		sourceId: string,
		fields: UpdateIssueFields,
	): Promise<SourceWrite> {
		try {
			const { project, item } = decodeWireId(sourceId);
			await this.transport.patch(
				this.itemPath(project, item),
				await this.fields(project, fields),
			);
			this.listed.delete(sourceId);
			return { success: true };
		} catch (error) {
			return failedWrite(error);
		}
	}
	updateIssueStatus(sourceId: string, statusId: string): Promise<SourceWrite> {
		return this.updateIssue(sourceId, { statusId });
	}

	async addComment(sourceId: string, body: string): Promise<SourceWrite> {
		try {
			const { project, item } = decodeWireId(sourceId);
			await this.transport.post(`${this.itemPath(project, item)}comments/`, {
				comment_html: textToHtml(body),
			});
			return { success: true };
		} catch (error) {
			return failedWrite(error);
		}
	}

	async createIssue(options: CreateIssueOptions): Promise<CreateIssueResult> {
		try {
			const project = this.projectPath(options.teamId);
			if (options.cycleId && !UUID.test(options.cycleId))
				throw new TttError("not_found", "Invalid Plane cycle id");
			const row = await this.transport.post<PlaneWorkItem>(
				`${project}work-items/`,
				await this.fields(options.teamId, options),
				{ fields: "all", expand: EXPAND_ITEM },
			);
			const issue = this.mapRow({
				...row,
				project_id: row.project_id ?? options.teamId,
				name: row.name ?? options.title,
			});
			if (options.cycleId) {
				try {
					await this.transport.post(
						`${project}cycles/${options.cycleId}/work-items/`,
						{ add: [row.id] },
					);
				} catch (error) {
					const failure = failedWrite(error);
					return {
						...failure,
						error: `adding it to the cycle failed: ${failure.error}`,
						created: true,
						issue,
						recover: "add it to the cycle in Plane",
					};
				}
			}
			return { success: true, issue };
		} catch (error) {
			return failedWrite(error);
		}
	}

	async cancelIssue(sourceId: string): Promise<SourceWrite> {
		try {
			const { project } = decodeWireId(sourceId);
			const state = (await this.getStatuses(project)).find(
				({ type }) => type === "canceled",
			);
			if (!state)
				throw new TttError(
					"refused",
					`no canceled-type state in project ${this.identifier(project) ?? project}`,
				);
			return await this.updateIssueStatus(sourceId, state.id);
		} catch (error) {
			return failedWrite(error);
		}
	}

	async addRelation(
		sourceId: string,
		type: SourceRelationType,
		relatedSourceId: string,
	): Promise<SourceWrite> {
		try {
			const { project, item } = decodeWireId(sourceId);
			const { item: related } = decodeWireId(relatedSourceId);
			const path = this.itemPath(project, item);
			if (type === "related") {
				const definitions =
					await this.transport.listAll<PlaneRelationDefinition>(
						`${this.root}work-item-relation-definitions/`,
					);
				const def = definitions.find(
					({ is_active, outward }) =>
						is_active === true && same(outward, "relates to"),
				);
				if (!def)
					throw new TttError(
						"refused",
						"Plane has no active 'relates to' definition",
					);
				await this.transport.post(`${path}relations/`, {
					relation_definition_id: def.id,
					direction: def.outward,
					work_item_ids: [related],
				});
			} else
				await this.transport.post(`${path}dependencies/`, {
					relation_type: type === "blocks" ? "blocking" : "blocked_by",
					work_item_ids: [related],
				});
			return { success: true };
		} catch (error) {
			return failedWrite(error);
		}
	}

	childrenComplete(parentSourceId: string) {
		const { item } = decodeWireId(parentSourceId);
		return childrenComplete(
			this.transport,
			this.root,
			item,
			this.session.permissions,
			(row) => this.mapRow(row),
		);
	}
}
