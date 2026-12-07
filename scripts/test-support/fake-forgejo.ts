export const FIXTURE_TOKEN = "synthetic-token";

interface Actor {
	id: number;
	login: string;
	full_name?: string;
}
interface Comment {
	id: number;
	body: string;
	created_at: string;
	issue_url: string;
	user: Actor;
}
export interface Fixture {
	calls: { method: string; endpoint: string; body?: unknown }[];
	labels: { id: number; name: string }[];
	assignees?: Actor[];
	comments: Comment[];
	prSha: string;
	actor?: string;
	actorId?: number;
	secondPage?: Comment[];
	offTarget?: boolean;
	offTargetLink?: string;
	wrongPostAuthor?: boolean;
	dropAssignment?: boolean;
	advanceAfter?: "label" | "assignment";
	advanceAssignees?: Actor[];
	unconfirmedAssignee?: Actor;
	issueState?: string;
	httpStatus?: number;
	redirectTo?: string;
	issueWireBody?: string;
	commentWireStatus?: number;
}

export async function answerForgejo(
	request: Request,
	state: Fixture,
): Promise<Response> {
	const url = new URL(request.url);
	const { method } = request;
	const apiRoot = "/api/v1/";
	const endpoint = url.pathname.slice(apiRoot.length) + url.search;
	const bodyText = await request.text();
	const body = bodyText ? JSON.parse(bodyText) : undefined;
	state.calls.push({ method, endpoint, body });
	const answer = (status: number, value?: unknown, headers?: HeadersInit) =>
		value === undefined
			? new Response(null, { status, headers })
			: Response.json(value, { status, headers });
	if (!url.pathname.startsWith(apiRoot)) return answer(404);
	if (
		request.headers.get("authorization") !== `token ${FIXTURE_TOKEN}` ||
		[...request.headers].some(
			([key, value]) =>
				key !== "authorization" &&
				(value.includes(FIXTURE_TOKEN) || value.includes("not-forwarded")),
		) ||
		request.url.includes(FIXTURE_TOKEN) ||
		(bodyText && request.headers.get("content-type") !== "application/json")
	)
		return answer(401, { secret: FIXTURE_TOKEN });
	if (state.redirectTo)
		return answer(
			307,
			{ secret: FIXTURE_TOKEN },
			{ Location: state.redirectTo },
		);
	if (state.httpStatus)
		return answer(state.httpStatus, { secret: FIXTURE_TOKEN });

	const issuePath = "repos/team/app/issues/7";
	const issue = () => ({
		id: 90,
		number: 7,
		title: "Standalone ticket",
		body: "Ticket details",
		state: state.issueState ?? "open",
		html_url: `${url.origin}/${state.offTarget ? "other" : "team"}/app/issues/7`,
		repository: {
			id: 12,
			full_name: `${state.offTarget ? "other" : "team"}/app`,
		},
		pull_request: null,
		labels: state.labels,
		assignees: state.assignees,
	});
	const label = { id: 17, name: "doing", exclusive: false };
	const actorId = (login: string) =>
		login === "alice" ? 71 : login === "bob" ? 91 : 89;
	const actor = {
		login: state.actor ?? "alice",
		id: state.actorId ?? 71,
		full_name: "alice",
	};
	if (method === "GET" && endpoint === "user") return answer(200, actor);
	if (method === "GET" && endpoint === issuePath)
		return state.issueWireBody === undefined
			? answer(200, issue())
			: new Response(state.issueWireBody);
	if (
		method === "GET" &&
		endpoint === `${issuePath}/comments?limit=50&page=1`
	) {
		if (state.secondPage)
			return answer(200, state.comments, {
				// The client should validate this metadata but use its own query order.
				Link: `<${url.origin}/api/v1/${issuePath}/comments?page=2&limit=50>; rel="next"`,
				"X-Total-Count": String(
					state.comments.length + state.secondPage.length,
				),
			});
		return answer(
			200,
			state.comments,
			state.offTargetLink ? { Link: state.offTargetLink } : undefined,
		);
	}
	if (
		method === "GET" &&
		endpoint === `${issuePath}/comments?limit=50&page=2` &&
		state.secondPage
	)
		return answer(200, state.secondPage);
	if (method === "GET" && endpoint === "repos/team/app/labels?limit=50&page=1")
		return answer(200, [label]);
	if (method === "GET" && endpoint === "repos/team/app/pulls/4")
		return answer(200, {
			number: 4,
			state: "open",
			merged: false,
			base: { repo_id: 12, repo: { id: 12, full_name: "team/app" } },
			head: {
				repo_id: 12,
				repo: { id: 12, full_name: "team/app" },
				ref: "feat/x",
				sha: state.prSha,
			},
		});
	if (method === "POST" && endpoint === `${issuePath}/labels`) {
		if (JSON.stringify(body) !== JSON.stringify({ labels: [17] }))
			return answer(422);
		state.labels.push(label);
		const confirmed = [...state.labels];
		if (state.advanceAfter === "label")
			state.labels.push({ id: 82, name: "review" });
		return answer(200, confirmed);
	}
	if (method === "DELETE" && endpoint === `${issuePath}/labels/17`) {
		state.labels = state.labels.filter((item) => item.id !== 17);
		return answer(204);
	}
	if (method === "PATCH" && endpoint === issuePath) {
		if (!state.dropAssignment)
			state.assignees = (body.assignees as string[]).map((login) => ({
				login,
				id: actorId(login),
			}));
		const confirmed = issue();
		if (state.unconfirmedAssignee) {
			state.assignees = [...(state.assignees ?? []), state.unconfirmedAssignee];
			delete state.unconfirmedAssignee;
		}
		if (
			state.advanceAfter === "assignment" &&
			body.assignees.includes("alice")
		) {
			state.issueState = "closed";
			state.labels = [...state.labels, { id: 82, name: "human-added" }];
			if (state.advanceAssignees)
				state.assignees = [
					{ id: 71, login: "alice" },
					...state.advanceAssignees,
				];
		}
		return answer(201, confirmed);
	}
	if (method === "POST" && endpoint === `${issuePath}/comments`) {
		const comment = {
			id: 200 + state.comments.length,
			body: body.body,
			created_at: "2026-01-01T00:00:00Z",
			issue_url: issue().html_url,
			user: state.wrongPostAuthor ? { ...actor, id: 100 } : actor,
		};
		state.comments.push(comment);
		return answer(state.commentWireStatus ?? 201, comment);
	}
	return answer(404);
}
