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
import { fetchIssuesPaged, MAX_FETCHED_ISSUES } from "../linear-paging.js";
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
	TaskSourceAdapter,
	UpdateIssueFields,
} from "./types.js";

/** Linear says the entity does not exist ("Entity not found: Issue"). */
export function isLinearAbsent(error: unknown): boolean {
	return error instanceof Error && /Entity not found/i.test(error.message);
}

export class LinearAdapter implements TaskSourceAdapter {
	readonly type = "linear" as const;
	readonly supportsEstimate = true;
	private client: LinearClient;

	constructor() {
		// LINEAR_API_KEY, LINEAR_ACCESS_TOKEN or OAuth client credentials
		this.client = createLinearClient();
	}

	/** Only proves the credential works: `viewer` is the app under an OAuth app actor, and nothing here treats it as "me". */
	async validateConnection(): Promise<boolean> {
		try {
			await this.client.viewer;
			return true;
		} catch (error) {
			// Refused is false; a failure to ask (429, 5xx, network) is thrown
			if (error instanceof AuthenticationLinearError) return false;
			throw error;
		}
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
		const filter: Record<string, unknown> = {
			team: { id: { eq: options.teamId } },
		};

		if (options.cycleId) {
			filter.cycle = { id: { eq: options.cycleId } };
		}

		if (options.statusNames && options.statusNames.length > 0) {
			filter.state = { name: { in: options.statusNames } };
		}

		if (options.labelNames && options.labelNames.length > 0) {
			filter.labels = { name: { in: options.labelNames } };
		}

		if (options.assigneeEmails && options.assigneeEmails.length > 0) {
			filter.assignee = { email: { in: options.assigneeEmails } };
		}

		if (options.creator?.emails && options.creator.emails.length > 0) {
			filter.creator = {
				email: { in: options.creator.emails },
			};
		} else if (options.creator?.match) {
			const needle = options.creator.match;
			filter.creator = {
				or: [
					{ name: { containsIgnoreCase: needle } },
					{ displayName: { containsIgnoreCase: needle } },
					{ email: { containsIgnoreCase: needle } },
				],
			};
		}

		const page = await fetchIssuesPaged(
			this.client,
			filter,
			"fetch issues",
			options.limit ?? MAX_FETCHED_ISSUES,
		);

		const issues: SourceIssue[] = [];
		const excludeLabels = new Set(options.excludeLabels ?? []);

		for (const issue of page.nodes) {
			// Independent relations - awaiting them in sequence turns a list of
			// 200 issues into 800 serial round-trips.
			const [state, assignee, labels, parent] = await Promise.all([
				issue.state,
				issue.assignee,
				issue.labels(),
				issue.parent,
			]);
			const labelNames = labels.nodes.map((l) => l.name);

			// Skip if any label is in excluded list
			if (labelNames.some((name) => excludeLabels.has(name))) {
				continue;
			}

			issues.push({
				id: issue.identifier,
				sourceId: issue.id,
				title: issue.title,
				description: issue.description ?? undefined,
				status: state?.name ?? "Unknown",
				statusId: state?.id ?? "",
				assigneeId: assignee?.id,
				assigneeEmail: assignee?.email ?? undefined,
				assignees: assignee?.email ? [assignee.email] : [],
				priority: issue.priority,
				labels: labelNames,
				url: issue.url,
				parentIssueId: parent?.identifier,
				branchName: issue.branchName,
				attachments: undefined, // Loaded separately via getIssue()
				comments: undefined, // Loaded separately via getIssue()
			});
		}

		return issues;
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
			const attachmentsData = await issue.attachments();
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
		try {
			const searchResult = await this.client.searchIssues(identifier);
			const matchingIssue = searchResult.nodes.find(
				(i) => i.identifier === identifier,
			);

			if (matchingIssue) return this.getIssue(matchingIssue.id);
		} catch (error) {
			if (
				error instanceof AuthenticationLinearError ||
				error instanceof ForbiddenLinearError
			) {
				throw error;
			}
			// Search can fail on its own (an unindexed or odd query): the
			// direct lookup below decides
		}
		// Full-text search misses tickets it has not indexed yet, or ranks them
		// out of its first page; Linear also resolves an identifier directly.
		return this.getIssue(identifier);
	}

	async updateIssueStatus(
		sourceId: string,
		statusId: string,
	): Promise<{ success: boolean; error?: string }> {
		try {
			const payload = await this.client.updateIssue(sourceId, {
				stateId: statusId,
			});
			if (!payload.success) {
				return {
					success: false,
					error: `Linear mutation returned success=false for ${sourceId}`,
				};
			}
			return { success: true };
		} catch (e) {
			return {
				success: false,
				error: e instanceof Error ? e.message : "Unknown error",
			};
		}
	}

	async addComment(
		sourceId: string,
		body: string,
	): Promise<{ success: boolean; error?: string }> {
		try {
			await this.client.createComment({ issueId: sourceId, body });
			return { success: true };
		} catch (e) {
			return {
				success: false,
				error: e instanceof Error ? e.message : "Unknown error",
			};
		}
	}

	async createIssue(
		options: CreateIssueOptions,
	): Promise<{ success: boolean; issue?: SourceIssue; error?: string }> {
		try {
			const payload = await this.client.createIssue({
				teamId: options.teamId,
				title: options.title,
				description: options.description,
				assigneeId: options.assigneeId,
				priority: options.priority,
				labelIds: options.labelIds,
				stateId: options.statusId,
				parentId: options.parentIssueId,
				cycleId: options.cycleId,
				estimate: options.estimate,
			});
			if (!payload.success) {
				return {
					success: false,
					error: "Linear createIssue returned success=false",
				};
			}
			const created = await payload.issue;
			if (!created) {
				return { success: false, error: "No issue returned from createIssue" };
			}
			const issue = await this.getIssue(created.id);
			if (!issue) {
				return { success: false, error: "Failed to fetch created issue" };
			}
			return { success: true, issue };
		} catch (e) {
			return {
				success: false,
				error: e instanceof Error ? e.message : "Unknown error",
			};
		}
	}

	async updateIssue(
		sourceId: string,
		fields: UpdateIssueFields,
	): Promise<{ success: boolean; error?: string }> {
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
			return {
				success: false,
				error: e instanceof Error ? e.message : "Unknown error",
			};
		}
	}

	async addRelation(
		sourceId: string,
		type: SourceRelationType,
		relatedSourceId: string,
	): Promise<{ success: boolean; error?: string }> {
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
			return {
				success: false,
				error: e instanceof Error ? e.message : "Unknown error",
			};
		}
	}

	async cancelIssue(
		sourceId: string,
	): Promise<{ success: boolean; error?: string }> {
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
			return { success: true };
		} catch (e) {
			return {
				success: false,
				error: e instanceof Error ? e.message : "Unknown error",
			};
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
