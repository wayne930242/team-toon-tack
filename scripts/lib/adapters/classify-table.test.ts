/**
 * One classifier (lib/machine classify): a write that fails on any adapter
 * carries the same code for the same HTTP status or connection error,
 * whichever transport carried it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { answer } from "../../test-support/forge-mock.js";
import type { ForgeState } from "../../test-support/forge-mock-common.js";
import { classify, type ErrorCode } from "../machine/index.js";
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

describe("R3-F003: no path drifts from the table", () => {
	const codeOf = async (run: () => Promise<unknown>) =>
		run().then(
			() => "resolved",
			(error: unknown) => classify(error).code,
		);

	test("a refused credential at validation keeps its error: 401 and 403 give 5, 503 gives 6", async () => {
		const got: Record<string, string> = {};
		for (const status of [401, 403, 503]) {
			globalThis.fetch = failingFetch(status, "Mock failure");
			got[`trello ${status}`] = await codeOf(() =>
				new TrelloAdapter("key", "token").validateConnection(),
			);
			process.env.LINEAR_API_KEY = "test-key";
			globalThis.fetch = failingFetch(status, {
				errors: [{ message: "Mock failure" }],
			});
			got[`linear ${status}`] = await codeOf(() =>
				new LinearAdapter().validateConnection(),
			);
		}
		expect(got).toEqual({
			"trello 401": "auth",
			"linear 401": "auth",
			"trello 403": "auth",
			"linear 403": "auth",
			"trello 503": "network",
			"linear 503": "network",
		});
	});

	test("Linear: the HTTP table decides unless the answer names a GraphQL type", async () => {
		process.env.LINEAR_API_KEY = "test-key";
		const cases: [number, unknown, ErrorCode][] = [
			[400, {}, "refused"],
			[400, { errors: [{ message: "bad" }] }, "refused"],
			[
				400,
				{
					errors: [
						{ message: "no", extensions: { type: "authentication error" } },
					],
				},
				"auth",
			],
			[
				200,
				{
					errors: [{ message: "slow", extensions: { type: "ratelimited" } }],
				},
				"network",
			],
		];
		for (const [status, body, code] of cases) {
			globalThis.fetch = failingFetch(status, body);
			const result = await new LinearAdapter().addComment("issue-1", "x");
			expect({ status, body, code: result.errorCode }).toEqual({
				status,
				body,
				code,
			});
		}
	});

	test("a forge claim whose assignee write fails after the label keeps that failure's code", async () => {
		const state: ForgeState = {
			repo: GITHUB.project,
			login: "me",
			labels: ["status: in progress"],
			issues: { "1": {} },
		};
		const transport: ForgeTransport = {
			forge: "GitHub",
			host: "github.com",
			request: async (method, path) => answer(state, method, path),
		};
		const adapter = new GitHubAdapter(
			GITHUB,
			{ in_progress: "status: in progress" },
			transport,
		);
		const got: Record<string, unknown> = {};
		for (const [status, code] of [
			["502", "network"],
			["401", "auth"],
			["422", "refused"],
		] as const) {
			process.env.MOCK_FORGE_FAIL_WRITE = `assignees:${status}`;
			try {
				const outcome = await adapter.claimIssue(
					{ id: "SKALD-1", sourceId: "1" },
					"me",
				);
				got[status] = outcome.kind === "refused" ? outcome.errorCode : outcome;
			} finally {
				delete process.env.MOCK_FORGE_FAIL_WRITE;
			}
			expect(got[status]).toBe(code);
		}
	});
});
