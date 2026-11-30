/**
 * A pi extension the acceptance scenario loads next to pi-team-work. It only
 * observes: every tool call (its arguments, result text, details, and the
 * line count of the logged gh calls before and after it), every UI prompt
 * the session opens, and the moment the agent settles, appended as JSON
 * lines to $ACC_RECORD. It changes no result and answers no prompt; the
 * harness answers confirms through tmux.
 */
import { appendFileSync, existsSync, readFileSync } from "node:fs";

interface Pi {
	on(event: string, handler: (event: Record<string, unknown>) => unknown): void;
}

const record = process.env.ACC_RECORD ?? "";
const ghLog = process.env.ACC_GH_LOG ?? "";

function ghLines(): number {
	if (!ghLog || !existsSync(ghLog)) return 0;
	return readFileSync(ghLog, "utf8").split("\n").filter(Boolean).length;
}

function write(entry: Record<string, unknown>): void {
	if (record) appendFileSync(record, `${JSON.stringify(entry)}\n`);
}

function textOf(result: unknown): string {
	const content = (result as { content?: { type: string; text?: string }[] })
		?.content;
	return Array.isArray(content)
		? content
				.filter((part) => part.type === "text")
				.map((part) => part.text ?? "")
				.join("\n")
		: "";
}

export default function recorder(pi: Pi): void {
	pi.on("session_start", () => {
		write({
			e: "session",
			home: process.env.HOME ?? "",
			sbVariables: Object.keys(process.env).filter((name) =>
				/^(PI_SUBAGENT_|PI_STRAW_BOSS|SB_|HERDR_)/.test(name),
			),
		});
	});
	const started = new Map<string, { args: unknown; ghBefore: number }>();
	pi.on("tool_execution_start", (event) => {
		started.set(String(event.toolCallId), {
			args: event.args,
			ghBefore: ghLines(),
		});
	});
	pi.on("tool_execution_end", (event) => {
		const id = String(event.toolCallId);
		const start = started.get(id);
		started.delete(id);
		write({
			e: "tool",
			tool: event.toolName,
			args: start?.args,
			isError: event.isError === true,
			text: textOf(event.result),
			details: (event.result as { details?: unknown })?.details ?? null,
			ghBefore: start?.ghBefore ?? 0,
			ghAfter: ghLines(),
		});
	});
	pi.on("ui_prompt_start", (event) => {
		write({ e: "prompt", kind: event.kind, title: event.title ?? "" });
	});
	pi.on("agent_settled", (event) => {
		write({ e: "settled", aborted: event.aborted === true });
	});
}
