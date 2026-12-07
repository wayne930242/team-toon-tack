#!/usr/bin/env bun
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const fixture = path.join(process.cwd(), "forgejo-fixture.json");
const state = JSON.parse(readFileSync(fixture, "utf8"));
const args = process.argv.slice(2);
const method = args[8];
const endpoint = args.at(-1);
const write = method !== "GET";
const body = args.includes("--input")
	? JSON.parse(readFileSync(0, "utf8"))
	: undefined;
state.calls.push({ method, endpoint, body });
function answer(
	status: number,
	value?: unknown,
	code = status >= 400 ? 1 : 0,
	headers = "",
): never {
	writeFileSync(fixture, JSON.stringify(state));
	process.stdout.write(
		`HTTP/1.1 ${status} fixture\r\n${headers}\r\n${value === undefined ? "" : JSON.stringify(value)}`,
	);
	process.exit(code);
}
const prefix = [
	"--forge-type",
	"forgejo",
	"--host",
	"http://127.0.0.1:7311",
	"--repo",
	"team/app",
	"api",
	"--method",
	method,
	"--include",
	"--no-redirect",
];
if (
	JSON.stringify(args) !==
	JSON.stringify([
		...prefix,
		...(body === undefined ? [] : ["--input", "-"]),
		endpoint,
	])
)
	answer(520);
if (
	process.env.FORGE_TOKEN !== "synthetic-token" ||
	process.env.FORGE_TOKEN_127_0_0_1 ||
	process.env.GITHUB_TOKEN
)
	answer(401, { secret: "synthetic-token" });
if (state.httpStatus)
	answer(state.httpStatus, { secret: "synthetic-token" }, state.httpExit);
if (write && process.env.FORGE_READ_ONLY === "true") answer(403);
const issuePath = "repos/team/app/issues/7";
const issue = () => ({
	id: 90,
	number: 7,
	title: "Standalone ticket",
	body: "Ticket details",
	state: state.issueState ?? "open",
	html_url: `http://127.0.0.1:7311/${state.offTarget ? "other" : "team"}/app/issues/7`,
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
if (method === "GET" && endpoint === "user") answer(200, actor);
if (method === "GET" && endpoint === issuePath) answer(200, issue());
if (method === "GET" && endpoint === `${issuePath}/comments?limit=50&page=1`) {
	if (state.secondPage)
		answer(
			200,
			state.comments,
			0,
			`Link: <http://127.0.0.1:7311/api/v1/${issuePath}/comments?limit=50&page=2>; rel="next"\r\nX-Total-Count: ${state.comments.length + state.secondPage.length}\r\n`,
		);
	answer(200, state.comments, 0, state.offTargetLink ?? "");
}
if (
	method === "GET" &&
	endpoint === `${issuePath}/comments?limit=50&page=2` &&
	state.secondPage
)
	answer(200, state.secondPage);
if (method === "GET" && endpoint === "repos/team/app/labels?limit=50&page=1")
	answer(200, [label]);
if (method === "GET" && endpoint === "repos/team/app/pulls/4")
	answer(200, {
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
	if (JSON.stringify(body) !== JSON.stringify({ labels: [17] })) answer(422);
	state.labels.push(label);
	const confirmed = [...state.labels];
	if (state.advanceAfter === "label")
		state.labels.push({ id: 82, name: "review" });
	answer(200, confirmed);
}
if (method === "DELETE" && endpoint === `${issuePath}/labels/17`) {
	state.labels = state.labels.filter((item: { id: number }) => item.id !== 17);
	answer(204);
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
	if (state.advanceAfter === "assignment" && body.assignees.includes("alice")) {
		state.issueState = "closed";
		state.labels = [...state.labels, { id: 82, name: "human-added" }];
		if (state.advanceAssignees)
			state.assignees = [{ id: 71, login: "alice" }, ...state.advanceAssignees];
	}
	answer(201, confirmed);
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
	answer(201, comment);
}
answer(404);
