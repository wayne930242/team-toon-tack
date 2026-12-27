/**
 * A fake GitLab REST API (v4) over the forge mock's state file, for the
 * GitLab adapter's tests and the fake `glab` (test-support/bin/glab).
 * forge-mock.ts sends it every request of a state with provider "gitlab"
 * and documents the shared switches (MOCK_FORGE_FAIL_ISSUE, _FAIL_ALL,
 * _FAIL_REPO, _FAIL_WRITE, _CONTEST, _UNLABEL). Write routes here: create,
 * issue (a PUT of other fields), labels (add_labels), unlabel
 * (remove_labels), assignees (assignee_ids), comments (notes).
 * MOCK_GITLAB_SCOPE=read_api answers every write 403 insufficient_scope,
 * as GitLab does for a token without the api scope.
 *
 * As GitLab does: issues are numbered by IID (the id is another number),
 * the project is named by its URL-encoded path or its id, `assignee_ids`
 * replaces the assignees and keeps only the first on a single-assignee
 * plan (state.multiAssignee false), a non-member is dropped silently, a
 * label the project lacks is created on an add, notes include system notes,
 * and a closed issue has no close reason.
 */
import {
	assignableOf,
	commentsOf,
	contest,
	type ForgeAnswer,
	type ForgeIssueSeed,
	type ForgeState,
	failures,
	type LabelBody,
	nextId,
	page,
	repoLabel,
	same,
	writeRepoLabel,
} from "./forge-mock-common.js";

const HOST = "gitlab.com";
const iidOffset = 9000;
const projectNotFound = { message: "404 Project Not Found" };
const issueNotFound = { message: "404 Issue Not Found" };

const userOf = (login: string) => ({
	id: [...login].reduce((sum, c) => sum * 31 + c.charCodeAt(0), 7) % 1e7,
	username: login,
	name: login,
});

function issueNode(state: ForgeState, iid: string, seed: ForgeIssueSeed) {
	const kind = seed.kind ?? "issue";
	return {
		id: iidOffset + Number(iid),
		iid: Number(iid),
		project_id: state.projectId ?? 4242,
		title: seed.title ?? `Issue ${iid}`,
		description: seed.body ?? null,
		due_date: seed.dueDate ?? null,
		state: seed.state === "closed" ? "closed" : "opened",
		labels: seed.labels ?? [],
		assignees: (seed.assignees ?? []).map(userOf),
		assignee: seed.assignees?.[0] ? userOf(seed.assignees[0]) : null,
		web_url: `https://${HOST}/${state.repo}/-/issues/${iid}`,
		issue_type: kind,
		type: kind.toUpperCase(),
	};
}

function addLabels(state: ForgeState, seed: ForgeIssueSeed, names: string[]) {
	for (const name of names) {
		if (!(state.labels ?? []).some((l) => same(l, name))) {
			state.labels = [...(state.labels ?? []), name];
		}
		const labels = seed.labels ?? [];
		if (!labels.some((l) => same(l, name))) seed.labels = [...labels, name];
	}
}

const split = (value: unknown): string[] =>
	typeof value === "string"
		? value
				.split(",")
				.map((v) => v.trim())
				.filter(Boolean)
		: Array.isArray(value)
			? value.map(String)
			: [];

/** The logins of `ids`, members only, one on a single-assignee plan. */
function assigneesOf(state: ForgeState, ids: unknown): string[] {
	const wanted = (Array.isArray(ids) ? ids : [ids]).map(Number);
	const everyone = [...(state.assignable ?? [state.login]), state.login];
	const logins = wanted
		.filter((id) => id !== 0)
		.map((id) => everyone.find((login) => userOf(login).id === id))
		.filter((login): login is string => !!login);
	const kept = assignableOf(state, [...new Set(logins)]);
	return state.multiAssignee ? kept : kept.slice(0, 1);
}

interface WriteBody extends LabelBody {
	title?: string;
	description?: string;
	labels?: string | string[];
	add_labels?: string | string[];
	remove_labels?: string | string[];
	assignee_ids?: number[] | number;
	state_event?: "close" | "reopen";
	body?: string;
	issue_type?: string;
}

/** The mock's route of a write, for MOCK_FORGE_FAIL_WRITE. */
function routeOf(rest: string, body: WriteBody): string | undefined {
	if (rest === "/issues") return "create";
	if (/^\/issues\/\d+\/notes$/.test(rest)) return "comments";
	if (!/^\/issues\/\d+$/.test(rest)) return undefined;
	if (body.add_labels !== undefined) return "labels";
	if (body.remove_labels !== undefined) return "unlabel";
	if (body.assignee_ids !== undefined) return "assignees";
	return "issue";
}

function update(
	state: ForgeState,
	iid: string,
	seed: ForgeIssueSeed,
	body: WriteBody,
): ForgeAnswer {
	if (body.title !== undefined) seed.title = body.title;
	if (body.description !== undefined) seed.body = body.description;
	if (body.labels !== undefined) {
		seed.labels = [];
		addLabels(state, seed, split(body.labels));
	}
	if (body.add_labels !== undefined) {
		addLabels(state, seed, split(body.add_labels));
		contest(iid, seed);
	}
	if (body.remove_labels !== undefined) {
		const drop = split(body.remove_labels);
		seed.labels = (seed.labels ?? []).filter(
			(l) => !drop.some((d) => same(d, l)),
		);
	}
	if (body.assignee_ids !== undefined) {
		seed.assignees = assigneesOf(state, body.assignee_ids);
		contest(iid, seed);
		if (process.env.MOCK_FORGE_UNLABEL === iid) seed.labels = [];
	}
	if (body.state_event === "close") seed.state = "closed";
	if (body.state_event === "reopen") seed.state = "open";
	return { status: 200, body: issueNode(state, iid, seed) };
}

function answerWrite(
	state: ForgeState,
	method: string,
	rest: string,
	body: WriteBody,
): ForgeAnswer {
	if (process.env.MOCK_GITLAB_SCOPE === "read_api") {
		return {
			status: 403,
			body: {
				error: "insufficient_scope",
				error_description:
					"The request requires higher privileges than provided by the access token.",
				scope: "api",
			},
		};
	}
	const route = routeOf(rest, body);
	const failed = route && failures("MOCK_FORGE_FAIL_WRITE").get(route);
	if (failed) return { status: failed, body: { message: "Mock failure" } };
	const label = writeRepoLabel(state, method, rest, body);
	if (label) return label;
	if (rest === "/issues" && method === "POST") {
		const iid = String(
			Math.max(0, ...Object.keys(state.issues).map(Number)) + 1,
		);
		const seed: ForgeIssueSeed = {
			title: body.title,
			...(body.description !== undefined ? { body: body.description } : {}),
			assignees:
				body.assignee_ids !== undefined
					? assigneesOf(state, body.assignee_ids)
					: [],
		};
		state.issues[iid] = seed;
		addLabels(state, seed, split(body.labels));
		return { status: 201, body: issueNode(state, iid, seed) };
	}
	const mergeRequest = /^\/merge_requests\/(\d+)$/.exec(rest);
	if (mergeRequest && method === "PUT") {
		const pull = state.issues[mergeRequest[1]];
		if (!pull?.pull) return { status: 404, body: { message: "404 Not Found" } };
		pull.body = String(body.description ?? "");
		return {
			status: 200,
			body: { iid: Number(mergeRequest[1]), description: pull.body },
		};
	}
	const issuePath = /^\/issues\/(\d+)(\/notes)?$/.exec(rest);
	const seed = issuePath && state.issues[issuePath[1]];
	if (!issuePath || !seed) return { status: 404, body: issueNotFound };
	const [, iid, notes] = issuePath;
	if (notes && method === "POST") {
		seed.comments = [...commentsOf(seed), body.body ?? ""];
		return {
			status: 201,
			body: { id: nextId(), body: body.body, author: userOf(state.login) },
		};
	}
	if (!notes && method === "PUT") return update(state, iid, seed, body);
	return { status: 405, body: { message: "405 Method Not Allowed" } };
}

function answerRead(
	state: ForgeState,
	rest: string,
	query: URLSearchParams,
): ForgeAnswer {
	if (rest === "/users") {
		const search = (query.get("search") ?? "").toLowerCase();
		const logins = (state.assignable ?? [state.login]).filter((login) =>
			login.toLowerCase().includes(search),
		);
		return { status: 200, body: page(logins.map(userOf), query) };
	}
	if (rest === "/labels") {
		const labels = (state.labels ?? []).map((_, i) => repoLabel(state, i));
		return { status: 200, body: page(labels, query) };
	}
	if (rest === "/issues") {
		const wanted = query.get("state") ?? "all";
		const type = query.get("issue_type");
		const assignee = query.get("assignee_username");
		const unassigned = query.get("assignee_id") === "None";
		const labels = split(query.get("labels"));
		const search = (query.get("search") ?? "").toLowerCase();
		const all = Object.entries(state.issues)
			.sort(([a], [b]) => Number(b) - Number(a))
			.filter(([, seed]) => {
				const open = (seed.state ?? "open") === "open";
				if (wanted === "opened" && !open) return false;
				if (wanted === "closed" && open) return false;
				if (type && (seed.kind ?? "issue") !== type) return false;
				if (unassigned && seed.assignees?.length) return false;
				if (!labels.every((l) => (seed.labels ?? []).some((n) => same(n, l))))
					return false;
				const text = `${seed.title ?? ""}\n${seed.body ?? ""}`.toLowerCase();
				if (!text.includes(search)) return false;
				return (
					!assignee || (seed.assignees ?? []).some((a) => same(a, assignee))
				);
			})
			.map(([iid, seed]) => issueNode(state, iid, seed));
		return { status: 200, body: page(all, query) };
	}
	const mergeRequest = /^\/merge_requests\/(\d+)$/.exec(rest);
	if (mergeRequest) {
		const seed = state.issues[mergeRequest[1]];
		if (!seed?.pull) return { status: 404, body: { message: "404 Not Found" } };
		return {
			status: 200,
			body: {
				iid: Number(mergeRequest[1]),
				description: seed.body ?? null,
				state: (seed.state ?? "open") === "open" ? "opened" : "closed",
				source_branch: seed.head ?? "",
				source_project_id: seed.fork ? 999 : state.projectId,
				target_project_id: state.projectId,
			},
		};
	}
	const issuePath = /^\/issues\/(\d+)(\/notes)?$/.exec(rest);
	if (!issuePath) return { status: 404, body: { message: "404 Not Found" } };
	const [, iid, notes] = issuePath;
	const failed = failures("MOCK_FORGE_FAIL_ISSUE").get(iid);
	if (failed) return { status: failed, body: { message: "Mock failure" } };
	const seed = state.issues[iid];
	if (!seed) return { status: 404, body: issueNotFound };
	if (!notes) return { status: 200, body: issueNode(state, iid, seed) };
	// A system note ("added ~label") sits among the comments, as at GitLab
	const list = [
		{ text: "changed the description", system: true },
		...commentsOf(seed).map((text) => ({ text, system: false })),
	].map(({ text, system }) => ({
		id: nextId(),
		body: text,
		system,
		created_at: "2026-11-30T00:00:00Z",
		author: userOf(state.login),
	}));
	return { status: 200, body: page(list, query) };
}

/** Answer one GitLab REST request against `state`; a write changes it. */
export function answerGitLab(
	state: ForgeState,
	method: string,
	rawPath: string,
	body?: unknown,
): ForgeAnswer {
	const url = new URL(
		rawPath.replace(/^\/?(?:api\/v4\/)?/, "/"),
		`https://${HOST}`,
	);
	const path = url.pathname;
	const query = url.searchParams;
	if (process.env.MOCK_FORGE_FAIL_ALL) {
		return {
			status: Number(process.env.MOCK_FORGE_FAIL_ALL),
			body: { message: "Mock failure" },
		};
	}
	if (path === "/user") {
		return { status: 200, body: userOf(state.login) };
	}
	const namespace = /^\/namespaces\/(\d+)$/.exec(path);
	if (namespace) {
		return {
			status: 200,
			body: { id: Number(namespace[1]), plan: state.plan ?? "free" },
		};
	}
	const project = /^\/projects\/([^/]+)(\/.*)?$/.exec(path);
	if (!project) return { status: 404, body: { message: "404 Not Found" } };
	const id = decodeURIComponent(project[1]);
	const projectId = state.projectId ?? 4242;
	if (!same(id, state.repo) && id !== String(projectId)) {
		return { status: 404, body: projectNotFound };
	}
	const rest = project[2] ?? "";
	if (rest === "") {
		if (process.env.MOCK_FORGE_FAIL_REPO) {
			return {
				status: Number(process.env.MOCK_FORGE_FAIL_REPO),
				body: projectNotFound,
			};
		}
		const parts = state.repo.split("/");
		return {
			status: 200,
			body: {
				id: projectId,
				name: parts[parts.length - 1],
				path_with_namespace: state.repo,
				namespace: {
					id: 77,
					full_path: parts.slice(0, -1).join("/"),
					kind: parts.length > 2 ? "group" : "user",
				},
			},
		};
	}
	if (method !== "GET") {
		return answerWrite(state, method, rest, (body ?? {}) as WriteBody);
	}
	return answerRead(state, rest, query);
}
