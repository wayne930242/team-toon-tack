import { expect, test } from "bun:test";
import { classify } from "../../machine/index.js";
import { IncompleteTraversal, PlaneTransport } from "./transport.js";

function fixture(respond: (url: URL, params?: RequestInit) => Response) {
	let key = "test-key";
	const seen: { url: URL; key: string | null; method?: string }[] = [];
	const waits: number[] = [];
	const transport = new PlaneTransport(
		() => key,
		async (input, params) => {
			expect(params?.redirect).toBe("manual");
			const url = new URL(String(input));
			seen.push({
				url,
				key: new Headers(params?.headers).get("X-Api-Key"),
				method: params?.method,
			});
			return respond(url, params);
		},
		async (ms) => {
			waits.push(ms);
		},
		() => Date.parse("2026-12-10T12:00:00Z"),
	);
	return {
		transport,
		seen,
		waits,
		setKey: (v: string) => {
			key = v;
		},
	};
}

test("Plane reads its key per request and never follows a keyed redirect", async () => {
	const f = fixture((url) =>
		url.pathname.endsWith("redirect/")
			? new Response(null, {
					status: 302,
					headers: { location: "https://uploads.plane.so/private?sig=INERT" },
				})
			: Response.json({ value: "old-key new-key" }),
	);
	f.setKey("old-key");
	expect(await f.transport.get("/api/v2/items/")).toEqual({
		value: "[token hidden] new-key",
	});
	f.setKey("new-key");
	expect(await f.transport.get("https://api.plane.so/api/v2/items/")).toEqual({
		value: "old-key [token hidden]",
	});
	expect(await f.transport.location("/api/v1/redirect/")).toStartWith(
		"https://uploads.plane.so/",
	);
	for (const target of [
		"https://evil.plane.so/api/v2/a",
		"https://app.plane.so/api/v2/a",
		"http://api.plane.so/api/v2/a",
		"https://api.plane.so/outside",
		"/api/v2/../../nope",
	])
		await expect(f.transport.get(target)).rejects.toThrow(
			"Invalid Plane API destination",
		);
	expect(f.seen.map(({ key }) => key)).toEqual([
		"old-key",
		"new-key",
		"new-key",
	]);
	f.setKey("");
	await expect(f.transport.get("/api/v2/items/")).rejects.toMatchObject({
		errorCode: "auth",
	});
});

test("Plane retries GET transients and 429 on separate finite budgets, never 5xx writes", async () => {
	let n = 0;
	const f = fixture(() => {
		n++;
		if (n <= 3)
			return new Response(null, {
				status: 429,
				headers: {
					"retry-after": n === 1 ? "Thu, 10 Dec 2026 12:00:02 GMT" : "0",
				},
			});
		if (n <= 7)
			throw new TypeError("fetch failed: test-key https://x.test/x?k=INERT");
		return Response.json({ ok: true });
	});
	await expect(f.transport.get("/api/v2/x/")).resolves.toEqual({ ok: true });
	expect(f.waits).toEqual([2000, 0, 0, 500, 1000, 2000, 4000]);
	let post = 0;
	const writes = fixture(() =>
		++post === 1
			? new Response(null, { status: 429, headers: { "retry-after": "2" } })
			: new Response("failure", { status: 500 }),
	);
	await expect(writes.transport.post("/api/v2/x/", {})).rejects.toMatchObject({
		status: 500,
	});
	expect(writes.waits).toEqual([2000]);
	expect(writes.seen).toHaveLength(2);
	const long = fixture(
		() =>
			new Response(null, { status: 429, headers: { "retry-after": "120" } }),
	);
	await expect(long.transport.get("/api/v2/x/")).rejects.toMatchObject({
		errorCode: "network",
		message: "Plane rate limit: retry after 120s",
	});
	expect(long.waits).toEqual([]);
	const echo = fixture(() =>
		Response.json(
			{ detail: "test-key https://docs.test/path?q=INERT", code: "private" },
			{ status: 402 },
		),
	);
	try {
		await echo.transport.get("/api/v2/x/");
		throw new Error("request should fail");
	} catch (error) {
		expect(classify(error)).toEqual({
			code: "refused",
			message: "Plane HTTP 402: [token hidden] https://docs.test/ (private)",
		});
	}
});

test("Plane cursor traversal repeats filters, dedupes, and does not return partial results", async () => {
	const f = fixture((url) =>
		url.searchParams.has("cursor")
			? Response.json({ data: [{ id: "one" }, { id: "two" }], has_more: false })
			: Response.json({
					data: [{ id: "one" }],
					has_more: true,
					next_cursor: "next",
				}),
	);
	expect(
		await f.transport.listAll("/api/v2/x/", {
			parent_id: "p",
			archived: true,
			per_page: 17,
			order_by: "-created_at",
		}),
	).toEqual([{ id: "one" }, { id: "two" }]);
	for (const { url } of f.seen)
		expect(Object.fromEntries(url.searchParams)).toMatchObject({
			parent_id: "p",
			archived: "true",
			per_page: "17",
			paginate: "cursor",
			order_by: "-created_at",
		});
	const incomplete = fixture((url) =>
		url.searchParams.has("cursor")
			? new Response("denied", { status: 403 })
			: Response.json({
					data: [{ id: "one" }],
					has_more: true,
					next_cursor: "next",
				}),
	);
	await expect(
		incomplete.transport.listAll("/api/v2/x/"),
	).rejects.toBeInstanceOf(IncompleteTraversal);
	await expect(
		incomplete.transport.listAll("/api/v2/x/"),
	).rejects.toMatchObject({ errorCode: "auth" });
});
