import type {
	SourceComment,
	SourceCycle,
	SourceIssue,
	SourceUser,
} from "../types.js";
import {
	decodedHtml,
	fencesAdmissible,
	htmlToText,
	imageRefs,
} from "./html.js";
import { PROJECT_IDENTIFIER, WORK_ITEM_IDENTIFIER, wireId } from "./ids.js";
import type {
	PlaneComment,
	PlaneCycle,
	PlaneGroup,
	PlaneMember,
	PlanePriority,
	PlaneState,
	PlaneUser,
	PlaneWorkItem,
} from "./types.js";
import {
	display,
	displayDeep,
	evidenceAdmissible,
	strict,
	type UrlPolicy,
	unusableName,
} from "./urls.js";

export const statusType = (group: PlaneGroup) =>
	group === "cancelled" ? "canceled" : group;
export const terminal = (type?: string) =>
	type === "completed" || type === "canceled";
export const priorities: readonly PlanePriority[] = [
	"none",
	"urgent",
	"high",
	"medium",
	"low",
];

const fullName = (user?: Omit<PlaneUser, "id">) =>
	[user?.first_name, user?.last_name].filter(Boolean).join(" ");
const userName = (user?: Omit<PlaneUser, "id">) =>
	strict(
		user?.display_name || fullName(user) || user?.email || "Unknown member",
	);

export interface PlaneSourceUser extends SourceUser {
	fullName?: string;
}

export function mapMember(row: PlaneMember): PlaneSourceUser {
	const user = row.member ?? row;
	const name = fullName(user);
	return {
		id: row.member_id,
		email: user.email ? strict(user.email) : undefined,
		displayName: strict(user.display_name || name || ""),
		...(name ? { fullName: strict(name) } : {}),
	};
}

export const mapState = (row: PlaneState) => ({
	id: row.id,
	name: row.name,
	type: statusType(row.group),
	position: row.sequence,
});

export function activeCycle(
	rows: PlaneCycle[],
	now: number,
): SourceCycle | null {
	const active = rows
		.flatMap((cycle) => {
			const start = Date.parse(cycle.start_date ?? "");
			const end = Date.parse(cycle.end_date ?? "");
			return start <= now && now < end ? [{ cycle, start, end }] : [];
		})
		.sort(
			(a, b) =>
				b.start - a.start ||
				a.end - b.end ||
				a.cycle.id.localeCompare(b.cycle.id),
		)[0]?.cycle;
	return active
		? {
				id: active.id,
				name: strict(active.name),
				startDate: active.start_date?.slice(0, 10),
				endDate: active.end_date?.slice(0, 10),
			}
		: null;
}

export function mapComment(
	row: PlaneComment,
	slug: string,
	policy: UrlPolicy,
): SourceComment {
	const raw = decodedHtml(row.comment_html ?? "", slug, policy);
	const proven =
		!!row.actor_id &&
		!row.edited_at &&
		(!row.updated_by_id || row.updated_by_id === row.actor_id) &&
		fencesAdmissible(
			raw,
			(fence) => evidenceAdmissible(fence) && display(fence, policy) === fence,
		);
	return displayDeep(
		{
			id: row.id,
			createdAt: row.created_at,
			body: display(raw, policy),
			user: row.actor ? userName(row.actor) : undefined,
			...(proven
				? { authorId: row.actor_id ?? undefined }
				: { authorUnproven: true }),
		},
		policy,
	);
}

export function workItemId(row: PlaneWorkItem, project?: string): string {
	if (row.identifier && WORK_ITEM_IDENTIFIER.test(row.identifier))
		return row.identifier.toUpperCase();
	if (
		project &&
		PROJECT_IDENTIFIER.test(project) &&
		Number.isInteger(row.sequence_id)
	)
		return `${project.toUpperCase()}-${row.sequence_id}`;
	return row.id;
}

interface IssueMapping {
	slug: string;
	policy: UrlPolicy;
	project?: string;
	users: ReadonlyMap<string, SourceUser>;
	parentIssueId?: string;
	comments?: PlaneComment[];
}

export function mapIssue(
	row: PlaneWorkItem,
	options: IssueMapping,
): SourceIssue {
	const { slug, policy, comments, users, project, parentIssueId } = options;
	const refs = new Map(
		[row.description_html, ...(comments ?? []).map((c) => c.comment_html)]
			.flatMap((html) => imageRefs(html ?? "", slug, policy))
			.map((ref) => [ref.display, ref]),
	);
	const expanded = new Map(
		(row.assignees ?? []).map((user) => [user.id, user]),
	);
	const assigneeIds = row.assignee_ids ?? [...expanded.keys()];
	const assignees = assigneeIds.flatMap((id) => {
		const email = expanded.get(id)?.email || users.get(id)?.email;
		return email ? [email] : [];
	});
	const id = workItemId(row, project);
	const state = row.state;
	const type = state && statusType(state.group);
	const point = row.estimate_point?.value;
	const estimate =
		point && /^\d+(?:\.\d+)?$/.test(point) ? Number(point) : undefined;
	return displayDeep(
		{
			id,
			sourceId: wireId(row.project_id, row.id),
			title: row.name,
			description: row.description_html
				? htmlToText(row.description_html, slug, policy)
				: undefined,
			status:
				state?.name && !unusableName(state.name)
					? state.name
					: `<unnamed: ${row.state_id}>`,
			statusId: row.state_id,
			statusType: type,
			closed: terminal(type),
			assigneeId: assigneeIds[0],
			assigneeEmail: assignees[0],
			assignees,
			priority: Math.max(0, priorities.indexOf(row.priority ?? "none")),
			labels: (row.labels ?? [])
				.filter((label) => !unusableName(label.name))
				.map(({ name }) => name),
			parentIssueId,
			url: `https://app.plane.so/${slug}/browse/${id}/`,
			comments: comments?.map((comment) => mapComment(comment, slug, policy)),
			imageRefs: [...refs.values()],
			estimate: Number.isFinite(estimate) ? estimate : undefined,
		},
		policy,
	);
}
