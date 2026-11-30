import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
	downloadTrelloFile,
	isLinearImageUrl,
	isTrelloFileUrl,
} from "./files.js";

for (const [verify, host] of [
	[isLinearImageUrl, "uploads.linear.app"],
	[isTrelloFileUrl, "api.trello.com"],
] as const)
	test(`${host} attachment credentials require the exact HTTPS origin`, () => {
		expect(verify(`https://${host}/image`)).toBe(true);
		for (const origin of [
			`http://${host}`,
			`https://${host}:8443`,
			"https://cdn.example.org",
		])
			expect(verify(`${origin}/image`)).toBe(false);
	});
test("Trello downloads from an external CDN without forwarding personal credentials", async () => {
	const out = await mkdtemp(path.join(tmpdir(), "ttt-attachment-"));
	const real = globalThis.fetch;
	const auth: boolean[] = [];
	try {
		globalThis.fetch = Object.assign(
			async (url: RequestInfo | URL, options?: RequestInit) => {
				auth.push(new Headers(options?.headers).has("Authorization"));
				return new URL(String(url)).host === "api.trello.com"
					? new Response(null, {
							status: 302,
							headers: { location: "https://cdn.example.org/image" },
						})
					: new Response("image");
			},
			{ preconnect: real.preconnect },
		);
		for (const u of [
			"https://trello.com/image",
			"https://cdn.example.org/image",
		])
			expect(
				await downloadTrelloFile(u, "test", "img", out, {
					apiKey: "sample",
					token: "sample",
				}),
			).toBeDefined();
		expect(auth).toEqual([true, false, false]);
	} finally {
		globalThis.fetch = real;
		await rm(out, { recursive: true, force: true });
	}
});
