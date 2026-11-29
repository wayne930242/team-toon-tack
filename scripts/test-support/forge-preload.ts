/**
 * Preloaded (`bun --preload`) into forge CLI runs: every fetch is refused,
 * so a run that tried the network instead of `gh` (the fake one on PATH)
 * fails loudly. With MOCK_FORGE_TOKEN_API=1 (a token-mode run) fetches to
 * the GitHub or GitLab API root are answered by the forge mock instead,
 * and refused without a bearer token; MOCK_FORGE_ECHO_AUTH=1 answers each
 * with a 502 that echoes the Authorization header, as a broken gateway
 * would.
 */
import { answerFromFile } from "./forge-mock.js";

const API_ROOT =
	/^https:\/\/(?:api\.github\.com|[^/]+\/api\/v3|[^/]+\/api\/v4)\/(.*)$/;

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
	const url = String(input);
	const route = API_ROOT.exec(url);
	if (!process.env.MOCK_FORGE_TOKEN_API || !route) {
		throw new Error(`Unmocked fetch in a forge run: ${url}`);
	}
	const headers = new Headers(init?.headers);
	const authorization = headers.get("authorization") ?? "";
	if (process.env.MOCK_FORGE_ECHO_AUTH) {
		return new Response(
			JSON.stringify({ message: `Bad gateway for ${authorization}` }),
			{ status: 502 },
		);
	}
	if (!/^Bearer \S+$/.test(authorization)) {
		return new Response(
			JSON.stringify({ message: "Requires authentication" }),
			{
				status: 401,
			},
		);
	}
	const body =
		typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
	const answer = answerFromFile(init?.method ?? "GET", route[1], body);
	return new Response(
		answer.status === 204 ? null : JSON.stringify(answer.body),
		{ status: answer.status },
	);
}) as unknown as typeof fetch;
