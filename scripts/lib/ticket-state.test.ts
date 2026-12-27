/**
 * Every source's statuses through each rule of ticket-state.ts, side by
 * side: a sync, a claim, a completion and the work store may read one
 * status differently, and each difference is a row here.
 */
import { describe, expect, test } from "bun:test";
import type { Config, LocalConfig } from "../utils.js";
import {
	claimStatusOf,
	getStatusTransitions,
	isClosedStatus,
	isDoneStatus,
	isMine,
	kindOf,
	localStatusOf,
	memberIdsOf,
	writesSource,
} from "./ticket-state.js";

const config = {
	teams: {},
	users: {
		me: { id: "m1", email: "me@example.com", displayName: "Me" },
		ghost: { id: "", email: "", displayName: "Ghost" },
	},
	status_transitions: {
		todo: ["Todo", "Ready"],
		in_progress: "In Progress",
		done: "Done",
		testing: "Testing",
		blocked: "Blocked",
	},
} as Config;
const local = {
	team: "dev",
	current_user: "me",
	dev_testing_status: "Dev Testing",
} as LocalConfig;

/** source, status, type; then closed, done, local status, claim's (= the same) */
const TABLE = [
	["linear", "Backlog", "backlog", false, false, "pending", "="],
	["linear", "Todo", "unstarted", false, false, "pending", "="],
	["linear", "In Progress", "started", false, false, "in-progress", "="],
	// A claim sees a started state the transitions do not name as taken
	["linear", "Designing", "started", false, false, "pending", "in-progress"],
	["linear", "Testing", "started", false, false, "in-review", "="],
	["linear", "Dev Testing", "started", false, false, "in-review", "="],
	["linear", "Blocked", "started", false, false, "blocked", "="],
	["linear", "Done", "completed", true, true, "completed", "="],
	["linear", "Released", "completed", true, true, "completed", "="],
	// A team may name a completed state its testing status
	["linear", "Testing", "completed", true, true, "completed", "in-review"],
	// ... or a started one its done status: completed here, open at Linear
	["linear", "Done", "started", false, true, "completed", "="],
	["linear", "Canceled", "canceled", true, false, "pending", "completed"],
	["linear", "Duplicate", "duplicate", true, false, "pending", "completed"],
	["github", "Closed", "completed", true, true, "completed", "="],
	["github", "Not planned", "canceled", true, false, "pending", "completed"],
	["gitlab", "Open", "unstarted", false, false, "pending", "="],
	// Trello types no list: the name decides
	["trello", "Done", undefined, true, true, "completed", "="],
	["trello", "In Progress", undefined, false, false, "in-progress", "="],
	["trello", "Doing", undefined, false, false, "pending", "="],
] as const;

describe("a source status", () => {
	test.each(
		TABLE,
	)("%s %s (%s): closed %p, done %p, local %s, to a claim %s", (_source, status, type, closed, done, synced, claimed) => {
		const t = getStatusTransitions(config);
		expect({
			closed: isClosedStatus(status, type, t.done),
			done: isDoneStatus(status, type, t.done),
			synced: localStatusOf(status, type, t, local),
			claimed: claimStatusOf(status, type, t, local),
		}).toEqual({
			closed,
			done,
			synced,
			claimed: claimed === "=" ? synced : claimed,
		});
	});

	test.each([
		["Done", undefined, "completed"],
		["In Progress", undefined, "started"],
		["Dev Testing", undefined, "started"],
		["Ready", undefined, "unstarted"],
		["Doing", undefined, undefined],
		["Done", "canceled", "canceled"],
	])("the kind of %s, given %p, is %p", (status, given, kind) => {
		expect(kindOf(status, config, local, given)).toBe(kind);
	});
});

test("the ticket is mine by owner identity, or by member id where the ticket carries them", () => {
	const identities = ["Me@example.com"];
	const memberIds = memberIdsOf(config, ["me", "ghost", "nobody"]);
	expect(memberIds).toEqual(["m1"]);
	const me = { identities, memberIds };
	expect(isMine({ assignee: "me@example.com" }, me)).toBe(true);
	expect(
		isMine({ assignee: "a", assignees: ["a", "ME@example.com"] }, me),
	).toBe(true);
	expect(isMine({ assignee: "a" }, me)).toBe(false);
	expect(isMine({}, me)).toBe(false);
	expect(isMine({ trelloMemberIds: ["m2", "m1"] }, me)).toBe(true);
	const others = { assignee: "me@example.com", trelloMemberIds: ["m2"] };
	expect(isMine(others, me)).toBe(false);
	// Without member ids the identity decides
	expect(isMine(others, { identities })).toBe(true);
});

test("a workspace writes the source unless status_source says local", () => {
	expect(writesSource({})).toBe(true);
	expect(writesSource({ status_source: "remote" })).toBe(true);
	expect(writesSource({ status_source: "local" })).toBe(false);
});
