/**
 * Absent is not failed: an adapter returns null only when the source says
 * there is no such ticket, and throws when it could not tell (auth, rate
 * limit, network, a server error). Callers then report a failed lookup as a
 * failure instead of "not found".
 */
import { afterEach, expect, test } from "bun:test";
import { classify } from "../machine/index.js";
import { LinearAdapter } from "./linear-adapter.js";
import { TrelloAdapter } from "./trello-adapter.js";

process.env.LINEAR_API_KEY = "test-key";
const originalFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = originalFetch;
});

function respond(status: number, body: unknown): Response {
	return new Response(typeof body === "string" ? body : JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
}

function linearAnswers(response: () => Response): void {
	globalThis.fetch = (async () => response()) as unknown as typeof fetch;
}

function gqlError(message: string, type: string) {
	return { errors: [{ message, extensions: { type } }] };
}

test("Linear: a ticket the source does not have is null", async () => {
	linearAnswers(() =>
		respond(200, gqlError("Entity not found: Issue", "invalid input")),
	);
	const adapter = new LinearAdapter();
	expect(await adapter.getIssue("MP-404")).toBeNull();
	expect(await adapter.searchIssue("MP-404")).toBeNull();
});

test("Linear: a lookup that fails throws instead of reading as absent", async () => {
	linearAnswers(() => respond(403, gqlError("Forbidden", "forbidden")));
	const adapter = new LinearAdapter();
	await expect(adapter.getIssue("MP-1")).rejects.toThrow();
	await expect(adapter.searchIssue("MP-1")).rejects.toThrow();
});

test("Linear: validateConnection throws the refusal, auth for a refused credential", async () => {
	linearAnswers(() =>
		respond(
			401,
			gqlError(
				"Authentication required, not authenticated",
				"authentication error",
			),
		),
	);
	const refused = await new LinearAdapter()
		.validateConnection()
		.catch((error: unknown) => error);
	expect(classify(refused).code).toBe("auth");
	linearAnswers(() => respond(400, gqlError("Bad query", "graphql error")));
	await expect(new LinearAdapter().validateConnection()).rejects.toThrow();
});

function trello(handler: (url: URL) => Response): void {
	globalThis.fetch = (async (input: RequestInfo | URL) =>
		handler(new URL(String(input)))) as unknown as typeof fetch;
}

test("Trello: a card the board does not have is null", async () => {
	trello((url) =>
		url.pathname === "/1/search"
			? respond(200, { cards: [] })
			: respond(404, "The requested resource was not found."),
	);
	const adapter = new TrelloAdapter("key", "token");
	expect(await adapter.getIssue("abc12345")).toBeNull();
	expect(await adapter.searchIssue("abc12345")).toBeNull();
});

test("Trello: a lookup that fails throws instead of reading as absent", async () => {
	trello(() => respond(429, "API_TOKEN_LIMIT_EXCEEDED"));
	const adapter = new TrelloAdapter("key", "token");
	await expect(adapter.getIssue("abc12345")).rejects.toThrow(/429/);
	await expect(adapter.searchIssue("abc12345")).rejects.toThrow(/429/);
});

test("Trello: validateConnection throws the refusal, auth for a refused token", async () => {
	trello(() => respond(401, "invalid token"));
	const refused = await new TrelloAdapter("key", "token")
		.validateConnection()
		.catch((error: unknown) => error);
	expect(classify(refused).code).toBe("auth");
	trello(() => respond(503, "unavailable"));
	await expect(
		new TrelloAdapter("key", "token").validateConnection(),
	).rejects.toThrow(/503/);
});
