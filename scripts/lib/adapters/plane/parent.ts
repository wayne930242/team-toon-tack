import { classify } from "../../machine/index.js";
import type { SourceIssue, TaskSourceAdapter } from "../types.js";
import { PROJECT_IDENTIFIER, WORK_ITEM_IDENTIFIER } from "./ids.js";
import type { PlaneTransport } from "./transport.js";
import type { PlaneProject, PlaneWorkItem } from "./types.js";
import { strict } from "./urls.js";

interface ParentLookups {
	identity: Map<string, string | null>;
	lookup: (id: string) => Promise<PlaneWorkItem | null>;
	projects: Record<string, { id: string }>;
}

export async function resolveParent(
	row: PlaneWorkItem,
	id: string,
	lookups: ParentLookups,
): Promise<string | undefined> {
	const ref = row.parent;
	const uuid = row.parent_id ?? ref?.id;
	if (!uuid) return undefined;
	if (lookups.identity.has(uuid))
		return lookups.identity.get(uuid) ?? undefined;
	if (ref && ref.id === uuid && Number.isInteger(ref.sequence_id)) {
		const known = Object.keys(lookups.projects)
			.filter((key) => PROJECT_IDENTIFIER.test(key))
			.map((key) => key.toUpperCase());
		const own = WORK_ITEM_IDENTIFIER.test(id) ? id.split("-")[0] : undefined;
		for (const project of new Set(own ? [own, ...known] : known)) {
			const candidate = `${project}-${ref.sequence_id}`;
			const match = await lookups.lookup(candidate);
			if (match?.id === uuid) {
				lookups.identity.set(uuid, candidate);
				return candidate;
			}
		}
	}
	lookups.identity.set(uuid, null);
	console.warn(`Plane: parent of ${strict(id)} is not in a configured project`);
	return undefined;
}

export interface PermissionCache {
	workspace?: string;
	projects?: Map<string, PlaneProject>;
	projectGrants: Map<string, string[]>;
}

export async function childrenComplete(
	transport: PlaneTransport,
	root: string,
	parent: string,
	cache: PermissionCache,
	map: (row: PlaneWorkItem) => SourceIssue,
): ReturnType<NonNullable<TaskSourceAdapter["childrenComplete"]>> {
	const incomplete = (reason: string) => ({
		complete: false as const,
		reason: strict(reason),
	});
	const unconfirmed = "cannot confirm every sub-issue is visible";
	try {
		cache.workspace ??= (
			await transport.get<{ relation: string }>(`${root}permissions/me/`)
		).relation;
		const relation = cache.workspace;
		if (relation !== "owner" && relation !== "admin")
			return incomplete(
				`${unconfirmed}: the token's user is ${relation || "unknown"}, not a workspace owner or admin`,
			);
		cache.projects ??= new Map(
			(
				await transport.listAll<PlaneProject>(`${root}projects/`, {
					include_archived: true,
				})
			).map((project) => [project.id, project]),
		);
		const projects = cache.projects;
		for (const project of projects.values()) {
			if (project.archived_at) continue;
			let grants = cache.projectGrants.get(project.id);
			if (!grants) {
				const result = await transport.get<{ permission_grants?: string[] }>(
					`${root}projects/${encodeURIComponent(project.id)}/permissions/me/`,
				);
				grants = Array.isArray(result.permission_grants)
					? result.permission_grants
					: [];
				cache.projectGrants.set(project.id, grants);
			}
			if (!grants.includes("workitem:view"))
				return incomplete(
					`${unconfirmed}: no unconditional workitem:view in project ${project.identifier}`,
				);
		}
		const rows = await transport.listAll<PlaneWorkItem>(`${root}work-items/`, {
			parent_id: parent,
			archived: true,
			is_draft: false,
			expand: "state",
			fields: "id,identifier,state_id,project_id,archived_at,is_draft",
		});
		const children: SourceIssue[] = [];
		for (const row of rows) {
			const project = projects.get(row.project_id);
			if (!project)
				return incomplete(
					`${unconfirmed}: sub-issue in unknown project ${row.project_id}`,
				);
			if (!project.archived_at && !row.archived_at && !row.is_draft)
				children.push(map(row));
		}
		return { complete: true, children };
	} catch (error) {
		return incomplete(
			`could not list all sub-issues: ${classify(error).message}`,
		);
	}
}
