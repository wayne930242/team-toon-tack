import { expect, test } from "bun:test";
import type { ClaimRead, ForgeClaimIssue } from "../adapters/forge/claim.js";
import { releaseOnForge } from "./release.js";

const LABEL = "status: in progress";

/** An issue in memory; `between` runs after the release's first write. */
function fakeIssue(
	start: ClaimRead,
	between?: (issue: ClaimRead) => void,
): ForgeClaimIssue & { state: ClaimRead; writes: string[] } {
	const state = {
		...start,
		labels: [...start.labels],
		assignees: [...start.assignees],
	};
	const writes: string[] = [];
	let fired = false;
	const after = () => {
		if (!fired && between) {
			fired = true;
			between(state);
		}
	};
	return {
		state,
		writes,
		read: async () => ({
			...state,
			labels: [...state.labels],
			assignees: [...state.assignees],
		}),
		addLabel: async (name) => {
			writes.push(`+label ${name}`);
			state.labels.push(name);
		},
		removeLabel: async (name) => {
			writes.push(`-label ${name}`);
			state.labels = state.labels.filter((l) => l !== name);
		},
		addAssignee: async (login) => {
			writes.push(`+assignee ${login}`);
			state.assignees.push(login);
		},
		removeAssignee: async (login) => {
			writes.push(`-assignee ${login}`);
			state.assignees = state.assignees.filter((a) => a !== login);
			after();
		},
	};
}

test("a release takes off the releaser and the label, and the re-read shows both gone", async () => {
	const issue = fakeIssue({
		open: true,
		labels: ["bug", LABEL],
		assignees: ["me"],
	});
	const outcome = await releaseOnForge(issue, { label: LABEL, me: "me" });
	expect(outcome).toEqual({
		kind: "released",
		assignees: [],
		labelKept: false,
	});
	expect(issue.state).toEqual({ open: true, labels: ["bug"], assignees: [] });
});

test("H1: a release keeps the other assignees, and the label while anyone is left", async () => {
	const issue = fakeIssue({
		open: true,
		labels: [LABEL],
		assignees: ["me", "octocat"],
	});
	const outcome = await releaseOnForge(issue, { label: LABEL, me: "me" });
	expect(outcome).toEqual({
		kind: "released",
		assignees: ["octocat"],
		labelKept: true,
	});
	expect(issue.writes).toEqual(["-assignee me"]);
});

test("H1: a claimer that came during the release keeps its claim and the label", async () => {
	const issue = fakeIssue(
		{ open: true, labels: [LABEL], assignees: ["me"] },
		(s) => s.assignees.push("other"),
	);
	const outcome = await releaseOnForge(issue, { label: LABEL, me: "me" });
	expect(outcome.kind).toBe("released");
	expect(issue.state.labels).toEqual([LABEL]);
	expect(issue.state.assignees).toEqual(["other"]);
});

test("a release refuses an issue the releaser is not assigned to, writing nothing", async () => {
	const issue = fakeIssue({
		open: true,
		labels: [LABEL],
		assignees: ["octocat"],
	});
	const outcome = await releaseOnForge(issue, { label: LABEL, me: "me" });
	expect(outcome.kind).toBe("refused");
	expect(issue.writes).toEqual([]);
});

test("a release whose assignee write the forge did not keep is refused", async () => {
	const issue = fakeIssue({ open: true, labels: [LABEL], assignees: ["me"] });
	issue.removeAssignee = async () => {};
	const outcome = await releaseOnForge(issue, { label: LABEL, me: "me" });
	expect(outcome).toEqual({
		kind: "refused",
		reason: "the source still lists me as an assignee",
	});
});
