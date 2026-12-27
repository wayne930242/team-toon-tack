/**
 * What the fake forge APIs (forge-mock.ts for GitHub, gitlab-mock.ts for
 * GitLab) share: the state file's shape, users, comments, pages, the
 * failure switches, and the second claimer of MOCK_FORGE_CONTEST. See
 * forge-mock.ts for the switches.
 */

export interface ForgeIssueSeed {
	title?: string;
	dueDate?: string;
	body?: string;
	/** Default open */
	state?: "open" | "closed";
	state_reason?: "completed" | "not_planned" | "duplicate" | "reopened";
	labels?: string[];
	assignees?: string[];
	/** Comment bodies, or a count of generated ones */
	comments?: string[] | number;
	/** Who wrote each comment, by index; a missing entry is the logged-in login */
	commentAuthors?: string[];
	/** The GitHub App slug each comment was posted through, by index */
	commentApps?: (string | null)[];
	/** The number is a pull request */
	pull?: boolean;
	/** A pull request's head branch */
	head?: string;
	/** A pull request whose head branch is in a fork */
	fork?: boolean;
	/** GitLab: the issue type (default issue) */
	kind?: "issue" | "incident" | "task";
	/** The parent issue's number (sub-issues) */
	parent?: number;
	/** MOCK_FORGE_CONTEST already fired on this issue */
	contested?: boolean;
}

export interface ForgeState {
	/** Default github */
	provider?: "github" | "gitlab";
	/** owner/name, or the GitLab project path */
	repo: string;
	/** GitLab: the numeric project id */
	projectId?: number;
	/** GitLab: the namespace's plan (default free) */
	plan?: string;
	/** GitLab: an issue keeps several assignees (default false, as on Free) */
	multiAssignee?: boolean;
	/** The logged-in user */
	login: string;
	/** Assignable users' logins (default: the login) */
	assignable?: string[];
	/** Label names of the repo */
	labels?: string[];
	labelMetadata?: Record<string, { color: string; description: string }>;
	/** Issues and pull requests by number */
	issues: Record<string, ForgeIssueSeed>;
}

export interface ForgeAnswer {
	status: number;
	body: unknown;
}

let ids = 0;
/** A fresh id for a comment or note */
export const nextId = () => ++ids;
export const userOf = (login: string) => ({
	login,
	id: [...login].reduce((sum, c) => sum * 31 + c.charCodeAt(0), 7) % 1e7,
});

export function commentsOf(seed: ForgeIssueSeed): string[] {
	if (typeof seed.comments === "number") {
		return Array.from({ length: seed.comments }, (_, i) => `comment ${i + 1}`);
	}
	return seed.comments ?? [];
}

export function page<T>(items: T[], query: URLSearchParams): T[] {
	const size = Number(query.get("per_page") ?? 30);
	const n = Number(query.get("page") ?? 1);
	return items.slice((n - 1) * size, n * size);
}

export function failures(name: string): Map<string, number> {
	return new Map(
		(process.env[name] ?? "")
			.split(",")
			.filter(Boolean)
			.map((entry) => {
				const at = entry.lastIndexOf(":");
				return [entry.slice(0, at), Number(entry.slice(at + 1))] as [
					string,
					number,
				];
			}),
	);
}

export const notFound = { message: "Not Found" };
export const same = (a: string, b: string) =>
	a.toLowerCase() === b.toLowerCase();

export function repoLabel(state: ForgeState, i: number) {
	return {
		id: 500 + i,
		name: state.labels?.[i],
		color: state.provider === "gitlab" ? "#ededed" : "ededed",
		description: "",
		...state.labelMetadata?.[i],
	};
}

export interface LabelBody {
	name?: string;
	new_name?: string;
	color?: string;
	description?: string;
}
export function writeRepoLabel(
	state: ForgeState,
	method: string,
	rest: string,
	body: LabelBody,
): ForgeAnswer | undefined {
	const gl = state.provider === "gitlab";
	const create = rest === "/labels" && method === "POST";
	if (
		!create &&
		(!rest.startsWith("/labels/") || method !== (gl ? "PUT" : "PATCH"))
	)
		return undefined;
	state.labels ??= [];
	const labels = state.labels;
	const target = decodeURIComponent(rest.slice("/labels/".length));
	const i = create
		? labels.length
		: gl
			? Number(target) - 500
			: labels.indexOf(target);
	if (!create && !labels[i]) return { status: 404, body: notFound };
	const name = create
		? body.name
		: ((gl ? body.new_name : body.name) ?? labels[i]);
	if (
		!name ||
		labels.some((n, j) => j !== i && same(n, name)) ||
		(create && !body.color)
	)
		return { status: 422, body: { message: "Invalid label" } };
	const previous = repoLabel(state, i);
	labels[i] = name;
	state.labelMetadata ??= {};
	state.labelMetadata[i] = {
		color: body.color ?? previous.color,
		description: body.description ?? previous.description,
	};
	return { status: create ? 201 : 200, body: repoLabel(state, i) };
}

/** The second claimer of MOCK_FORGE_CONTEST, once per issue. */
export function contest(number: string, seed: ForgeIssueSeed): void {
	const [target, login] = (process.env.MOCK_FORGE_CONTEST ?? "").split(":");
	if (target !== number || !login || seed.contested) return;
	seed.contested = true;
	const assignees = seed.assignees ?? [];
	if (!assignees.some((a) => same(a, login)))
		seed.assignees = [...assignees, login];
}

/** Only the repo's assignable users are kept; others are dropped silently. */
export function assignableOf(state: ForgeState, logins: string[]): string[] {
	const assignable = state.assignable ?? [state.login];
	return logins.filter((login) => assignable.some((a) => same(a, login)));
}
