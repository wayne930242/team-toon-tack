import { expect, test } from "bun:test";
import { parsePullInput } from "./pull-ref.js";
import type { ForgeRepo } from "./ticket-ref.js";

const github: ForgeRepo = {
	provider: "github",
	host: "github.com",
	project: "wayne930242/skald",
	key: "SKALD",
};
const gitlab: ForgeRepo = {
	provider: "gitlab",
	host: "gitlab.example.com",
	project: "team/games/skald",
	key: "SKALD",
};

test("a pull or merge request of the workspace's repo, in every form", () => {
	for (const input of [
		"7",
		"#7",
		"wayne930242/skald#7",
		"https://github.com/wayne930242/skald/pull/7",
	]) {
		expect(parsePullInput(input, github)).toEqual({ ok: true, number: 7 });
	}
	for (const input of [
		"!7",
		"team/games/skald!7",
		"https://gitlab.example.com/team/games/skald/-/merge_requests/7",
	]) {
		expect(parsePullInput(input, gitlab)).toEqual({ ok: true, number: 7 });
	}
});

test("an issue, another repo, another host, or no number is refused", () => {
	const reason = (input: string, repo = github) => {
		const parsed = parsePullInput(input, repo);
		return parsed.ok ? "" : parsed.reason;
	};
	expect(reason("https://github.com/wayne930242/skald/issues/7")).toContain(
		"is an issue",
	);
	expect(reason("other/repo#7")).toContain("is in another repo");
	expect(reason("https://example.com/wayne930242/skald/pull/7")).toContain(
		"is not here",
	);
	expect(reason("SKALD-7")).toContain("names no pull request");
});
