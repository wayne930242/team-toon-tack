import { expect, test } from "bun:test";
import { githubSearchQuery } from "./github-search.js";

const base = { project: "o/r", state: "all" as const };

test("the query stays in the repo, on issues, in title and body", () => {
	expect(githubSearchQuery({ ...base, text: "map marker" })).toBe(
		"map marker repo:o/r is:issue in:title,body",
	);
});

test("filters become qualifiers", () => {
	expect(
		githubSearchQuery({
			...base,
			text: "x",
			state: "closed",
			assignee: "octocat",
			labels: ["status: in progress"],
		}),
	).toBe(
		'x repo:o/r is:issue in:title,body state:closed assignee:octocat label:"status: in progress"',
	);
	expect(githubSearchQuery({ ...base, text: "x", unassigned: true })).toBe(
		"x repo:o/r is:issue in:title,body no:assignee",
	);
});

test("qualifiers and operators in the text are searched as text, never obeyed", () => {
	expect(
		githubSearchQuery({ ...base, text: 'repo:other/x a OR b -c say "hi yo"' }),
	).toBe(
		'"repo:other/x" a "OR" b "-c" say "hi" "yo" repo:o/r is:issue in:title,body',
	);
	expect(githubSearchQuery({ ...base, text: "地圖 標記" })).toBe(
		"地圖 標記 repo:o/r is:issue in:title,body",
	);
});
