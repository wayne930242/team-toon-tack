#!/usr/bin/env bun
import { encode } from "@toon-format/toon";
import { attachmentSource } from "./lib/adapters/attachment-source.js";
import { createAdapter } from "./lib/adapters/index.js";
import {
	downloadAttachments,
	manifestLines,
} from "./lib/attachments/download.js";
import { fail, reportError, result } from "./lib/machine/index.js";
import { parseCommandArgs } from "./lib/strict-args.js";
import { resolveTicketInput } from "./lib/ticket-input.js";
import { loadConfig } from "./utils.js";

const HELP = `Usage: ttt attachments <ticket> [--comment <id>] --out <dir> [--toon]

Download files from the ticket description, source attachment list, and all
comments, or only the named comment. Ticket files go in <dir>/ticket/;
comment files go in <dir>/<comment-id>/. Existing files are never replaced.
Provider uploads only; other URLs are listed as links. On local boards only
relative paths under the workspace's attachments/ are copied. Per file:
50 MiB maximum, 30 seconds for the download. --toon prints ticket, attachments
(name, url, path, bytes, mime), and links (url, reason). A failed file does not
stop the rest. Repeated URLs reuse verified files from .ttt-attachments.json
in each output group. No changes to the ticket.`;

async function main() {
	const args = process.argv.slice(2);
	if (args.includes("--help") || args.includes("-h")) {
		console.log(HELP);
		return;
	}
	const input = parseCommandArgs("attachments", args, {
		switches: ["--toon"],
		values: ["--comment", "--out"],
		maxPositionals: 1,
	});
	const ticket = input.positionals[0],
		out = input.value("--out"),
		id = input.value("--comment");
	if (!ticket || !out?.trim() || id === "")
		fail(
			"usage",
			"Give a ticket and --out <dir>; --comment needs a comment id.",
		);
	const config = await loadConfig();
	const issue = await createAdapter(config).searchIssue(
		resolveTicketInput(config, ticket),
	);
	if (!issue) fail("not_found", `Ticket ${ticket} not found.`, { ticket });
	const comment =
		id === undefined ? undefined : issue.comments?.find((c) => c.id === id);
	if (id !== undefined && !comment)
		fail("not_found", `Comment ${id} not found on ${issue.id}.`, {
			ticket: issue.id,
			id,
		});
	const files = await downloadAttachments(
		attachmentSource(config),
		issue,
		out,
		comment,
	);
	const doc = { ticket: issue.id, ...files };
	result(doc);
	if (input.has("--toon")) console.log(encode(doc));
	else for (const line of manifestLines(files)) console.log(line);
}
main().catch(reportError);
