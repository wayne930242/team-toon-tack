/**
 * The fake `glab` (test-support/bin/glab runs it): answers `glab api` from
 * the forge mock (forge-mock.ts, GitLab routes in gitlab-mock.ts) as
 * `glab api --include` does, headers then the body; exits 1 on an HTTP
 * error, as glab does. MOCK_GLAB_LOGGED_OUT=1 answers 401 as GitLab does
 * a request without a valid token.
 */
import { answerFromFile } from "./forge-mock.js";

const STATUS_TEXT: Record<number, string> = {
	200: "OK",
	201: "Created",
	204: "No Content",
	401: "Unauthorized",
	403: "Forbidden",
	404: "Not Found",
	405: "Method Not Allowed",
	422: "Unprocessable Entity",
	429: "Too Many Requests",
	500: "Internal Server Error",
	502: "Bad Gateway",
};

function print(status: number, body: unknown): number {
	const text = STATUS_TEXT[status] ?? "Status";
	process.stdout.write(
		`HTTP/2.0 ${status} ${text}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(body, null, 2)}`,
	);
	if (status >= 400) {
		process.stderr.write(`glab: ${status} ${text} (HTTP ${status})\n`);
		return 1;
	}
	return 0;
}

async function main(): Promise<number> {
	const [command, ...args] = process.argv.slice(2);
	if (command !== "api") {
		process.stderr.write(`fake glab: unmocked command ${command}\n`);
		return 1;
	}
	if (process.env.MOCK_GLAB_LOGGED_OUT) {
		return print(401, { message: "401 Unauthorized" });
	}
	let method = "GET";
	let path: string | undefined;
	let readsBody = false;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "-X" || arg === "--method") method = args[++i];
		else if (arg === "--hostname" || arg === "-H" || arg === "--header") i++;
		else if (arg === "--input") readsBody = args[++i] === "-";
		else if (arg === "--include" || arg === "-i") continue;
		else path = arg;
	}
	let body: unknown;
	if (readsBody) {
		const chunks: Buffer[] = [];
		for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
		const text = Buffer.concat(chunks).toString("utf8");
		body = text ? JSON.parse(text) : undefined;
	}
	const answer = answerFromFile(method, path ?? "", body);
	return print(answer.status, answer.body);
}

process.exitCode = await main();
