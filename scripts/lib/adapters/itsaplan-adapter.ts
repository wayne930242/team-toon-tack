/**
 * It's a Plan adapter: one project's issues through its REST API. The
 * project stands in for ttt's team, its columns are the statuses, and a
 * ticket is `<KEY>-<number>` with the issue's numeric id as its source id.
 */
import { readFileSync } from "node:fs";
import { decode } from "@toon-format/toon";
import type { Config } from "../../utils.js";
import { failedWrite, TttError } from "../machine/index.js";
import { getPaths } from "../paths.js";
import { envValue, isTokenEnvName } from "./forge/auth.js";
import {
	DEFAULT_ITSAPLAN_KEY_ENV,
	ITSAPLAN_ISSUE_LIST_LIMIT,
	type ItsaplanAssignee,
	ItsaplanClient,
	type ItsaplanColumn,
	type ItsaplanFeedItem,
	type ItsaplanHit,
	type ItsaplanIssue,
	type ItsaplanLink,
	type ItsaplanScaffold,
	isItsaplanAbsent,
	itsaplanBaseUrl,
} from "./itsaplan-client.js";
import type {
	CreateIssueOptions,
	CreateIssueResult,
	GetIssuesOptions,
	InitData,
	SourceComment,
	SourceCycle,
	SourceIssue,
	SourceLabel,
	SourceRelation,
	SourceRelationType,
	SourceStatus,
	SourceTeam,
	SourceUser,
	SourceWrite,
	TaskSourceAdapter,
	UpdateIssueFields,
} from "./types.js";

/** Where a workspace's tickets live: `source.itsaplan` in config.toon. */
export interface ItsaplanTarget {
	/** The API root, e.g. https://plan.example.com/api */
	baseUrl: string;
	/** The project ref routes take, `<team>.<KEY>` */
	project: string;
	/** The project key: tickets are KEY-<number> */
	key: string;
	/** The web app's origin, for issue links */
	webUrl?: string;
}

/**
 * Whether issue `from` holds the link `kind` to `to`, read back after a 409:
 * the API answers one for this link and for its opposite alike.
 */
export async function itsaplanLinkHolds(
	client: ItsaplanClient,
	from: number,
	to: number,
	kind: "blocks" | "blocked_by" | "relates",
): Promise<boolean> {
	const issue = await client.issue(from);
	return (issue.links ?? []).some(
		(link) =>
			link.issue?.id === to &&
			(kind === "relates"
				? link.kind === "relates"
				: link.kind === "blocks" &&
					link.direction === (kind === "blocks" ? "outward" : "inward")),
	);
}

/** A project key and issue number in any case: MKT-42, mk2-7. */
export const ITSAPLAN_TICKET_ID = /^[A-Z][A-Z0-9]*-\d+$/i;

/** The project a workspace takes issues from; a missing field throws. */
export function itsaplanTargetOf(config: Config): ItsaplanTarget {
	const source = config.source?.itsaplan;
	if (!source?.base_url || !source.project) {
		throw new TttError(
			"usage",
			"source.itsaplan.base_url and source.itsaplan.project are not set in config.toon: run 'ttt init --source itsaplan --base-url <url> --project <team.KEY>'.",
		);
	}
	const key = (source.key || source.project.split(".").pop() || "")
		.trim()
		.toUpperCase();
	if (!/^[A-Z][A-Z0-9]*$/.test(key)) {
		throw new TttError(
			"usage",
			`source.itsaplan.key "${key}" is not a project key (letters and digits, starting with a letter).`,
		);
	}
	return {
		baseUrl: itsaplanBaseUrl(source.base_url),
		project: source.project,
		key,
		...(source.web_url ? { webUrl: itsaplanBaseUrl(source.web_url) } : {}),
	};
}

/**
 * The variable local.toon names for the API key
 * (`itsaplan_api_key_env`); default ITSAPLAN_API_KEY.
 */
export function readItsaplanKeyEnv(localPath: string): string {
	let local: Record<string, unknown>;
	try {
		local = decode(readFileSync(localPath, "utf8"), {
			strict: false,
		}) as Record<string, unknown>;
	} catch {
		return DEFAULT_ITSAPLAN_KEY_ENV;
	}
	const name = local.itsaplan_api_key_env;
	if (name === undefined) return DEFAULT_ITSAPLAN_KEY_ENV;
	if (typeof name !== "string" || !isTokenEnvName(name)) {
		// Never echoed: a hand edit may have put the key itself there
		throw new TttError(
			"usage",
			"local.toon itsaplan_api_key_env takes the UPPER_CASE name of the variable holding the API key, never the key.",
		);
	}
	return name;
}

/** A client for `baseUrl` reading the key from `keyEnv` (or `.ttt/.env`). */
export function itsaplanClient(
	baseUrl: string,
	keyEnv: string,
	envPath = getPaths().envPath,
): ItsaplanClient {
	return new ItsaplanClient({
		baseUrl,
		keyEnv,
		readKey: () => envValue(keyEnv, envPath),
	});
}

/** The adapter of the current workspace. */
export function workspaceItsaplanAdapter(config: Config): ItsaplanAdapter {
	const target = itsaplanTargetOf(config);
	const keyEnv = readItsaplanKeyEnv(getPaths().localPath);
	return new ItsaplanAdapter(itsaplanClient(target.baseUrl, keyEnv), target);
}

/** It's a Plan's priority names, by ttt's number (1 urgent .. 4 low). */
const PRIORITY_NAMES: Record<number, string> = {
	1: "urgent",
	2: "high",
	3: "medium",
	4: "low",
};
const PRIORITY_VALUES: Record<string, number> = {
	urgent: 1,
	high: 2,
	medium: 3,
	low: 4,
};

/** ttt's priority as the API spells it; 0 (none) is null. */
export function itsaplanPriority(priority: number | undefined) {
	if (priority === undefined) return undefined;
	return PRIORITY_NAMES[priority] ?? null;
}

/** The column a new issue goes to without a status: the first Todo one. */
export function defaultColumn(
	columns: ItsaplanColumn[],
): ItsaplanColumn | undefined {
	const ordered = [...columns].sort((a, b) => a.position - b.position);
	return ordered.find((c) => c.stateType === "unstarted") ?? ordered[0];
}

/** A relation as the issue that holds it reads it. */
function relationOf(link: ItsaplanLink): SourceRelation | undefined {
	if (link.kind === "relates") {
		return { type: "related", issueId: link.issue.identifier };
	}
	if (link.kind === "blocks") {
		return {
			type: link.direction === "outward" ? "blocks" : "blocked_by",
			issueId: link.issue.identifier,
		};
	}
	return undefined;
}

const LINK_KINDS: Record<
	SourceRelationType,
	"blocks" | "blocked_by" | "relates"
> = {
	blocks: "blocks",
	blocked_by: "blocked_by",
	related: "relates",
};

/** A source id: the issue's numeric id. */
function issueNumber(sourceId: string): number {
	const id = Number(sourceId);
	if (!Number.isInteger(id) || id <= 0) {
		throw new TttError(
			"not_found",
			`"${sourceId}" is not an It's a Plan issue id.`,
		);
	}
	return id;
}

export class ItsaplanAdapter implements TaskSourceAdapter {
	readonly type = "itsaplan" as const;
	readonly supportsEstimate = true;
	private scaffoldRead?: Promise<ItsaplanScaffold>;

	constructor(
		readonly client: ItsaplanClient,
		readonly target: ItsaplanTarget,
	) {}

	/** The project's columns, labels and members, read once per command. */
	scaffold(): Promise<ItsaplanScaffold> {
		this.scaffoldRead ??= this.client.scaffold(this.target.project);
		this.scaffoldRead.catch(() => {
			this.scaffoldRead = undefined;
		});
		return this.scaffoldRead;
	}

	async validateConnection(): Promise<void> {
		await this.client.me();
		await this.scaffold();
	}

	async getTeams(): Promise<SourceTeam[]> {
		const { project } = await this.scaffold();
		return [{ id: this.target.project, name: project.name }];
	}

	async getUsers(_teamId: string): Promise<SourceUser[]> {
		const { assignees } = await this.scaffold();
		return assignees
			.filter((a) => a.kind === "member")
			.map((a) => ({
				id: a.userId,
				email: a.email || undefined,
				...(a.username ? { login: a.username } : {}),
				displayName: a.name,
			}));
	}

	async getStatuses(_teamId: string): Promise<SourceStatus[]> {
		const { columns } = await this.scaffold();
		return [...columns]
			.sort((a, b) => a.position - b.position)
			.map((c, index) => ({
				id: String(c.id),
				name: c.name,
				type: c.stateType,
				position: index,
			}));
	}

	async getLabels(_teamId: string): Promise<SourceLabel[]> {
		const { labels } = await this.scaffold();
		return labels.map((l) => ({
			id: String(l.id),
			name: l.name,
			...(l.color ? { color: l.color } : {}),
		}));
	}

	async getCurrentCycle(_teamId: string): Promise<SourceCycle | null> {
		// ttt keeps It's a Plan tickets by project, not by cycle
		return null;
	}

	async getIssues(options: GetIssuesOptions): Promise<SourceIssue[]> {
		if (options.creator) {
			throw new TttError(
				"refused",
				"It's a Plan issue lists do not carry a creator, so a creator filter is not supported.",
			);
		}
		const scaffold = await this.scaffold();
		const columns = options.statusNames?.length
			? scaffold.columns.filter((c) => options.statusNames?.includes(c.name))
			: undefined;
		if (columns?.length === 0) return [];
		const emails = options.assigneeEmails?.map((e) => e.toLowerCase());
		const assignees = emails
			? scaffold.assignees.filter((a) => emails.includes(a.email.toLowerCase()))
			: undefined;
		if (assignees?.length === 0) return [];

		const limit = Math.min(
			options.limit ?? ITSAPLAN_ISSUE_LIST_LIMIT,
			ITSAPLAN_ISSUE_LIST_LIMIT,
		);
		const hits = new Map<number, ItsaplanHit>();
		for (const column of columns ?? [undefined]) {
			for (const assignee of assignees ?? [undefined]) {
				const page = await this.client.listIssues(this.target.project, {
					columnId: column?.id,
					assigneeUserId: assignee?.userId,
					sort: "position",
					limit,
				});
				for (const hit of page) hits.set(hit.id, hit);
				// The list route has no offset or cursor: a full page may hide more
				if (
					(options.limit ?? Infinity) > ITSAPLAN_ISSUE_LIST_LIMIT &&
					page.length >= ITSAPLAN_ISSUE_LIST_LIMIT
				) {
					console.warn(
						`It's a Plan returned its ${ITSAPLAN_ISSUE_LIST_LIMIT}-issue maximum for ${column ? `column ${column.name}` : "the project"}${assignee ? ` and ${assignee.email}` : ""}; issues past it are missing, as the API pages no further.`,
					);
				}
			}
		}

		const wanted = options.labelNames?.length
			? new Set(options.labelNames)
			: undefined;
		const excluded = new Set(options.excludeLabels ?? []);
		const issues = [...hits.values()]
			.map((hit) => this.toSourceIssue(hit, scaffold))
			.filter(
				(issue) =>
					(!wanted || issue.labels.some((l) => wanted.has(l))) &&
					!issue.labels.some((l) => excluded.has(l)),
			);
		return options.limit !== undefined
			? issues.slice(0, options.limit)
			: issues;
	}

	async getIssue(issueId: string): Promise<SourceIssue | null> {
		if (ITSAPLAN_TICKET_ID.test(issueId)) return this.searchIssue(issueId);
		try {
			const issue = await this.client.issue(issueNumber(issueId));
			return await this.withComments(issue);
		} catch (error) {
			// Absent is null; a lookup that failed (auth, 429, 5xx) throws
			if (isItsaplanAbsent(error)) return null;
			throw error;
		}
	}

	async searchIssue(identifier: string): Promise<SourceIssue | null> {
		const match = /^(?:([A-Z][A-Z0-9]*)-|#)?(\d+)$/i.exec(identifier.trim());
		// Another project's key never names an issue of this one
		if (!match || (match[1] && match[1].toUpperCase() !== this.target.key)) {
			return null;
		}
		try {
			const issue = await this.client.issueByNumber(
				this.target.project,
				Number(match[2]),
			);
			// An old number of an issue moved to another project resolves to
			// it there: that issue is no longer this project's KEY-n
			if (!issue.identifier.toUpperCase().startsWith(`${this.target.key}-`)) {
				return null;
			}
			return await this.withComments(issue);
		} catch (error) {
			if (isItsaplanAbsent(error)) return null;
			throw error;
		}
	}

	async updateIssueStatus(
		sourceId: string,
		statusId: string,
	): Promise<SourceWrite> {
		try {
			await this.client.updateIssue(issueNumber(sourceId), {
				columnId: Number(statusId),
			});
			return { success: true };
		} catch (error) {
			return failedWrite(error);
		}
	}

	async addComment(sourceId: string, body: string): Promise<SourceWrite> {
		try {
			await this.client.addComment(issueNumber(sourceId), body);
			return { success: true };
		} catch (error) {
			return failedWrite(error);
		}
	}

	async createIssue(options: CreateIssueOptions): Promise<CreateIssueResult> {
		let created: ItsaplanIssue;
		let scaffold: ItsaplanScaffold;
		try {
			scaffold = await this.scaffold();
			const column = options.statusId
				? scaffold.columns.find((c) => String(c.id) === options.statusId)
				: defaultColumn(scaffold.columns);
			if (!column) {
				return {
					success: false,
					error: options.statusId
						? `column ${options.statusId} is not in It's a Plan project ${this.target.project}`
						: `It's a Plan project ${this.target.project} has no columns`,
				};
			}
			created = await this.client.createIssue(this.target.project, {
				title: options.title,
				columnId: column.id,
				...(options.description !== undefined
					? { description: options.description }
					: {}),
				...(options.assigneeId ? { assigneeUserId: options.assigneeId } : {}),
				...(options.priority !== undefined
					? { priority: itsaplanPriority(options.priority) }
					: {}),
				...(options.labelIds?.length
					? { labelIds: options.labelIds.map(Number) }
					: {}),
				...(options.parentIssueId
					? { parentId: issueNumber(options.parentIssueId) }
					: {}),
				...(options.estimate !== undefined
					? { estimatePoints: options.estimate }
					: {}),
			});
		} catch (error) {
			return failedWrite(error);
		}
		if (!created?.id || !created.identifier) {
			return {
				success: false,
				created: true,
				error:
					"It's a Plan created an issue but returned an incomplete response",
			};
		}
		return { success: true, issue: this.toSourceIssue(created, scaffold) };
	}

	async updateIssue(
		sourceId: string,
		fields: UpdateIssueFields,
	): Promise<SourceWrite> {
		const patch: Record<string, unknown> = {};
		if (fields.title !== undefined) patch.title = fields.title;
		if (fields.description !== undefined)
			patch.description = fields.description;
		if (fields.assigneeId !== undefined)
			patch.assigneeUserId = fields.assigneeId || null;
		if (fields.priority !== undefined)
			patch.priority = itsaplanPriority(fields.priority);
		if (fields.labelIds !== undefined)
			patch.labelIds = fields.labelIds.map(Number);
		if (fields.statusId !== undefined) patch.columnId = Number(fields.statusId);
		if (fields.estimate !== undefined) patch.estimatePoints = fields.estimate;
		try {
			if (fields.parentIssueId !== undefined) {
				patch.parentId =
					fields.parentIssueId === null
						? null
						: issueNumber(fields.parentIssueId);
			}
			await this.client.updateIssue(issueNumber(sourceId), patch);
			return { success: true };
		} catch (error) {
			return failedWrite(error);
		}
	}

	async cancelIssue(sourceId: string): Promise<SourceWrite> {
		try {
			const { columns } = await this.scaffold();
			const canceled = [...columns]
				.sort((a, b) => a.position - b.position)
				.find((c) => c.stateType === "canceled");
			if (!canceled) {
				return {
					success: false,
					error: `It's a Plan project ${this.target.project} has no canceled column; add one there to cancel tickets`,
				};
			}
			await this.client.updateIssue(issueNumber(sourceId), {
				columnId: canceled.id,
			});
			return { success: true };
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
			const from = issueNumber(sourceId);
			const to = issueNumber(relatedSourceId);
			try {
				await this.client.addLink(from, to, LINK_KINDS[type]);
			} catch (error) {
				// A 409 is this link, or its opposite: only the first holds
				if ((error as { status?: number }).status !== 409) throw error;
				if (
					!(await itsaplanLinkHolds(this.client, from, to, LINK_KINDS[type]))
				) {
					throw new TttError(
						"refused",
						"It's a Plan already links these issues the other way round; remove that link there first.",
					);
				}
			}
			return { success: true };
		} catch (error) {
			return failedWrite(error);
		}
	}

	async getInitData(teamId?: string): Promise<InitData> {
		const team = teamId ?? this.target.project;
		const [teams, users, statuses, labels] = await Promise.all([
			this.getTeams(),
			this.getUsers(team),
			this.getStatuses(team),
			this.getLabels(team),
		]);
		return { teams, users, statuses, labels };
	}

	private async withComments(issue: ItsaplanIssue): Promise<SourceIssue> {
		const [scaffold, comments] = await Promise.all([
			this.scaffold(),
			this.client.comments(issue.id),
		]);
		const read = this.toSourceIssue(issue, scaffold);
		const mapped = comments.map(toComment);
		return mapped.length > 0 ? { ...read, comments: mapped } : read;
	}

	/** An issue or a list row as ttt keeps it. */
	toSourceIssue(
		raw: ItsaplanHit | ItsaplanIssue,
		scaffold: ItsaplanScaffold,
	): SourceIssue {
		const column = scaffold.columns.find((c) => c.id === raw.columnId);
		const labelNames = new Map(scaffold.labels.map((l) => [l.id, l.name]));
		const assignee: ItsaplanAssignee | undefined = raw.assigneeUserId
			? scaffold.assignees.find((a) => a.userId === raw.assigneeUserId)
			: undefined;
		const description = "description" in raw ? raw.description : undefined;
		const relations =
			"links" in raw && raw.links
				? raw.links.flatMap((link) => relationOf(link) ?? [])
				: [];
		return {
			id: raw.identifier,
			sourceId: String(raw.id),
			title: raw.title,
			...(description ? { description } : {}),
			status: column?.name ?? "Unknown",
			statusId: String(raw.columnId),
			...(raw.assigneeUserId ? { assigneeId: raw.assigneeUserId } : {}),
			...(assignee?.email ? { assigneeEmail: assignee.email } : {}),
			assignees: assignee?.email ? [assignee.email] : [],
			priority: PRIORITY_VALUES[raw.priority ?? ""] ?? 0,
			labels: raw.labelIds.flatMap((id) => labelNames.get(id) ?? []),
			...(this.target.webUrl
				? { url: `${this.target.webUrl}/issue/${raw.id}` }
				: {}),
			...(raw.parent?.identifier
				? { parentIssueId: raw.parent.identifier }
				: {}),
			...(raw.estimatePoints != null ? { estimate: raw.estimatePoints } : {}),
			...(relations.length > 0 ? { relations } : {}),
		};
	}
}

function toComment(item: ItsaplanFeedItem): SourceComment {
	return {
		id: String(item.id),
		body: item.body ?? "",
		createdAt: item.createdAt,
		...(item.actorName ? { user: item.actorName } : {}),
		...(item.actorUserId ? { authorId: item.actorUserId } : {}),
	};
}
