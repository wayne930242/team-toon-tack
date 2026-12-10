/** Fixture file server layered over the tracker fake; never use the network. */
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

interface Route {
	auth?: string;
	status?: number;
	headers?: Record<string, string>;
	body?: string;
	largeStream?: boolean;
	timeout?: boolean;
	accept?: string;
}
const env = process.env;
if (!env.MOCK_FILE_TRACKER || !env.MOCK_FILE_ROUTES || !env.MOCK_FILE_CALLS)
	throw new Error("Missing file fixture");
await import(pathToFileURL(env.MOCK_FILE_TRACKER).href);
const tracker = fetch,
	routes = JSON.parse(env.MOCK_FILE_ROUTES) as Record<string, Route>,
	calls = env.MOCK_FILE_CALLS;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
	const url = String(input),
		route = routes[url];
	if (
		!route ||
		(route.accept && new Headers(init?.headers).get("accept") !== route.accept)
	)
		return tracker(input, init);
	appendFileSync(calls, `${url}\n`);
	if (
		(new Headers(init?.headers).get("authorization") ?? "") !==
			(route.auth ?? "") ||
		!init?.signal ||
		init.redirect !== "manual"
	)
		return new Response(null, { status: 403 });
	if (route.timeout) throw new DOMException("Timed out", "TimeoutError");
	let count = 0;
	const body = route.largeStream
		? new ReadableStream<Uint8Array>({
				pull(controller) {
					if (++count <= 51) controller.enqueue(new Uint8Array(1024 * 1024));
					else controller.close();
				},
			})
		: (route.body ?? "file");
	return new Response(body, {
		status: route.status ?? 200,
		headers: route.headers ?? { "content-type": "image/png" },
	});
}) as typeof fetch;
