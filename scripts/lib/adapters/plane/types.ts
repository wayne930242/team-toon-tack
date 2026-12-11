export type PlaneGroup =
	| "backlog"
	| "unstarted"
	| "started"
	| "completed"
	| "cancelled"
	| "triage";
export type PlanePriority = "none" | "urgent" | "high" | "medium" | "low";

export interface PlaneUser {
	id: string;
	email?: string | null;
	display_name?: string | null;
	first_name?: string;
	last_name?: string;
}

export interface PlaneMember {
	id: string;
	member_id: string;
	member?: PlaneUser;
	email?: string | null;
	display_name?: string | null;
}

export interface PlaneProject {
	id: string;
	identifier: string;
	name: string;
	archived_at?: string | null;
	cycle_view?: boolean;
}

export interface PlaneState {
	id: string;
	name: string;
	group: PlaneGroup;
	sequence: number;
}

export interface PlaneLabel {
	id: string;
	name: string;
	color?: string;
}

export interface PlaneCycle {
	id: string;
	name: string;
	start_date?: string | null;
	end_date?: string | null;
}

export interface PlaneParent {
	id: string;
	sequence_id: number;
}

export interface PlaneWorkItem {
	id: string;
	identifier?: string;
	sequence_id: number;
	project_id: string;
	name: string;
	description_html?: string | null;
	state_id: string;
	state?: PlaneState;
	assignee_ids?: string[];
	assignees?: PlaneUser[];
	labels?: PlaneLabel[];
	label_ids?: string[];
	created_by_id?: string;
	priority?: PlanePriority;
	parent_id?: string | null;
	parent?: PlaneParent | null;
	archived_at?: string | null;
	is_draft?: boolean;
	estimate_point?: { value: string } | null;
}

export interface PlaneComment {
	id: string;
	comment_html?: string;
	created_at: string;
	actor_id?: string | null;
	actor?: PlaneUser;
	edited_at?: string | null;
	updated_by_id?: string | null;
	hidden_at?: string | null;
}

export interface PlaneAttachment {
	id: string;
	name?: string;
	attributes?: { name?: string; type?: string };
}

export interface PlaneRelationDefinition {
	id: string;
	outward: string;
	is_active: boolean;
}
