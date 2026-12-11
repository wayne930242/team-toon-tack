import { expect, test } from "bun:test";
import {
	asset,
	attachment,
	ENG,
	item,
} from "../../../test-support/plane-workspace.js";
import {
	type Handoff,
	handoffBody,
	parseHandoffs,
	readsBack,
} from "../../handoff/block.js";
import { declarationBody } from "../../handoff/declaration.js";
import { canonical, htmlToText, imageRefs, textToHtml } from "./html.js";
import { urlPolicy } from "./urls.js";

test("Plane sanitizer variants preserve closed handoff and declaration fences", () => {
	const head = "a".repeat(40);
	const handoff: Handoff = {
		ticket: "ENG-1",
		by: "me@example.test",
		at: "2026-12-10T12:00:00+00:00",
		branch: "work",
		head,
		tests: [],
		blockers: ["first", "second"],
		next: "Check a < b & c > d, \"引號\": 'text' https://github.com/acme/app/pull/1",
	};
	expect(readsBack(handoff)).toBe(true);
	const body = handoffBody(handoff);
	const rewritten = textToHtml(body)
		.replaceAll("\n", "<br>")
		.replaceAll("'", "&#39;");
	const read = htmlToText(rewritten);
	expect(read.slice(read.indexOf("```"))).toBe(
		body.trim().slice(body.indexOf("```")),
	);
	expect(parseHandoffs(read)).toEqual(parseHandoffs(body));
	const declared = declarationBody({
		ticket: handoff.ticket,
		by: handoff.by,
		at: handoff.at,
		risk: `light @ ${head} | scope: docs | signals: none`,
	});
	expect(htmlToText(textToHtml(declared))).toBe(canonical(declared));
	expect(canonical("a\r\n\r\n```\r\nx  ")).toBe("a\n```\nx");
	expect(
		htmlToText(
			"<p></p><div>A&amp;B</div><h2>C&#x21;</h2><li>D&nbsp;&apos;</li>",
		),
	).toBe("A&B\nC!\nD '");
});

test("only supported image references can resolve files, and display discards raw external src", () => {
	const attached = `/api/v1/workspaces/test/projects/${ENG}/work-items/${item(1)}/attachments/${attachment}/`;
	const html = `<image-component src="${asset}"/><img src='https://api.plane.so${attached}'><img src="https://docs.example.test/p?tab=INERT"><img src="https://uploads.plane.so/p?tab=INERT"><img alt="src='no'" src="https://api.plane.so/api/v2/workspaces/test/projects/?k=INERT">`;
	const policy = urlPolicy(["docs.example.test", "uploads.plane.so"]);
	expect(imageRefs(html, "test", policy)).toEqual([
		{ kind: "asset", id: asset, display: `plane-asset:${asset}` },
		{
			kind: "attachment",
			path: attached,
			display: `https://api.plane.so${attached}`,
		},
		{ kind: "external", display: "https://docs.example.test/p?tab=INERT" },
		{ kind: "external", display: "https://uploads.plane.so/" },
		{
			kind: "external",
			display: "https://api.plane.so/api/v2/workspaces/test/projects/",
		},
	]);
	expect(htmlToText(html, "test")).not.toContain("INERT");
});
