import { describe, expect, test } from "bun:test";
import type { StoreInfo } from "@weihung1017/work-store";
import type { Config } from "../../utils.js";
import { cardCreatedAt } from "../adapters/trello-adapter.js";
import { sourceIssueToTask } from "../remote-task.js";
import { closedAs, kindOf as statusType } from "../ticket-state.js";
import {
	factsOfIssue,
	factsOfTask,
	refreshedRemote,
	releasedFacts,
	remoteOf,
	targetOf,
} from "./facts.js";

const config: Config = {
	teams: {},
	users: {},
	statuses: { wip: { name: "Doing", type: "started" } },
	status_transitions: {
		todo: ["Todo", "Ready"],
		in_progress: "In Progress",
		done: "Done",
		testing: "In Review",
	},
};
const info = (
	source: "linear" | "github" | "gitlab" | "trello",
	targets: string[],
) =>
	({
		v: 1,
		root: "/p",
		key: "k",
		remoteKeys: [],
		binding: { source, targets },
		ext: {},
		prefix: "L",
		next: 1,
	}) as StoreInfo;

describe("a ticket's facts for the work store", () => {
	test.each([
		[["someone", "ME"], true],
		[["someone"], false],
		[[], undefined],
	] as const)("records membership among %j", (owners, mine) => {
		const assignees = [...owners];
		const issue = {
			id: "MP-1",
			sourceId: "1",
			title: "t",
			status: "Todo",
			statusId: "s",
			priority: 2,
			labels: [],
			assignees,
		};
		const task = {
			...issue,
			linearId: "1",
			localStatus: "pending" as const,
			assignee: assignees[0],
		};
		const local = { current_user: "u", team: "t" };
		const cfg = {
			...config,
			users: { u: { id: "u", email: "me", displayName: "Me" } },
		};
		for (const facts of [
			factsOfIssue(issue, cfg, local, ["me"]),
			factsOfTask(task, cfg, local),
		]) {
			const cache = remoteOf(info("linear", ["MP"]), facts, 0)?.cache;
			if (mine === undefined) expect(cache).not.toHaveProperty("mine");
			else expect(cache).toHaveProperty("mine", mine);
		}
	});

	test("a Trello read matches board member ids even though the board exposes no email", () => {
		const cfg: Config = {
			...config,
			source: { type: "trello" },
			users: { u: { id: "member-me", email: "", displayName: "Me" } },
		};
		const local = { current_user: "u", team: "t" };
		for (const members of [["other", "member-me"], ["other"], []]) {
			const issue = {
				id: "card",
				sourceId: "1",
				title: "t",
				status: "Todo",
				statusId: "s",
				priority: 2,
				labels: [],
				assignees: [],
				trelloMemberIds: members,
			};
			for (const facts of [
				factsOfIssue(issue, cfg, local, []),
				factsOfTask(sourceIssueToTask(issue, "trello"), cfg, local),
			]) {
				expect(facts.mine).toBe(
					members.length ? members.includes("member-me") : undefined,
				);
				expect(facts.assignee).toBe(
					members.includes("member-me") ? "member-me" : members[0],
				);
			}
		}
	});

	test("a status's kind: the source's word, else the configured statuses, else the transitions", () => {
		expect(statusType("Whatever", config, {}, "canceled")).toBe("canceled");
		expect(statusType("Doing", config, {})).toBe("started");
		expect(statusType("Done", config, {})).toBe("completed");
		expect(statusType("In Review", config, {})).toBe("started");
		expect(statusType("Ready", config, {})).toBe("unstarted");
		expect(statusType("Icebox", config, {})).toBeUndefined();
		expect([
			closedAs("completed"),
			closedAs("canceled"),
			closedAs("duplicate"),
			closedAs("started"),
			closedAs(undefined),
		]).toEqual(["done", "dropped", "dropped", null, null]);
	});

	test("the binding target: a Linear team key (QA teams too), a forge's project, Trello's board", () => {
		expect(targetOf(info("linear", ["MP", "QA"]), { id: "qa-12" })).toBe("QA");
		expect(targetOf(info("linear", ["MP"]), { id: "ENG-1" })).toBeUndefined();
		expect(
			targetOf(info("github", ["o/app"]), {
				id: "APP-1",
				ref: {
					provider: "github",
					host: "github.com",
					project: "o/app",
					number: 1,
				},
			}),
		).toBe("o/app");
		expect(
			targetOf(info("gitlab", ["git.example.com/g/app"]), {
				id: "APP-1",
				ref: {
					provider: "gitlab",
					host: "git.example.com",
					project: "g/app",
					number: 1,
				},
			}),
		).toBe("git.example.com/g/app");
		expect(
			targetOf(info("trello", ["b1", "b2"]), { id: "aB3dE5fG", board: "b2" }),
		).toBe("b2");
		// Outside the binding, or a board unknown among several: no target (P4-F003)
		expect(
			targetOf(info("trello", ["b1", "b2"]), { id: "aB3dE5fG", board: "b9" }),
		).toBeUndefined();
		expect(
			targetOf(info("trello", ["b1", "b2"]), { id: "aB3dE5fG" }),
		).toBeUndefined();
		expect(targetOf(info("trello", ["b1"]), { id: "aB3dE5fG" })).toBe("b1");
		expect(
			targetOf(info("github", ["o/app"]), {
				id: "APP-1",
				ref: {
					provider: "github",
					host: "github.com",
					project: "o/other",
					number: 1,
				},
			}),
		).toBeUndefined();
		expect(
			remoteOf(
				{ ...info("linear", []), binding: undefined },
				{ id: "MP-1", title: "t", status: "Todo" },
				0,
			),
		).toBeUndefined();
	});

	test("a refresh replaces the read's fields, keeps the creation and bind times and unknown keys, and drops a field the read lacks", () => {
		const old = {
			source: "linear" as const,
			target: "MP",
			id: "MP-1",
			created: "2026-01-01T00:00:00.000Z",
			bound: "2026-02-01T00:00:00.000Z",
			extra: 1,
			cache: {
				status: "Todo",
				assignee: "a@x",
				mine: true,
				note: "kept",
				read: "old",
			},
		};
		const fresh = remoteOf(
			info("linear", ["MP"]),
			{
				id: "MP-1",
				title: "T",
				status: "Done",
				type: "completed",
				created: "2026-03-01T00:00:00.000Z",
			},
			Date.parse("2026-12-11T00:00:00.000Z"),
		);
		expect(refreshedRemote(old, fresh as NonNullable<typeof fresh>)).toEqual({
			...old,
			cache: {
				note: "kept",
				title: "T",
				status: "Done",
				type: "completed",
				read: "2026-12-11T00:00:00.000Z",
			},
		});
	});

	test("a Trello card's creation time comes from its id", () => {
		expect(cardCreatedAt("5f0c8e2a0000000000000000")).toBe(
			new Date(0x5f0c8e2a * 1000).toISOString(),
		);
		expect(cardCreatedAt("REAL1234")).toBeUndefined();
	});

	test("after a release that took the label off, the ticket is in the todo status (P4-F004)", () => {
		const base = {
			id: "APP-1",
			title: "t",
			status: "status: in progress",
			type: "started",
			assignee: "me",
			mine: true,
		};
		expect(
			releasedFacts(base, { assignees: [], labelKept: false }, "Open", ["me"]),
		).toEqual({
			...base,
			status: "Open",
			type: "unstarted",
			assignee: undefined,
			mine: undefined,
		});
		expect(
			releasedFacts(base, { assignees: ["bob"], labelKept: true }, "Open", [
				"me",
			]),
		).toEqual({ ...base, assignee: "bob", mine: false });
		expect(
			releasedFacts(
				base,
				{ assignees: ["bob", "alt"], labelKept: true },
				"Open",
				["me", "alt"],
			),
		).toMatchObject({ assignee: "alt", mine: true });
	});
});
