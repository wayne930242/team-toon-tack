import {
	type ClaimOutcome,
	type GetIssuesOptions,
	type InitData,
	type SourceComment,
	type SourceIssue,
	type SourceLabel,
	type SourceStatus,
	type SourceTeam,
	type SourceUser,
	type SourceWrite,
	STANDARD_PRIORITIES,
	type TaskSourceAdapter,
} from "../adapters/types.js";
import { classify, TttError } from "../machine/index.js";
import {
	assertNoPlaneCredential,
	assigneeId,
	ISSUE_KEY,
	optional,
	type PlaneConfig,
	type PlaneHttp,
	PlaneHttpError,
	type Row,
	row,
	str,
	uuid,
} from "./http.js";
import { planeHtml, planeMarkdown } from "./markup.js";
import { planeBinding } from "./scope.js";

interface PlaneProject extends SourceTeam {
	key: string;
}
interface PlaneMember extends SourceUser {
	isBot: boolean;
}
interface IssueIdentity {
	id: string;
	sourceId: string;
}

function member(data: Row): PlaneMember {
	const id = uuid(data.id);
	const email = optional(data.email);
	return {
		id,
		email,
		displayName:
			optional(data.display_name) ?? optional(data.first_name) ?? email ?? id,
		isBot: data.is_bot === true || /@plane\.so$/i.test(email ?? ""),
	};
}

async function notFound<T>(call: Promise<T>): Promise<T | null> {
	try {
		return await call;
	} catch (error) {
		if (error instanceof PlaneHttpError && error.status === 404) return null;
		throw error;
	}
}

export function selectPlaneProject(
	projects: PlaneProject[],
	selector: string,
): PlaneProject {
	const needle = selector.toLowerCase();
	const direct = projects.filter(
		(p) => p.id === needle || p.key.toLowerCase() === needle,
	);
	const matches = direct.length
		? direct
		: projects.filter((p) => p.name.toLowerCase() === needle);
	if (matches.length !== 1)
		throw new TttError(
			matches.length ? "usage" : "not_found",
			matches.length
				? "Ambiguous Plane project; use its UUID."
				: "Plane project not found or not accessible.",
		);
	return matches[0];
}

/** The donor's REST v1 lookups; init discovers projects before pinning one. */
export class PlaneReader {
	private readonly cached = new Map<string, Promise<unknown>>();

	constructor(protected readonly http: PlaneHttp) {}

	protected workspace(...segments: string[]): string[] {
		return ["workspaces", this.http.scope.workspace, ...segments];
	}

	protected project(id: string, ...segments: string[]): string[] {
		return this.workspace("projects", uuid(id), ...segments);
	}

	protected once<T>(key: string, read: () => Promise<T>): Promise<T> {
		const prior = this.cached.get(key) as Promise<T> | undefined;
		if (prior) return prior;
		const pending = read();
		this.cached.set(key, pending);
		return pending;
	}

	getViewer(): Promise<PlaneMember> {
		return this.once("viewer", async () =>
			member(row(await this.http.json("GET", ["users", "me"]))),
		);
	}

	getTeams(): Promise<PlaneProject[]> {
		return this.once("projects", async () =>
			(await this.http.list(this.workspace("projects"))).map((p) => {
				const key = str(p.identifier);
				if (!ISSUE_KEY.test(`${key}-1`))
					throw new TttError("refused", "Invalid Plane project identifier.");
				return { id: uuid(p.id), name: str(p.name), key: key.toUpperCase() };
			}),
		);
	}

	getUsers(projectId: string): Promise<PlaneMember[]> {
		return this.once(`users/${projectId}`, async () =>
			(await this.http.list(this.project(projectId, "members")))
				.filter((u) => u.is_active !== false)
				.map(member),
		);
	}

	getStatuses(projectId: string): Promise<SourceStatus[]> {
		return this.once(`states/${projectId}`, async () =>
			(await this.http.list(this.project(projectId, "states"))).map((s) => ({
				id: uuid(s.id),
				name: str(s.name),
				type: s.group === "cancelled" ? "canceled" : str(s.group),
				position: typeof s.sequence === "number" ? s.sequence : undefined,
			})),
		);
	}

	getLabels(projectId: string): Promise<SourceLabel[]> {
		return this.once(`labels/${projectId}`, async () =>
			(await this.http.list(this.project(projectId, "labels"))).map((l) => ({
				id: uuid(l.id),
				name: str(l.name),
				color: optional(l.color),
			})),
		);
	}
}

const unsupported = (): SourceWrite => ({
	success: false,
	errorCode: "refused",
	error:
		"This Plane command cannot change work items; use an explicit claim or comment.",
});
const same = (a: string[], b: string[]) =>
	a.length === b.length && a.every((v) => b.includes(v));

export class PlaneAdapter extends PlaneReader implements TaskSourceAdapter {
	readonly type = "plane";
	readonly supportsEstimate = false;
	private readonly seen = new Map<string, string>();

	constructor(
		http: PlaneHttp,
		private readonly config: PlaneConfig,
		private readonly claimState: string | undefined,
	) {
		super(http);
	}

	protected override project(id: string, ...segments: string[]): string[] {
		if (id !== this.config.project_id)
			throw new TttError(
				"refused",
				"Plane workspace is pinned to a different project.",
			);
		return super.project(id, ...segments);
	}

	override async getTeams(): Promise<PlaneProject[]> {
		return (await super.getTeams()).filter(
			(p) => p.id === this.config.project_id && p.key === this.config.key,
		);
	}

	async validateConnection(): Promise<void> {
		await this.verifyMutationActor();
	}

	async verifyMutationActor(): Promise<void> {
		const viewer = await this.getViewer();
		if (viewer.id !== this.config.actor_id || viewer.isBot)
			throw new TttError(
				"auth",
				"Plane PAT owner differs from the configured actor; use the original PAT or rerun init.",
			);
		if (
			!(await this.getUsers(this.config.project_id)).some(
				(u) => u.id === viewer.id && !u.isBot,
			)
		)
			throw new TttError(
				"auth",
				"Plane PAT owner is not an active project member.",
			);
	}

	async getInitData(projectId = this.config.project_id): Promise<InitData> {
		const [teams, users, statuses, labels] = await Promise.all([
			this.getTeams(),
			this.getUsers(projectId),
			this.getStatuses(projectId),
			this.getLabels(projectId),
		]);
		return { teams, users, statuses, labels };
	}

	async getCurrentCycle(): Promise<null> {
		return null;
	}

	private issuePath(sourceId: string, ...segments: string[]): string[] {
		return this.project(
			this.config.project_id,
			"work-items",
			uuid(sourceId),
			...segments,
		);
	}

	private identity(
		item: Row,
		expectedId?: string,
		expectedUuid?: string,
	): IssueIdentity {
		const sourceId = uuid(item.id);
		const id = `${this.config.key}-${item.sequence_id}`;
		if (
			uuid(item.project) !== this.config.project_id ||
			!Number.isSafeInteger(item.sequence_id) ||
			!ISSUE_KEY.test(id) ||
			(expectedId !== undefined && id !== expectedId) ||
			(expectedUuid !== undefined && sourceId !== expectedUuid) ||
			(this.seen.has(sourceId) && this.seen.get(sourceId) !== id)
		)
			throw new TttError(
				"conflict",
				"Plane returned a different issue or project than requested.",
			);
		this.seen.set(sourceId, id);
		return { id, sourceId };
	}

	private async rawByIdentifier(
		id: string,
		sourceId?: string,
	): Promise<Row | null> {
		const canonical = id.toUpperCase();
		if (
			!ISSUE_KEY.test(canonical) ||
			!canonical.startsWith(`${this.config.key}-`)
		)
			throw new TttError(
				"refused",
				"Use an issue identifier of the configured Plane project.",
			);
		const result = await notFound(
			this.http.json("GET", this.workspace("work-items", canonical)),
		);
		if (result === null) return null;
		const item = row(result);
		this.identity(item, canonical, sourceId);
		return item;
	}

	private async raw(sourceId: string): Promise<Row | null> {
		const uid = uuid(sourceId);
		const result = await notFound(this.http.json("GET", this.issuePath(uid)));
		if (result === null) return null;
		const item = row(result);
		this.identity(item, this.seen.get(uid), uid);
		return item;
	}

	private async summary(item: Row): Promise<SourceIssue> {
		const identity = this.identity(item);
		const projectId = this.config.project_id;
		const [statuses, labels] = await Promise.all([
			this.getStatuses(projectId),
			this.getLabels(projectId),
		]);
		const state = statuses.find((s) => s.id === uuid(item.state));
		if (!Array.isArray(item.assignees) || !Array.isArray(item.labels) || !state)
			throw new TttError(
				"refused",
				"Plane issue omitted a readable state, assignees or labels.",
			);
		const assignees = item.assignees.map(assigneeId);
		const labelNames = item.labels.map((lid) => {
			const label = labels.find((l) => l.id === uuid(lid));
			if (!label)
				throw new TttError(
					"refused",
					"Plane issue label is not readable in this project.",
				);
			return label.name;
		});
		const priority = str(item.priority);
		if (!Object.hasOwn(STANDARD_PRIORITIES, priority))
			throw new TttError("refused", "Invalid Plane issue priority.");
		const ui =
			this.config.base_url === "https://api.plane.so"
				? "https://app.plane.so"
				: this.config.base_url;
		const description =
			planeMarkdown(optional(item.description_html) ?? "") || undefined;
		assertNoPlaneCredential(description);
		return {
			...identity,
			sourceBinding: planeBinding(this.config, identity.id, identity.sourceId),
			title: str(item.name),
			description,
			status: state.name,
			statusId: state.id,
			assignees,
			assigneeId: assignees[0],
			priority:
				STANDARD_PRIORITIES[priority as keyof typeof STANDARD_PRIORITIES],
			labels: labelNames,
			url: `${ui}/${this.config.workspace}/browse/${identity.id}`,
		};
	}

	private async detail(item: Row): Promise<SourceIssue> {
		const issue = await this.summary(item);
		const [comments, users] = await Promise.all([
			this.http.list(this.issuePath(issue.sourceId, "comments")),
			this.getUsers(this.config.project_id),
		]);
		return {
			...issue,
			comments: comments.map((c): SourceComment => {
				const body = planeMarkdown(optional(c.comment_html) ?? "");
				assertNoPlaneCredential(body);
				const authorId = c.actor == null ? undefined : uuid(c.actor);
				return {
					id: uuid(c.id),
					body,
					createdAt: str(c.created_at),
					authorId,
					user: users.find((u) => u.id === authorId)?.displayName,
				};
			}),
		};
	}

	async searchIssue(identifier: string): Promise<SourceIssue | null> {
		const item = await this.rawByIdentifier(identifier);
		return item && this.detail(item);
	}

	async getIssue(sourceId: string): Promise<SourceIssue | null> {
		const item = await this.raw(sourceId);
		return item && this.detail(item);
	}

	async getIssues(options: GetIssuesOptions): Promise<SourceIssue[]> {
		if (options.creator || options.cycleId)
			throw new TttError(
				"refused",
				"Plane supports project lists without creator or cycle filters.",
			);
		const result: SourceIssue[] = [];
		if (options.limit === 0) return result;
		const seen = new Set<string>();
		const matches = (choices: string[] | undefined, values: string[]) =>
			!choices?.length ||
			choices.some((c) =>
				values.some((v) => c.toLowerCase() === v.toLowerCase()),
			);
		for await (const page of this.http.pages(
			this.project(options.teamId, "work-items"),
		)) {
			for (const item of page) {
				const issue = await this.summary(item);
				if (seen.has(issue.id))
					throw new TttError(
						"conflict",
						"Plane list repeated an issue identifier.",
					);
				seen.add(issue.id);
				if (
					!matches(options.statusNames, [issue.status]) ||
					!matches(options.labelNames, issue.labels) ||
					!matches(options.assigneeEmails, issue.assignees) ||
					(options.excludeLabels?.length &&
						matches(options.excludeLabels, issue.labels))
				)
					continue;
				result.push(issue);
				if (options.limit !== undefined && result.length >= options.limit)
					return result;
			}
		}
		return result;
	}

	async claimIssue(issue: IssueIdentity, me: string): Promise<ClaimOutcome> {
		try {
			await this.verifyMutationActor();
			if (me !== this.config.actor_id)
				throw new TttError(
					"auth",
					"Only the Plane PAT owner may claim an issue.",
				);
			const item = await this.rawByIdentifier(issue.id, uuid(issue.sourceId));
			if (!item)
				throw new TttError("not_found", "Plane issue no longer exists.");
			const current = await this.summary(item);
			const statuses = await this.getStatuses(this.config.project_id);
			const target = statuses.filter((s) => s.name === this.claimState);
			if (target.length !== 1 || target[0].type !== "started")
				throw new TttError(
					"refused",
					"Plane in-progress state is missing, ambiguous or not started.",
				);
			if (current.assignees.some((id) => id !== me))
				throw new TttError(
					"conflict",
					"Plane issue is already assigned to another member; no claim written.",
				);
			if (current.statusId === target[0].id && current.assignees.includes(me))
				return { kind: "reclaimed", assignees: current.assignees };
			if (
				!statuses.some(
					(s) =>
						s.id === current.statusId &&
						(s.type === "unstarted" || s.type === "backlog"),
				)
			)
				throw new TttError(
					"conflict",
					"Plane issue is no longer available to claim.",
				);
			const assigned = [me];
			const response = await this.http.json(
				"PATCH",
				this.issuePath(current.sourceId),
				{ state: target[0].id, assignees: assigned },
			);
			if (response !== undefined)
				this.identity(row(response), current.id, current.sourceId);
			const after = await this.rawByIdentifier(current.id, current.sourceId);
			if (!after)
				throw new TttError(
					"conflict",
					"Plane claim could not be read back; check the source before retrying.",
				);
			const read = await this.summary(after);
			if (read.statusId !== target[0].id || !same(read.assignees, assigned))
				throw new TttError(
					"conflict",
					"Plane did not confirm the claim; check the source before retrying.",
				);
			return { kind: "claimed", assignees: read.assignees };
		} catch (error) {
			const { code, message } = classify(error);
			return { kind: "refused", errorCode: code, reason: message };
		}
	}

	async addComment(
		sourceId: string,
		body: string,
		ticketId?: string,
	): Promise<SourceWrite> {
		try {
			const uid = uuid(sourceId);
			if (!ticketId)
				throw new TttError(
					"refused",
					"Plane comments require an explicit ticket ID.",
				);
			await this.verifyMutationActor();
			const item = await this.rawByIdentifier(ticketId, uid);
			if (!item)
				throw new TttError("not_found", "Plane issue no longer exists.");
			assertNoPlaneCredential(body);
			await this.http.json("POST", this.issuePath(uid, "comments"), {
				comment_html: planeHtml(body),
			});
			return { success: true };
		} catch (error) {
			const { code, message } = classify(error);
			return { success: false, errorCode: code, error: message };
		}
	}

	async createIssue(): Promise<SourceWrite> {
		return unsupported();
	}
	async updateIssue(): Promise<SourceWrite> {
		return unsupported();
	}
	async updateIssueStatus(): Promise<SourceWrite> {
		return unsupported();
	}
	async cancelIssue(): Promise<SourceWrite> {
		return unsupported();
	}
}
