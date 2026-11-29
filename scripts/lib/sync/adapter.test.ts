/** The adapter sync's cap on fetched issues (rv1-F005). */
import { afterEach, expect, spyOn, test } from "bun:test";
import type { SourceIssue } from "../adapters/types.js";
import { MAX_FETCHED_ISSUES } from "../linear-paging.js";
import { capFetched, FETCH_LIMIT } from "./adapter.js";

const issues = (n: number): SourceIssue[] =>
	Array.from({ length: n }, (_, i) => ({
		id: `X-${i + 1}`,
		sourceId: String(i + 1),
		title: "t",
		status: "Open",
		statusId: "open",
		assignees: [],
		priority: 0,
		labels: [],
	}));

const warn = spyOn(console, "warn").mockImplementation(() => {});
afterEach(() => warn.mockClear());

test("the sync asks for one issue past the cap, so it can tell that more matched", () => {
	expect(FETCH_LIMIT).toBe(MAX_FETCHED_ISSUES + 1);
});

test("more than the cap: it warns as Linear's sync does and keeps the cap", () => {
	const kept = capFetched(issues(MAX_FETCHED_ISSUES + 1));
	expect(kept.length).toBe(MAX_FETCHED_ISSUES);
	expect(warn).toHaveBeenCalledWith(
		`\nWarning: stopped at ${MAX_FETCHED_ISSUES} issues; more matched the filter.`,
	);
});

test("at or under the cap: no warning, nothing dropped", () => {
	expect(capFetched(issues(MAX_FETCHED_ISSUES)).length).toBe(
		MAX_FETCHED_ISSUES,
	);
	expect(warn).not.toHaveBeenCalled();
});
