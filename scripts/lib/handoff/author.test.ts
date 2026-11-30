import { expect, test } from "bun:test";
import type { Config } from "../../utils.js";
import { commentAuthor } from "./author.js";
import { handoffBody, trustedHandoffs } from "./block.js";

const body = handoffBody({
	ticket: "MP-1",
	by: "me@example.com",
	at: "2026-11-30T10:00:00+08:00",
	branch: "b",
	head: "a".repeat(40),
	tests: [],
	blockers: [],
	next: "merge",
});
const at = "2026-11-30T00:00:00Z";

test("a comment named by author id is its configured user's owner identity", () => {
	const config = {
		teams: {},
		users: { me: { id: "u1", email: "me@example.com", displayName: "Me" } },
	} as unknown as Config;
	const authorOf = commentAuthor(config);
	expect(
		authorOf({ id: "1", body, createdAt: at, user: "Me", authorId: "u1" }),
	).toBe("me@example.com");
	expect(
		authorOf({ id: "2", body, createdAt: at, user: "Me", authorId: "u9" }),
	).toBeUndefined();
	const kept = trustedHandoffs(
		[
			{ id: "1", body, createdAt: at, user: "Me", authorId: "u1" },
			{ id: "2", body, createdAt: at, user: "me@example.com", authorId: "u9" },
		],
		authorOf,
	);
	expect(kept.length).toBe(1);
});

test("a forge comment's author is its login", () => {
	const config = {
		source: { type: "github", github: { repo: "o/r" } },
		teams: {},
		users: { me: { id: "1", email: "", login: "octo", displayName: "O" } },
	} as unknown as Config;
	expect(
		commentAuthor(config)({ id: "1", body, createdAt: at, user: "octo" }),
	).toBe("octo");
});
