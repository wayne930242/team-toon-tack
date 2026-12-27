/**
 * Trello adapter implementation
 * Wraps the TrelloClient to implement TaskSourceAdapter interface
 */

import { failedWrite } from "../machine/index.js";
import { isTrelloAbsent, TrelloClient } from "../trello.js";
import {
	type CreateIssueOptions,
	type CreateIssueResult,
	detectPriorityFromLabels,
	type GetIssuesOptions,
	type InitData,
	type SourceAttachment,
	type SourceComment,
	type SourceCycle,
	type SourceIssue,
	type SourceLabel,
	type SourceStatus,
	type SourceTeam,
	type SourceUser,
	type SourceWrite,
	type TaskSourceAdapter,
	type UpdateIssueFields,
} from "./types.js";

const PRIORITY_NAMES: Record<number, string> = {
	1: "urgent",
	2: "high",
	3: "medium",
	4: "low",
};

/** `createdAt` of a card, or nothing when its id holds no time. */
const createdOf = (id: string) => {
	const at = cardCreatedAt(id);
	return at ? { createdAt: at } : {};
};

/** A card's creation time: its id begins with the creation second in hex. */
export function cardCreatedAt(id: string): string | undefined {
	const seconds = Number.parseInt(id.slice(0, 8), 16);
	return /^[0-9a-f]{8}/i.test(id) && seconds > 0
		? new Date(seconds * 1000).toISOString()
		: undefined;
}

export class TrelloAdapter implements TaskSourceAdapter {
	readonly type = "trello" as const;
	readonly supportsEstimate = false;
	private client: TrelloClient;
	private listsCache: Map<string, { id: string; name: string }[]> = new Map();
	private membersCache: Map<
		string,
		Map<string, { id: string; email?: string; displayName: string }>
	> = new Map();

	constructor(apiKey: string, token: string) {
		this.client = new TrelloClient(apiKey, token);
	}

	async validateConnection(): Promise<void> {
		await this.client.checkCredentials();
	}

	async getTeams(): Promise<SourceTeam[]> {
		const boards = await this.client.getBoards();
		return boards.map((board) => ({
			id: board.id,
			name: board.name,
			icon: undefined,
		}));
	}

	async getUsers(teamId: string): Promise<SourceUser[]> {
		const members = await this.client.getBoardMembers(teamId);
		const users = members.map((member) => ({
			id: member.id,
			email: undefined, // Trello doesn't expose email in API
			displayName: member.fullName || member.username,
			avatarUrl: member.avatarUrl ?? undefined,
		}));

		// Cache members for later lookup
		const memberMap = new Map<
			string,
			{ id: string; email?: string; displayName: string }
		>();
		for (const user of users) {
			memberMap.set(user.id, user);
		}
		this.membersCache.set(teamId, memberMap);

		return users;
	}

	async getStatuses(teamId: string): Promise<SourceStatus[]> {
		const lists = await this.client.getBoardLists(teamId);
		const statuses = lists.map((list, index) => ({
			id: list.id,
			name: list.name,
			type: undefined, // Trello lists don't have type
			position: index,
		}));

		// Cache lists for status lookup
		this.listsCache.set(
			teamId,
			lists.map((l) => ({ id: l.id, name: l.name })),
		);

		return statuses;
	}

	async getLabels(teamId: string): Promise<SourceLabel[]> {
		const labels = await this.client.getBoardLabels(teamId);
		return labels
			.filter((label) => label.name) // Trello can have labels without names
			.map((label) => ({
				id: label.id,
				name: label.name,
				color: label.color ?? undefined,
			}));
	}

	async getCurrentCycle(_teamId: string): Promise<SourceCycle | null> {
		// Trello doesn't have a native cycle concept
		// Return null to indicate no cycle mode
		return null;
	}

	async getIssues(options: GetIssuesOptions): Promise<SourceIssue[]> {
		if (options.creator) {
			throw new Error(
				"Trello cards do not expose a creator, so a creator filter is not supported.",
			);
		}
		const cards = await this.client.getBoardCards(options.teamId);

		// Ensure lists are cached
		if (!this.listsCache.has(options.teamId)) {
			await this.getStatuses(options.teamId);
		}
		const lists = this.listsCache.get(options.teamId) ?? [];
		const listMap = new Map(lists.map((l) => [l.id, l.name]));

		// Ensure members are cached
		if (!this.membersCache.has(options.teamId)) {
			await this.getUsers(options.teamId);
		}
		const memberMap = this.membersCache.get(options.teamId) ?? new Map();

		const excludeLabels = new Set(options.excludeLabels ?? []);
		const issues: SourceIssue[] = [];

		for (const card of cards) {
			const listName = listMap.get(card.idList) ?? "Unknown";
			const labelNames = (card.labels ?? []).map((l) => l.name).filter(Boolean);

			// Filter by status names if specified
			if (options.statusNames && options.statusNames.length > 0) {
				if (!options.statusNames.includes(listName)) {
					continue;
				}
			}

			// Filter by labels if specified (OR logic - card must have at least one)
			if (options.labelNames && options.labelNames.length > 0) {
				if (!labelNames.some((name) => options.labelNames?.includes(name))) {
					continue;
				}
			}

			// Skip if any label is in excluded list
			if (labelNames.some((name) => excludeLabels.has(name))) {
				continue;
			}

			// Get first assignee
			const firstMemberId = card.idMembers[0];
			const assignee = firstMemberId ? memberMap.get(firstMemberId) : undefined;

			// Filter by assignee if specified (OR logic)
			if (options.assigneeEmails && options.assigneeEmails.length > 0) {
				const email = assignee?.email?.toLowerCase();
				if (
					!email ||
					!options.assigneeEmails.some((e) => e.toLowerCase() === email)
				) {
					continue;
				}
			}

			// Detect priority from labels
			const priority = detectPriorityFromLabels(labelNames);

			issues.push({
				id: card.shortLink,
				sourceId: card.id,
				title: card.name,
				description: card.desc || undefined,
				status: listName,
				statusId: card.idList,
				...createdOf(card.id),
				dueDate: card.due ?? undefined,
				boardId: card.idBoard,
				trelloMemberIds: card.idMembers,
				assigneeId: assignee?.id,
				assigneeEmail: assignee?.email,
				assignees: assignee?.email ? [assignee.email] : [],
				priority,
				labels: labelNames,
				url: card.url,
				parentIssueId: undefined, // Trello doesn't have parent concept
				branchName: undefined, // Trello doesn't have branch names
				attachments: undefined, // Loaded separately if needed
				comments: undefined, // Loaded separately if needed
			});
		}

		// Apply limit
		if (options.limit && issues.length > options.limit) {
			return issues.slice(0, options.limit);
		}

		return issues;
	}

	async getIssue(issueId: string): Promise<SourceIssue | null> {
		try {
			const card = await this.client.getCard(issueId);
			if (!card) return null;
			if (!Array.isArray(card.labels)) {
				card.labels = [];
			}
			if (!Array.isArray(card.idMembers)) {
				card.idMembers = [];
			}

			// Get lists for status name lookup
			if (!this.listsCache.has(card.idBoard)) {
				await this.getStatuses(card.idBoard);
			}
			const lists = this.listsCache.get(card.idBoard) ?? [];
			const listMap = new Map(lists.map((l) => [l.id, l.name]));
			const listName = listMap.get(card.idList) ?? "Unknown";

			// Get members for assignee lookup
			if (!this.membersCache.has(card.idBoard)) {
				await this.getUsers(card.idBoard);
			}
			const memberMap = this.membersCache.get(card.idBoard) ?? new Map();

			const labelNames = card.labels.map((l) => l.name).filter(Boolean);
			const firstMemberId = card.idMembers[0];
			const assignee = firstMemberId ? memberMap.get(firstMemberId) : undefined;
			const priority = detectPriorityFromLabels(labelNames);

			// Get attachments and comments
			const [attachments, comments] = await Promise.all([
				this.client.getCardAttachments(card.id),
				this.client.getCardComments(card.id),
			]);

			const sourceAttachments: SourceAttachment[] = attachments.map((a) => ({
				id: a.id,
				title: a.name,
				url: a.url,
				sourceType: a.mimeType,
			}));

			const sourceComments: SourceComment[] = comments.map((c) => ({
				id: c.id,
				body: c.data.text ?? "",
				createdAt: c.date,
				user: c.memberCreator?.fullName ?? c.memberCreator?.username,
				...(c.memberCreator?.id ? { authorId: c.memberCreator.id } : {}),
			}));

			return {
				id: card.shortLink,
				sourceId: card.id,
				title: card.name,
				description: card.desc || undefined,
				status: listName,
				statusId: card.idList,
				...createdOf(card.id),
				boardId: card.idBoard,
				assigneeId: assignee?.id,
				assigneeEmail: assignee?.email,
				assignees: assignee?.email ? [assignee.email] : [],
				trelloMemberIds: card.idMembers,
				priority,
				labels: labelNames,
				url: card.url,
				parentIssueId: undefined,
				branchName: undefined,
				attachments:
					sourceAttachments.length > 0 ? sourceAttachments : undefined,
				comments: sourceComments.length > 0 ? sourceComments : undefined,
			};
		} catch (error) {
			// Absent is null; a lookup that failed (auth, 429, 5xx) throws
			if (isTrelloAbsent(error)) return null;
			throw error;
		}
	}

	async searchIssue(identifier: string): Promise<SourceIssue | null> {
		// The card by shortLink or id first, then a search
		const direct = await this.getIssue(identifier);
		if (direct) return direct;
		const result = await this.client.searchCards(identifier, {
			partial: true,
		});
		const matchingCard = result.cards.find(
			(c) => c.shortLink === identifier || c.id === identifier,
		);
		return matchingCard ? this.getIssue(matchingCard.id) : null;
	}

	async readClaimState(sourceId: string) {
		const { idList, idMembers } = await this.client.getCardClaim(sourceId);
		if (!idList || !Array.isArray(idMembers))
			throw new Error(`Could not read the claim on ${sourceId}.`);
		return { statusId: idList, assigneeIds: idMembers };
	}

	async moveWithAssignees(
		sourceId: string,
		statusId: string,
		assigneeIds: string[],
	): Promise<SourceWrite> {
		try {
			await this.client.updateCard(sourceId, {
				idList: statusId,
				idMembers: assigneeIds,
			});
			return { success: true };
		} catch (e) {
			return failedWrite(e);
		}
	}

	async updateIssueStatus(
		sourceId: string,
		statusId: string,
	): Promise<SourceWrite> {
		try {
			// In Trello, updating status means moving card to a different list
			await this.client.updateCard(sourceId, { idList: statusId });
			return { success: true };
		} catch (e) {
			return failedWrite(e);
		}
	}

	async addComment(sourceId: string, body: string): Promise<SourceWrite> {
		try {
			await this.client.addComment(sourceId, body);
			return { success: true };
		} catch (e) {
			return failedWrite(e);
		}
	}

	async getInitData(teamId?: string): Promise<InitData> {
		const teams = await this.getTeams();

		const targetTeamId = teamId ?? teams[0]?.id;

		if (!targetTeamId) {
			return {
				teams: [],
				users: [],
				statuses: [],
				labels: [],
			};
		}

		const [users, statuses, labels] = await Promise.all([
			this.getUsers(targetTeamId),
			this.getStatuses(targetTeamId),
			this.getLabels(targetTeamId),
		]);

		return {
			teams,
			users,
			statuses,
			labels,
			currentCycle: undefined, // Trello has no cycle
		};
	}

	async createIssue(options: CreateIssueOptions): Promise<CreateIssueResult> {
		try {
			const statuses = await this.getStatuses(options.teamId);
			const targetStatus = options.statusId
				? statuses.find((status) => status.id === options.statusId)
				: statuses[0];

			if (!targetStatus) {
				return {
					success: false,
					error: options.statusId
						? `Trello list ${options.statusId} is not open on board ${options.teamId}`
						: `Trello board ${options.teamId} has no open lists`,
				};
			}

			const labelIds = new Set(options.labelIds ?? []);
			let knownLabels: SourceLabel[] = [];
			if (labelIds.size > 0 || (options.priority ?? 0) > 0) {
				knownLabels = await this.getLabels(options.teamId);
			}

			if (options.priority && options.priority > 0) {
				const priorityLabel = knownLabels.find(
					(label) =>
						detectPriorityFromLabels([label.name]) === options.priority,
				);
				if (!priorityLabel) {
					return {
						success: false,
						error: `Trello board ${options.teamId} has no label matching priority "${PRIORITY_NAMES[options.priority]}"`,
					};
				}
				labelIds.add(priorityLabel.id);
			}

			const card = await this.client.createCard({
				name: options.title,
				idList: targetStatus.id,
				desc: options.description,
				idMembers: options.assigneeId ? [options.assigneeId] : undefined,
				idLabels: labelIds.size > 0 ? [...labelIds] : undefined,
			});

			if (!card.id || !card.shortLink || !card.name || !card.idList) {
				return {
					success: false,
					created: true,
					error: "Trello created a card but returned an incomplete response",
				};
			}

			const labelNames = Array.isArray(card.labels)
				? card.labels.map((label) => label.name).filter(Boolean)
				: knownLabels
						.filter((label) => labelIds.has(label.id))
						.map((label) => label.name);
			const status =
				statuses.find((candidate) => candidate.id === card.idList)?.name ??
				targetStatus.name;
			const assigneeId = Array.isArray(card.idMembers)
				? card.idMembers[0]
				: options.assigneeId;

			return {
				success: true,
				issue: {
					id: card.shortLink,
					sourceId: card.id,
					title: card.name,
					description: card.desc || undefined,
					status,
					statusId: card.idList,
					...createdOf(card.id),
					boardId: card.idBoard,
					assigneeId,
					assigneeEmail: undefined,
					assignees: [],
					trelloMemberIds: card.idMembers ?? (assigneeId ? [assigneeId] : []),
					priority: detectPriorityFromLabels(labelNames),
					labels: labelNames,
					url: card.url,
					parentIssueId: undefined,
					branchName: undefined,
					attachments: undefined,
					comments: undefined,
				},
			};
		} catch (error) {
			return failedWrite(error);
		}
	}

	async updateIssue(
		_sourceId: string,
		_fields: UpdateIssueFields,
	): Promise<SourceWrite> {
		return {
			success: false,
			error: "updateIssue is not yet supported for Trello",
		};
	}

	async cancelIssue(_sourceId: string): Promise<SourceWrite> {
		return {
			success: false,
			error: "cancelIssue is not yet supported for Trello",
		};
	}
}
