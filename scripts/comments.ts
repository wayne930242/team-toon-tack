#!/usr/bin/env bun
import { encode } from "@toon-format/toon";
import { attachmentSource } from "./lib/adapters/attachment-source.js";
import { createAdapter } from "./lib/adapters/index.js";
import type { SourceComment } from "./lib/adapters/types.js";
import {
	downloadAttachments,
	manifestLines,
} from "./lib/attachments/download.js";
import { references } from "./lib/attachments/references.js";
import { commentAuthor } from "./lib/handoff/author.js";
import { localTimestamp, trustedHandoffs } from "./lib/handoff/block.js";
import { fail, reportError, result } from "./lib/machine/index.js";
import { parseCommandArgs } from "./lib/strict-args.js";
import { resolveTicketInput } from "./lib/ticket-input.js";
import { loadConfig } from "./utils.js";

const HELP = `Usage: ttt comments <ticket> [--before <comment-id>] [-n <count>] [--toon]
       ttt comments <ticket> --show <comment-id|last|last~N> [--attachments <dir>] [--toon]

Read comments at the source without changing the ticket. With no options,
list the latest 10, newest first: id, author, local time with offset, length
(in Unicode code points), attachment count, and the first line (up to 80 characters). [handoff]
marks a handoff signed by its author. --before excludes the named comment.

--show prints one header line and the exact body. last~1 is the comment
before last. --toon prints one document with ticket and comments (index)
or ticket and comment (full text). --attachments saves referenced files under
<dir>/<comment-id>/ and reports attachments and unfetched links (url, reason).
A file failure does not hide the comment. Verified files are reused. Without it,
no files are downloaded. To post, use ttt comment -m instead.`;

type Selection =
	| { mode: "page"; count: number; before?: string }
	| { mode: "id"; id: string }
	| { mode: "relative"; offset: number };

function numberArg(text: string, min: number, name: string): number {
	const n = Number(text);
	if (!/^\d+$/.test(text) || !Number.isSafeInteger(n) || n < min) {
		fail("usage", `${name} must be an integer of ${min} or more.`);
	}
	return n;
}

function argumentsOf(args: string[]) {
	const input = parseCommandArgs("comments", args, {
		switches: ["--toon"],
		values: ["--show", "--before", "-n", "--attachments"],
		maxPositionals: 1,
	});
	const ticket = input.positionals[0];
	if (!ticket)
		fail("usage", "A ticket ID is required. See ttt comments --help.");
	const show = input.value("--show");
	const before = input.value("--before");
	const out = input.value("--attachments");
	if (out !== undefined && (!out.trim() || show === undefined))
		fail("usage", "--attachments requires a directory and --show.");
	let selection: Selection;
	if (show === undefined) {
		if (before === "") fail("usage", "--before needs a comment id.");
		selection = {
			mode: "page",
			count: numberArg(input.value("-n") ?? "10", 1, "-n"),
			before,
		};
	} else {
		if (!show || before !== undefined || input.has("-n"))
			fail(
				"usage",
				"--show needs an id, last or last~N; do not combine it with --before or -n.",
			);
		selection =
			show === "last" || show.startsWith("last~")
				? {
						mode: "relative",
						offset:
							show === "last" ? 0 : numberArg(show.slice(5), 0, "last~N's N"),
					}
				: { mode: "id", id: show };
	}
	return { ticket, selection, out, toon: input.has("--toon") };
}

function metadata(c: SourceComment) {
	return {
		id: c.id,
		user: c.user ?? "",
		createdAt: localTimestamp(new Date(c.createdAt)),
	};
}

function summary(
	c: SourceComment,
	author: ReturnType<typeof commentAuthor>,
	source: ReturnType<typeof attachmentSource>,
) {
	const first = Array.from(c.body.split(/[\r\n\u2028\u2029]/u, 1)[0]);
	return {
		...metadata(c),
		length: Array.from(c.body).length,
		preview:
			first.length <= 80 ? first.join("") : `${first.slice(0, 79).join("")}…`,
		handoff: trustedHandoffs([c], author).length > 0,
		attachments: references(c.body).filter((ref) => source.classify(ref.url))
			.length,
	};
}

function header(c: ReturnType<typeof metadata>): string {
	return `${c.id}\t${c.user.replace(/[\r\n\t\u2028\u2029]/gu, " ") || "(unknown)"}\t${c.createdAt}`;
}

async function main() {
	const args = process.argv.slice(2);
	if (args.includes("--help") || args.includes("-h")) {
		console.log(HELP);
		return;
	}
	const { ticket, selection, toon, out } = argumentsOf(args);
	const config = await loadConfig();
	const issue = await createAdapter(config).searchIssue(
		resolveTicketInput(config, ticket),
	);
	if (!issue) fail("not_found", `Ticket ${ticket} not found.`, { ticket });
	// Not every provider returns comments in the same order. Break timestamp
	// ties by provider id, including numeric note ids, for repeatable cursors.
	const source = attachmentSource(config);
	const ids = new Intl.Collator("en", { numeric: true });
	const comments = [...(issue.comments ?? [])].sort(
		(a, b) =>
			Date.parse(b.createdAt) - Date.parse(a.createdAt) ||
			ids.compare(b.id, a.id),
	);
	const indexOf = (id: string) => {
		const index = comments.findIndex((c) => c.id === id);
		if (index === -1)
			fail("not_found", `Comment ${id} not found on ${issue.id}.`, {
				ticket: issue.id,
				id,
			});
		return index;
	};
	if (selection.mode === "page") {
		const start =
			selection.before === undefined ? 0 : indexOf(selection.before) + 1;
		const author = commentAuthor(config);
		const rows = comments
			.slice(start, start + selection.count)
			.map((c) => summary(c, author, source));
		const doc = { ticket: issue.id, comments: rows };
		result(doc);
		if (toon) console.log(encode(doc));
		else
			for (const c of rows)
				console.log(
					`${header(c)}\t${c.length}\t${c.attachments}\t${c.handoff ? "[handoff] " : ""}${c.preview}`,
				);
		return;
	}
	const c =
		comments[
			selection.mode === "id" ? indexOf(selection.id) : selection.offset
		];
	if (!c)
		fail("not_found", `No comment at that position on ${issue.id}.`, {
			ticket: issue.id,
		});
	const comment = { ...metadata(c), body: c.body };
	const files =
		out === undefined
			? undefined
			: await downloadAttachments(source, issue, out, c);
	const doc = { ticket: issue.id, comment, ...files };
	result(doc);
	if (toon) {
		// TOON 2.1 otherwise parses "[2]:" inside a scalar as an array header.
		console.log(
			encode(doc).replace(/^( {2})(body|user):(?= "[^\n]*\[)/gm, '$1"$2":'),
		);
	} else {
		if (files) for (const line of manifestLines(files)) console.error(line);
		process.stdout.write(`${header(comment)}\n${comment.body}`);
	}
}

main().catch(reportError);
