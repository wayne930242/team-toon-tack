/**
 * Replays of the AuthToken bug paths (docs/state-models/auth). Linear's
 * token endpoint and GraphQL endpoint are faked; a second process is
 * simulated inside the fake at the step boundary the model names.
 * Red on main d313895. AuthToken#2 is Linear's behaviour: ttt documents the
 * one-scope-per-app rule and names it in the error.
 */
import { afterEach, beforeEach, test } from "bun:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	DEFAULT_OAUTH_SCOPE,
	prepareLinearAuth,
	resetLinearAuth,
	resolveLinearCredential,
} from "./linear-auth.js";

const GRAPHQL = "https://api.linear.app/graphql";
const TOKEN_URL = "https://api.linear.app/oauth/token";
const realFetch = globalThis.fetch;
let dir: string;
let vars: Record<string, string>;

beforeEach(() => {
	dir = mkdtempSync(path.join(tmpdir(), "ttt-auth-replay-"));
	vars = {
		LINEAR_CLIENT_ID: "client-id",
		LINEAR_CLIENT_SECRET: "secret",
		LINEAR_OAUTH_TOKEN_CACHE: path.join(dir, "token.json"),
	};
});
afterEach(() => {
	resetLinearAuth();
	globalThis.fetch = realFetch;
	rmSync(dir, { recursive: true, force: true });
});

function cacheRevokedToken() {
	mkdirSync(dir, { recursive: true });
	const now = Date.now();
	writeFileSync(
		vars.LINEAR_OAUTH_TOKEN_CACHE,
		JSON.stringify({
			access_token: "tok0",
			issued_at: now,
			expires_at: now + 30 * 24 * 3600 * 1000,
			client_id: "client-id",
			scope: DEFAULT_OAUTH_SCOPE,
		}),
	);
}

const call = (token: string) =>
	fetch(GRAPHQL, {
		method: "POST",
		headers: { Authorization: `Bearer ${token}` },
		body: "{}",
	});

test("AuthToken#1 OneMintPerRevocation: two requests on one revoked token mint two tokens", async () => {
	cacheRevokedToken();
	const accepted = new Set<string>();
	let minted = 0;
	let firstMint!: () => void;
	const minted1 = new Promise<void>((r) => {
		firstMint = r;
	});
	let tok0Answers = 0;
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		if (url === TOKEN_URL) {
			minted += 1;
			const token = `tok${minted}`;
			accepted.add(token);
			if (minted === 1) setTimeout(firstMint, 0);
			return Response.json({ access_token: token, expires_in: 2592000 });
		}
		const token =
			new Headers(init?.headers).get("Authorization")?.slice(7) ?? "";
		if (token === "tok0") {
			tok0Answers += 1;
			// The second request's 401 arrives after the first refresh landed
			if (tok0Answers === 2) {
				await minted1.then(() => new Promise((r) => setTimeout(r, 20)));
			}
			return new Response("unauthorized", { status: 401 });
		}
		return accepted.has(token)
			? Response.json({ data: {} })
			: new Response("unauthorized", { status: 401 });
	}) as typeof fetch;
	await prepareLinearAuth({ env: vars });
	resolveLinearCredential(vars);

	const [a, b] = await Promise.all([call("tok0"), call("tok0")]);
	assert.deepEqual([a.status, b.status], [200, 200]);
	// Rule (proposed): one revoked token costs the process one new token
	assert.equal(minted, 1);
});

/**
 * Linear revokes the app's tokens of other scopes when it mints one.
 * `secondProcess` is the scope a second process of the same app mints a
 * token with right after each of ours, before our request is replayed:
 * "same" for ours, or another scope. Returns the scopes minted, in order.
 */
function linearWithScopes(secondProcess: "same" | string): string[] {
	const minted: string[] = [];
	const tokens = new Map<string, string>(); // token -> scope
	const valid = new Set<string>();
	let n = 0;
	const mint = (scope: string) => {
		n += 1;
		minted.push(scope);
		const token = `tok${n}`;
		for (const [t, s] of tokens) if (s !== scope) valid.delete(t);
		tokens.set(token, scope);
		valid.add(token);
		return token;
	};
	globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = String(input);
		if (url === TOKEN_URL) {
			const scope = new URLSearchParams(String(init?.body)).get("scope") ?? "";
			const token = mint(scope);
			// Process 2 fetches its own token right after ours
			mint(secondProcess === "same" ? scope : secondProcess);
			return Response.json({ access_token: token, expires_in: 2592000 });
		}
		const token =
			new Headers(init?.headers).get("Authorization")?.slice(7) ?? "";
		return valid.has(token)
			? Response.json({ data: {} })
			: new Response("unauthorized", { status: 401 });
	}) as typeof fetch;
	return minted;
}

test("control: a second process with the same scope does not disturb this one (B-F008)", async () => {
	const minted = linearWithScopes("same");
	await prepareLinearAuth({ env: vars });
	resolveLinearCredential(vars);
	const r = await call("tok1");
	assert.equal(r.status, 200);
	// The second process did mint, with this one's scope: tok1 stayed valid
	assert.deepEqual(minted, [DEFAULT_OAUTH_SCOPE, DEFAULT_OAUTH_SCOPE]);
});

test("AuthToken#2 NoSpuriousAuthFailure: a process with another LINEAR_OAUTH_SCOPE makes valid credentials fail, and the error names the scope rule", async () => {
	linearWithScopes("read");
	await prepareLinearAuth({ env: vars });
	resolveLinearCredential(vars);
	// Linear revokes the app's tokens of other scopes when it mints one, so
	// the rule holds only with one LINEAR_OAUTH_SCOPE per app (the READMEs).
	// ttt cannot prevent it; the failure says what to fix.
	await assert.rejects(
		call("tok1"),
		/same LINEAR_OAUTH_SCOPE: Linear revokes an app's tokens of other scopes/,
	);
});
