/**
 * One classifier (lib/machine classify): a write that fails on any adapter
 * carries the same code for the same HTTP status or connection error,
 * whichever transport carried it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import type { ErrorCode } from "../machine/index.js";
import { TokenTransport } from "./forge/token-transport.js";
import type { ForgeTransport } from "./forge/transport.js";
import { GitHubAdapter } from "./github-adapter.js";
import { GitLabAdapter } from "./gitlab-adapter.js";
import { LinearAdapter } from "./linear-adapter.js";
import { TrelloAdapter } from "./trello-adapter.js";
import type { SourceWrite } from "./types.js";

type Failure = number | "ECONNRESET";

const TABLE: [Failure, ErrorCode][] = [
	[401, "auth"],
	[403, "auth"],
	[404, "not_found"],
	[405, "refused"],
	[408, "network"],
	[409, "conflict"],
	[410, "not_found"],
	[422, "refused"],
	[429, "network"],
	[502, "network"],
	["ECONNRESET", "network"],
];

const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
});

function connectionReset(): Error {
	return Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
}

/** fetch answering every request with `failure`. */
function failingFetch(failure: Failure, body: unknown): typeof fetch {
	return (async () => {
		if (failure === "ECONNRESET") throw connectionReset();
		return new Response(JSON.stringify(body), {
			status: failure,
			headers: { "Content-Type": "application/json" },
		});
	}) as unknown as typeof fetch;
}

/** A forge CLI transport (gh, glab) answering every request with `failure`. */
function cliTransport(forge: string, failure: Failure): ForgeTransport {
	return {
		forge,
		host: forge === "GitHub" ? "github.com" : "gitlab.com",
		request: async () => {
			if (failure === "ECONNRESET") throw connectionReset();
			return { status: failure, body: { message: "Mock failure" } };
		},
	};
}

const GITHUB = {
	provider: "github" as const,
	host: "github.com",
	project: "o/r",
	key: "SKALD",
};
const GITLAB = {
	provider: "gitlab" as const,
	host: "gitlab.com",
	project: "g/p",
	key: "SKALD",
};

const ADAPTERS: [string, (failure: Failure) => Promise<SourceWrite>][] = [
	[
		"GitHub via gh",
		(f) =>
			new GitHubAdapter(GITHUB, {}, cliTransport("GitHub", f)).addComment(
				"1",
				"x",
			),
	],
	[
		"GitHub via token",
		(f) => {
			globalThis.fetch = failingFetch(f, { message: "Mock failure" });
			const transport = new TokenTransport(
				"github",
				"github.com",
				"TEST_TOKEN",
				() => "test-token-value",
			);
			return new GitHubAdapter(GITHUB, {}, transport).addComment("1", "x");
		},
	],
	[
		"GitLab via glab",
		(f) =>
			new GitLabAdapter(GITLAB, {}, cliTransport("GitLab", f)).addComment(
				"1",
				"x",
			),
	],
	[
		"GitLab via token",
		(f) => {
			globalThis.fetch = failingFetch(f, { message: "Mock failure" });
			const transport = new TokenTransport(
				"gitlab",
				"gitlab.com",
				"TEST_TOKEN",
				() => "test-token-value",
			);
			return new GitLabAdapter(GITLAB, {}, transport).addComment("1", "x");
		},
	],
	[
		"Trello",
		(f) => {
			globalThis.fetch = failingFetch(f, "Mock failure");
			return new TrelloAdapter("key", "token").addComment("card-1", "x");
		},
	],
	[
		"Linear",
		(f) => {
			process.env.LINEAR_API_KEY = "test-key";
			globalThis.fetch = failingFetch(f, {
				errors: [{ message: "Mock failure" }],
			});
			return new LinearAdapter().addComment("issue-1", "x");
		},
	],
];

describe("R2-F003: one classifier for every adapter", () => {
	for (const [name, write] of ADAPTERS) {
		test(name, async () => {
			const got: Record<string, ErrorCode | undefined> = {};
			const want: Record<string, ErrorCode> = {};
			for (const [failure, code] of TABLE) {
				const result = await write(failure);
				expect(result.success).toBe(false);
				got[String(failure)] = result.errorCode;
				want[String(failure)] = code;
			}
			expect(got).toEqual(want);
		}, 60_000);
	}
});
