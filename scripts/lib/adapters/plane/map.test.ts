import { expect, test } from "bun:test";
import {
	active,
	ENG,
	eng,
	ME,
	PEER,
	planeComment,
	planeItem,
	planeStates,
	uuid,
} from "../../../test-support/plane-workspace.js";
import {
	activeCycle,
	mapComment,
	mapIssue,
	mapMember,
	statusType,
} from "./map.js";
import { EMPTY_URL_POLICY } from "./urls.js";

test("Plane maps identity, groups and names at the item boundary", () => {
	expect(planeStates(ENG).map(({ group }) => statusType(group))).toEqual([
		"backlog",
		"unstarted",
		"started",
		"started",
		"completed",
		"canceled",
		"triage",
	]);
	const canceled = mapIssue(
		planeItem(1, {
			state_id: eng(5),
			state: {
				...planeStates(ENG)[5],
				name: "Different https://x.test/p?k=INERT",
			},
			labels: [{ id: uuid(300), name: "https://x.test/p?k=INERT" }],
		}),
		{ slug: "test", policy: EMPTY_URL_POLICY, users: new Map() },
	);
	expect(canceled).toMatchObject({
		status: `<unnamed: ${eng(5)}>`,
		statusType: "canceled",
		closed: true,
		labels: [],
	});
	expect(
		mapMember({
			id: uuid(10),
			member_id: ME,
			member: {
				id: ME,
				email: "me@example.test",
				display_name: "Sam https://x.test/path?k=INERT",
			},
		}),
	).toEqual({
		id: ME,
		email: "me@example.test",
		displayName: "Sam https://x.test/",
	});
	for (const fields of [
		{ edited_at: "2026-12-10" },
		{ actor_id: null },
		{ updated_by_id: PEER },
	]) {
		const comment = mapComment(
			planeComment(1, "<p>edited</p>", fields),
			"test",
			EMPTY_URL_POLICY,
		);
		expect(comment.authorUnproven).toBe(true);
		expect(comment.authorId).toBeUndefined();
	}
	expect(
		mapComment(
			planeComment(1, "<p>original</p>", { updated_by_id: ME }),
			"test",
			EMPTY_URL_POLICY,
		).authorId,
	).toBe(ME);
});

test("Plane cycle uses half-open timestamps, timezone dates, and deterministic ties", () => {
	const one = {
		...active(),
		id: "1",
		start_date: "2026-12-10T23:00:00-03:00",
		end_date: "2026-12-12T23:00:00-03:00",
	};
	const later = {
		...one,
		id: "2",
		start_date: "2026-12-11T03:00:00Z",
		end_date: "2026-12-12T10:00:00Z",
	};
	const smaller = { ...later, id: "0" };
	const missing = { ...one, id: "3", end_date: null };
	const rows = [
		missing,
		one,
		{ ...later, id: "4", end_date: "2026-12-12T11:00:00Z" },
		later,
		smaller,
	];
	expect(activeCycle(rows, Date.parse("2026-12-11T01:59:59Z"))).toBeNull();
	expect(activeCycle(rows, Date.parse("2026-12-11T02:00:00Z"))).toMatchObject({
		id: "1",
		startDate: "2026-12-10",
	});
	expect(activeCycle(rows, Date.parse("2026-12-11T03:00:00Z"))?.id).toBe("0");
	expect(activeCycle(rows, Date.parse("2026-12-12T10:00:00Z"))?.id).toBe("4");
	expect(activeCycle(rows, Date.parse("2026-12-13T02:00:00Z"))).toBeNull();
});
