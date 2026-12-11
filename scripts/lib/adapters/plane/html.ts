import type { SourceImageRef } from "../types.js";
import { UUID } from "./ids.js";
import {
	display,
	EMPTY_URL_POLICY,
	PLANE_API_ORIGIN,
	type UrlPolicy,
} from "./urls.js";

const escaped: Record<string, string> = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
};
const encode = (text: string) => text.replace(/[&<>"]/g, (c) => escaped[c]);
const entities: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
};
function decode(text: string): string {
	return text.replace(
		/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,
		(match, entity: string) => {
			if (!entity.startsWith("#")) return entities[entity] ?? match;
			const hex = entity[1]?.toLowerCase() === "x";
			const n = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
			return n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff)
				? String.fromCodePoint(n)
				: "\ufffd";
		},
	);
}

export function textToHtml(text: string): string {
	const html: string[] = [];
	let fence: string[] | undefined;
	for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
		if (fence) {
			fence.push(line);
			if (line.startsWith("```")) {
				html.push(`<pre><code>${encode(fence.join("\n"))}</code></pre>`);
				fence = undefined;
			}
		} else if (line.startsWith("```")) fence = [line];
		else if (line) html.push(`<p>${encode(line)}</p>`);
	}
	if (fence) html.push(`<pre><code>${encode(fence.join("\n"))}</code></pre>`);
	return html.join("");
}

const tags =
	/<!--[\s\S]*?-->|<\/?[a-z][\w-]*(?:\s+(?:"[^"]*"|'[^']*'|[^<>"'])*?)?\s*\/?>/gi;
const imageTags = /^<(?:img|image-component)(?=\s|\/?>)/i;
const attributes = /([^\s=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

function imageRef(
	tag: string,
	slug: string,
	policy: UrlPolicy,
): SourceImageRef | undefined {
	if (!imageTags.test(tag)) return undefined;
	const attrs = tag.slice(
		tag.indexOf(" ") >= 0 ? tag.search(/\s/) : tag.search(/[\s>]/),
	);
	const entry = Array.from(attrs.matchAll(attributes)).find(
		([, key]) => key.toLowerCase() === "src",
	);
	const src = entry && decode(entry[2] ?? entry[3] ?? entry[4] ?? "");
	if (!src) return undefined;
	if (UUID.test(src))
		return { kind: "asset", id: src, display: `plane-asset:${src}` };
	try {
		const url = src.startsWith("/api/")
			? new URL(src, PLANE_API_ORIGIN)
			: new URL(src);
		const [
			,
			api,
			version,
			workspaces,
			workspace,
			collection,
			id,
			kind,
			item,
			attachments,
			attachment,
			end,
		] = url.pathname.split("/");
		if (
			url.origin === PLANE_API_ORIGIN &&
			!url.username &&
			!url.password &&
			api === "api" &&
			/^v[12]$/.test(version) &&
			workspaces === "workspaces" &&
			workspace === slug &&
			id &&
			UUID.test(id)
		) {
			if (collection === "assets" && kind === "" && item === undefined)
				return { kind: "asset", id, display: `plane-asset:${id}` };
			if (
				collection === "projects" &&
				kind === "work-items" &&
				item &&
				UUID.test(item) &&
				attachments === "attachments" &&
				attachment &&
				UUID.test(attachment) &&
				end === "" &&
				url.pathname.split("/").length === 12
			) {
				return {
					kind: "attachment",
					path: url.pathname,
					display: `${url.origin}${url.pathname}`,
				};
			}
		}
	} catch {
		/* An unrecognized src is display-only. */
	}
	// A scheme-relative URL needs a scheme to go through the URL policy.
	return {
		kind: "external",
		display: display(src.startsWith("//") ? `https:${src}` : src, policy),
	};
}

export function imageRefs(
	html: string,
	slug: string,
	policy = EMPTY_URL_POLICY,
): SourceImageRef[] {
	return Array.from(html.matchAll(tags)).flatMap(([tag]) => {
		const ref = imageRef(tag, slug, policy);
		return ref ? [ref] : [];
	});
}

export function decodedHtml(
	html: string,
	slug = "",
	policy = EMPTY_URL_POLICY,
): string {
	let text = "";
	let pre = false;
	let end = 0;
	const line = () => {
		if (text && !text.endsWith("\n")) text += "\n";
	};
	for (const match of html.matchAll(tags)) {
		const [tag] = match;
		text += decode(html.slice(end, match.index));
		end = match.index + tag.length;
		if (/^<pre(?:\s|>)/i.test(tag)) {
			line();
			pre = true;
		} else if (/^<\/pre\s*>/i.test(tag)) {
			pre = false;
			line();
		} else if (/^<br(?:\s|\/?>)/i.test(tag)) {
			if (pre) text += "\n";
			else line();
		} else if (!pre) {
			const ref = imageRef(tag, slug, policy);
			if (ref) {
				line();
				text += `![image](${ref.display})`;
				line();
			} else if (/^<\/(?:p|div|li|h[1-6]|blockquote)\s*>/i.test(tag)) line();
		}
	}
	return (text + decode(html.slice(end))).replace(/\r\n/g, "\n").trim();
}

export function htmlToText(
	html: string,
	slug = "",
	policy = EMPTY_URL_POLICY,
): string {
	return display(decodedHtml(html, slug, policy), policy);
}

export const canonical = (text: string, policy = EMPTY_URL_POLICY) =>
	htmlToText(textToHtml(text), "", policy);

export function fencesAdmissible(
	text: string,
	admissible: (fence: string) => boolean,
): boolean {
	let fence: string[] | undefined;
	for (const line of text.split("\n")) {
		if (fence) {
			fence.push(line);
			if (line.startsWith("```")) {
				if (!admissible(fence.join("\n"))) return false;
				fence = undefined;
			}
		} else if (line.startsWith("```")) fence = [line];
	}
	return !fence || admissible(fence.join("\n"));
}
