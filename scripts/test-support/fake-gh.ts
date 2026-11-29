/**
 * The fake `gh` (test-support/bin/gh runs it): answers `gh api` from the
 * forge mock (forge-mock.ts) as `gh api --include` does, headers then the
 * body; exits 1 on an HTTP error, as gh does. MOCK_GH_LOGGED_OUT=1 answers
 * as gh does with no login. MOCK_GH_ENV_LOG names a file each run appends
 * the token variables it was started with to.
 */
import { appendFileSync } from "node:fs";
import { answerFromFile } from "./forge-mock.js";

const STATUS_TEXT: Record<number, string> = {
	200: "OK",
	201: "Created",
	204: "No Content",
	401: "Unauthorized",
	403: "Forbidden",
	404: "Not Found",
	405: "Method Not Allowed",
	410: "Gone",
	422: "Unprocessable Entity",
	429: "Too Many Requests",
	500: "Internal Server Error",
	502: "Bad Gateway",
};

async function main(): Promise<number> {
	const [command, ...args] = process.argv.slice(2);
	// MOCK_GH_ENV_LOG: the names of the token variables gh was started with
	const envLog = process.env.MOCK_GH_ENV_LOG;
	if (envLog) {
		const names = Object.keys(process.env).filter((k) => /TOKEN/.test(k));
		appendFileSync(envLog, `${JSON.stringify(names.sort())}\n`);
	}
	if (command !== "api") {
		process.stderr.write(`fake gh: unmocked command ${command}\n`);
		return 1;
	}
	if (process.env.MOCK_GH_LOGGED_OUT) {
		process.stderr.write(
			"To get started with GitHub CLI, please run:  gh auth login\n",
		);
		return 4;
	}
	let method = "GET";
	let path: string | undefined;
	let readsBody = false;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "-X" || arg === "--method") method = args[++i];
		else if (arg === "--hostname") i++;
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
	const text = STATUS_TEXT[answer.status] ?? "Status";
	process.stdout.write(
		`HTTP/2.0 ${answer.status} ${text}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(answer.body)}`,
	);
	if (answer.status >= 400) {
		process.stderr.write(`gh: ${text} (HTTP ${answer.status})\n`);
		return 1;
	}
	return 0;
}

process.exitCode = await main();
