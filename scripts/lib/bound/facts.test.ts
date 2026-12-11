import { describe, expect, test } from "bun:test";
import type { StoreInfo } from "@weihung1017/work-store";
import type { Config } from "../../utils.js";
import { cardCreatedAt } from "../adapters/trello-adapter.js";
import {
	closedAs,
	refreshedRemote,
	releasedFacts,
	remoteOf,
	statusType,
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
			closedAs("started"),
		]).toEqual(["done", "dropped", null]);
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
			cache: { status: "Todo", assignee: "a@x", note: "kept", read: "old" },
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
		};
		expect(
			releasedFacts(base, { assignees: [], labelKept: false }, "Open"),
		).toEqual({
			...base,
			status: "Open",
			type: "unstarted",
			assignee: undefined,
		});
		expect(
			releasedFacts(base, { assignees: ["bob"], labelKept: true }, "Open"),
		).toEqual({ ...base, assignee: "bob" });
	});
});
