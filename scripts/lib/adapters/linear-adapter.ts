/**
 * Linear adapter implementation
 * Wraps the @linear/sdk to implement TaskSourceAdapter interface
 */

import {
	AuthenticationLinearError,
	ForbiddenLinearError,
	IssueRelationType,
	type LinearClient,
} from "@linear/sdk";
import { createLinearClient } from "../linear-auth.js";
import { failedWrite } from "../machine/index.js";
import { closedAs } from "../ticket-state.js";
import { createLinearIssue } from "./linear-create.js";
import { listLinearIssues } from "./linear-list.js";
import { canceledRefusal } from "./refusals.js";
import type {
	CreateIssueOptions,
	GetIssuesOptions,
	InitData,
	SourceAttachment,
	SourceComment,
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

/** Linear says the entity does not exist ("Entity not found: Issue"). */
export function isLinearAbsent(error: unknown): boolean {
	return error instanceof Error && /Entity not found/i.test(error.message);
}

/** The ticket full-text search finds under exactly `identifier`, if it does. */
async function searchHit(client: LinearClient, identifier: string) {
	try {
		const found = await client.searchIssues(identifier);
		return found.nodes.find((i) => i.identifier === identifier);
	} catch (error) {
		if (
			error instanceof AuthenticationLinearError ||
			error instanceof ForbiddenLinearError
		) {
			throw error;
		}
		// Search can fail on its own (an unindexed or odd query): the direct
		// lookup its callers fall back to decides
		return undefined;
	}
}

/**
 * The ticket `identifier` names; null when Linear has none under that id.
 * Full-text search misses tickets it has not indexed yet, or ranks them out
 * of its first page; Linear also resolves an identifier directly. That
 * lookup may answer an old id with the ticket's new one: such a ticket is
 * null here, because cycle.toon and the work orders know it by the old id.
 */
export async function findLinearIssue(
	client: LinearClient,
	identifier: string,
) {
	const hit = await searchHit(client, identifier);
	if (hit) return hit;
	try {
		const issue = await client.issue(identifier);
		return issue.identifier === identifier ? issue : null;
	} catch (error) {
		if (isLinearAbsent(error)) return null;
		throw error;
	}
}

/** A creation time as ISO 8601; undefined when Linear sent none (an Invalid Date). */
export function isoOrUndefined(at: Date | undefined): string | undefined {
	return at && !Number.isNaN(at.getTime()) ? at.toISOString() : undefined;
}

export class LinearAdapter implements TaskSourceAdapter {
	readonly type = "linear" as const;
	readonly supportsEstimate = true;

	/** By default with LINEAR_API_KEY, LINEAR_ACCESS_TOKEN or OAuth client credentials. */
	constructor(private client: LinearClient = createLinearClient()) {}

	/** Only proves the credential works: `viewer` is the app under an OAuth app actor, and nothing here treats it as "me". */
	async validateConnection(): Promise<void> {
		// A refusal throws as any failure does: its status says which
		await this.client.viewer;
	}

	async getTeams(): Promise<SourceTeam[]> {
		const teamsData = await this.client.teams();
		return teamsData.nodes.map((team) => ({
			id: team.id,
			name: team.name,
			icon: team.icon ?? undefined,
		}));
	}

	async getUsers(teamId: string): Promise<SourceUser[]> {
		const team = await this.client.team(teamId);
		const members = await team.members();
		while (members.pageInfo.hasNextPage) await members.fetchNext();
		return members.nodes.map((user) => ({
			id: user.id,
			email: user.email ?? undefined,
			displayName: user.displayName || user.name,
			avatarUrl: user.avatarUrl ?? undefined,
		}));
	}

	async getStatuses(teamId: string): Promise<SourceStatus[]> {
		const statesData = await this.client.workflowStates({
			filter: { team: { id: { eq: teamId } } },
		});
		return statesData.nodes.map((state, index) => ({
			id: state.id,
			name: state.name,
			type: state.type,
			position: index,
		}));
	}

	async getLabels(teamId: string): Promise<SourceLabel[]> {
		// Workspace-level labels have no team, so a team-only filter misses them
		// even though they can be attached to this team's issues
		const labelsData = await this.client.issueLabels({
			filter: {
				or: [{ team: { id: { eq: teamId } } }, { team: { null: true } }],
			},
			first: 250,
		});
		while (labelsData.pageInfo.hasNextPage) await labelsData.fetchNext();
		return labelsData.nodes.map((label) => ({
			id: label.id,
			name: label.name,
			color: label.color ?? undefined,
		}));
	}

	async getCurrentCycle(teamId: string): Promise<SourceCycle | null> {
		const team = await this.client.team(teamId);
		const activeCycle = await team.activeCycle;

		if (!activeCycle) {
			return null;
		}

		return {
			id: activeCycle.id,
			name: activeCycle.name ?? `Cycle #${activeCycle.number}`,
			startDate: activeCycle.startsAt?.toISOString().split("T")[0],
			endDate: activeCycle.endsAt?.toISOString().split("T")[0],
		};
	}

	async getIssues(options: GetIssuesOptions): Promise<SourceIssue[]> {
		return listLinearIssues(this.client, options);
	}

	async getIssue(issueId: string): Promise<SourceIssue | null> {
		try {
			const issue = await this.client.issue(issueId);
			if (!issue) return null;

			const state = await issue.state;
			const assignee = await issue.assignee;
			const labels = await issue.labels();
			const labelNames = labels.nodes.map((l) => l.name);
			const parent = await issue.parent;
			const attachmentsData = await issue.attachments({ first: 100 });
			while (attachmentsData.pageInfo.hasNextPage)
				await attachmentsData.fetchNext();
			// Every page: callers look for their own marker among old comments
			const commentsData = await issue.comments({ first: 100 });
			while (commentsData.pageInfo.hasNextPage) {
				await commentsData.fetchNext();
			}

			const attachments: SourceAttachment[] = attachmentsData.nodes.map(
				(a) => ({
					id: a.id,
					title: a.title,
					url: a.url,
					sourceType: a.sourceType ?? undefined,
				}),
			);

			const comments: SourceComment[] = await Promise.all(
				commentsData.nodes.map(async (c) => {
					const user = await c.user;
					return {
						id: c.id,
						body: c.body,
						createdAt: c.createdAt.toISOString(),
						user: user?.displayName ?? user?.email,
						...(user?.id ? { authorId: user.id } : {}),
					};
				}),
			);

			return {
				id: issue.identifier,
				sourceId: issue.id,
				title: issue.title,
				description: issue.description ?? undefined,
				status: state?.name ?? "Unknown",
				statusId: state?.id ?? "",
				statusType: state?.type,
				teamId: issue.teamId,
				createdAt: isoOrUndefined(issue.createdAt),
				assigneeId: assignee?.id,
				assigneeEmail: assignee?.email ?? undefined,
				assignees: assignee?.email ? [assignee.email] : [],
				priority: issue.priority,
				labels: labelNames,
				url: issue.url,
				parentIssueId: parent?.identifier,
				branchName: issue.branchName,
				attachments: attachments.length > 0 ? attachments : undefined,
				comments: comments.length > 0 ? comments : undefined,
			};
		} catch (error) {
			// Absent is null; a lookup that failed (auth, 429, 5xx) throws
			if (isLinearAbsent(error)) return null;
			throw error;
		}
	}

	async searchIssue(identifier: string): Promise<SourceIssue | null> {
		const hit = await searchHit(this.client, identifier);
		return this.getIssue(hit?.id ?? identifier);
	}

	/** Where a ticket stands, without its content; null when there is none. */
	async readState(ref: { sourceId: string } | { identifier: string }) {
		const issue =
			"sourceId" in ref
				? await this.client.issue(ref.sourceId)
				: await findLinearIssue(this.client, ref.identifier);
		if (!issue) return null;
		const { id, teamId } = issue;
		return {
			id,
			identifier: issue.identifier,
			teamId,
			state: await issue.state,
		};
	}

	/** The state of each sub-issue, of whatever team. */
	async readChildStates(parentId: string) {
		const children = await this.client.issues({
			filter: { parent: { id: { eq: parentId } } },
			first: 250,
		});
		return Promise.all(
			children.nodes.map(async (child) => ({
				identifier: child.identifier,
				state: await child.state,
			})),
		);
	}

	async readClaimState(sourceId: string) {
		const { data } = await this.client.client.rawRequest<
			{
				issue: { state: { id: string }; assignee: { id: string } | null };
			},
			{ id: string }
		>(
			`query claimState($id: String!) {
			issue(id: $id) { state { id } assignee { id } }
		}`,
			{ id: sourceId },
		);
		const issue = data?.issue;
		if (!issue?.state?.id || issue.assignee === undefined)
			throw new Error(`Could not read the claim on ${sourceId}.`);
		return {
			statusId: issue.state.id,
			assigneeIds: issue.assignee ? [issue.assignee.id] : [],
		};
	}

	moveWithAssignees(sourceId: string, statusId: string, ids: string[]) {
		return this.updateIssueStatus(sourceId, statusId, ids[0] ?? null);
	}

	async updateIssueStatus(
		sourceId: string,
		statusId: string,
		assigneeId?: string | null,
	): Promise<SourceWrite> {
		try {
			const payload = await this.client.updateIssue(sourceId, {
				stateId: statusId,
				assigneeId,
			});
			if (!payload.success) {
				return {
					success: false,
					error: `Linear mutation returned success=false for ${sourceId}`,
				};
			}
			return { success: true };
		} catch (e) {
			return failedWrite(e);
		}
	}

	/** Linear itself would move a canceled ticket to Done; the forges refuse. */
	async refuseCompletion(sourceId: string): Promise<string | undefined> {
		const issue = await this.readState({ sourceId });
		return issue?.state && closedAs(issue.state.type) === "dropped"
			? canceledRefusal(issue.identifier, "Linear", issue.state.name)
			: undefined;
	}

	async addComment(sourceId: string, body: string): Promise<SourceWrite> {
		try {
			const payload = await this.client.createComment({
				issueId: sourceId,
				body,
			});
			// Linear answers a comment it did not keep with success=false
			if (!payload.success) {
				return {
					success: false,
					error: `Linear did not keep the comment on ${sourceId} (success=false)`,
					errorCode: "refused",
				};
			}
			return { success: true };
		} catch (e) {
			return failedWrite(e);
		}
	}

	async createIssue(
		options: CreateIssueOptions,
	): Promise<SourceWrite & { issue?: SourceIssue }> {
		return createLinearIssue(this.client, options, (id) => this.getIssue(id));
	}

	async updateIssue(
		sourceId: string,
		fields: UpdateIssueFields,
	): Promise<SourceWrite> {
		try {
			const input: Record<string, unknown> = {};
			if (fields.title !== undefined) input.title = fields.title;
			if (fields.description !== undefined)
				input.description = fields.description;
			if (fields.assigneeId !== undefined) input.assigneeId = fields.assigneeId;
			if (fields.priority !== undefined) input.priority = fields.priority;
			if (fields.labelIds !== undefined) input.labelIds = fields.labelIds;
			if (fields.statusId !== undefined) input.stateId = fields.statusId;
			if (fields.parentIssueId !== undefined)
				input.parentId = fields.parentIssueId;
			if (fields.estimate !== undefined) input.estimate = fields.estimate;

			const payload = await this.client.updateIssue(sourceId, input);
			if (!payload.success) {
				return {
					success: false,
					error: `Linear updateIssue returned success=false for ${sourceId}`,
				};
			}
			return { success: true };
		} catch (e) {
			return failedWrite(e);
		}
	}

	async addRelation(
		sourceId: string,
		type: SourceRelationType,
		relatedSourceId: string,
	): Promise<SourceWrite> {
		try {
			// Linear stores one "blocks" relation; blocked_by is its other side
			const [issueId, relatedIssueId] =
				type === "blocked_by"
					? [relatedSourceId, sourceId]
					: [sourceId, relatedSourceId];
			const payload = await this.client.createIssueRelation({
				issueId,
				relatedIssueId,
				type:
					type === "related"
						? IssueRelationType.Related
						: IssueRelationType.Blocks,
			});
			return payload.success
				? { success: true }
				: {
						success: false,
						error: "Linear createIssueRelation returned success=false",
					};
		} catch (e) {
			return failedWrite(e);
		}
	}

	async cancelIssue(sourceId: string): Promise<SourceWrite> {
		try {
			// Resolve by statusType, not display name -- teams name this state
			// "Canceled", "Cancelled", "Done - Cancelled", etc.
			const issue = await this.client.issue(sourceId);
			const team = await issue.team;
			if (!team) {
				return { success: false, error: "Could not determine issue team" };
			}
			const states = await this.client.workflowStates({
				filter: {
					team: { id: { eq: team.id } },
					type: { in: ["canceled", "cancelled"] },
				},
			});
			const cancelledState = states.nodes[0];
			if (!cancelledState) {
				return {
					success: false,
					error: `No cancelled-type workflow state found for team ${team.id}`,
				};
			}
			const payload = await this.client.updateIssue(sourceId, {
				stateId: cancelledState.id,
			});
			if (!payload.success) {
				return {
					success: false,
					error: "Linear updateIssue returned success=false",
				};
			}
			return { success: true, status: cancelledState.name };
		} catch (e) {
			return failedWrite(e);
		}
	}

	async getInitData(teamId?: string): Promise<InitData> {
		const teams = await this.getTeams();

		// If no teamId specified, get data from all teams
		const targetTeamId = teamId ?? teams[0]?.id;

		if (!targetTeamId) {
			return {
				teams: [],
				users: [],
				statuses: [],
				labels: [],
			};
		}

		// Collect users from all teams
		const allUsers: SourceUser[] = [];
		const seenUserIds = new Set<string>();

		for (const team of teams) {
			try {
				const teamUsers = await this.getUsers(team.id);
				for (const user of teamUsers) {
					if (!seenUserIds.has(user.id)) {
						seenUserIds.add(user.id);
						allUsers.push(user);
					}
				}
			} catch {
				// Skip teams we can't access
			}
		}

		const statuses = await this.getStatuses(targetTeamId);
		const labels = await this.getLabels(targetTeamId);
		const currentCycle = await this.getCurrentCycle(targetTeamId);

		return {
			teams,
			users: allUsers,
			statuses,
			labels,
			currentCycle: currentCycle ?? undefined,
		};
	}
}
