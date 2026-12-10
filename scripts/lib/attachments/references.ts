import type { SourceAttachment } from "../adapters/types.js";

export interface Reference {
	url: string;
	name?: string;
}

/** Markdown destinations, reference links, HTML embeds, and pasted upload URLs. Never render HTML. */
export function references(
	body: string,
	listed: readonly SourceAttachment[] = [],
): Reference[] {
	const found = new Map<string, Reference>();
	const add = (url: string, name?: string) => {
		url = url.replace(/&amp;/g, "&").replace(/\\([()])/g, "$1");
		if (url && !url.startsWith("#") && !found.has(url))
			found.set(url, { url, name });
	};
	for (const a of listed) add(a.url, a.title);
	const defs = new Map<string, string>();
	const text = body
		.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[ \t]*$/gm, "")
		.replace(
			/^ {0,3}\[([^\]]+)\]:\s*(?:<([^>\n]+)>|(\S+)).*$/gm,
			(_, key, angle, plain) => {
				defs.set(key.toLowerCase(), angle ?? plain);
				return "";
			},
		);
	const tokens =
		/!?\[([^\]\n]*)\]\(\s*(?:<([^>\n]+)>|((?:\\[()]|\([^()\s]*\)|[^\s()])+))(?:\s+["'][^\n]*?["'])?\s*\)|!?\[([^\]\n]+)\](?:\[([^\]\n]*)\])?|<(?:img|a|video|source|audio)\b[^>]*>|(?:https?|file):\/\/[^\s<>"'`)\]]+|(?:^|(?<=\s))(?:\.\.?\/|\.ttt\/|attachments\/|uploads\/|\/|[a-z]:[\\/])[^\s<>"'`)\]]+/gim;
	for (const m of text.matchAll(tokens)) {
		if (m[2] || m[3]) add(m[2] ?? m[3], m[1]);
		else if (m[4]) {
			const url = defs.get((m[5] || m[4]).toLowerCase());
			if (url) add(url, m[4]);
		} else if (m[0].startsWith("<")) {
			const attr =
				/\s(?:src|href)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(m[0]);
			if (attr) add(attr[1] ?? attr[2] ?? attr[3]);
		} else add(m[0].replace(/[.,;]+$/, ""));
	}
	return [...found.values()];
}

/** A display URL is not a signed download URL. Keep query strings, userinfo and fragments off disk and stdout. */
export function displayUrl(raw: string): string {
	try {
		const u = new URL(raw);
		if (u.protocol === "https:" || u.protocol === "http:")
			return `${u.origin}${u.pathname}`;
		if (u.protocol === "file:") return `file://${u.pathname}`;
		return `[${u.protocol.slice(0, -1)} link]`;
	} catch {
		return raw.split(/[?#]/, 1)[0];
	}
}
