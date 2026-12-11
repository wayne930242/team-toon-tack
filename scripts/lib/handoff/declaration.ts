import { decode, encode } from "@toon-format/toon";
import type { SourceComment } from "../adapters/types.js";
import { parseHandoffs, signedBy } from "./block.js";
import { riskHead } from "./risk.js";

export interface Declaration {
	ticket: string;
	by: string;
	at: string;
	risk: string;
}

/** Source creation time, never the timestamp supplied by a preview. For tied times keep the last source comment. */
export function latestRisk(
	ticket: string,
	comments: readonly SourceComment[] = [],
	authorOf: (c: SourceComment) => string | undefined = (c) => c.user,
	sourceId?: string,
): string | undefined {
	let latest: { time: number; risk: string } | undefined;
	for (const c of comments) {
		if (c.authorUnproven) continue;
		const time = Date.parse(c.createdAt) || 0;
		if (latest && time < latest.time) continue;
		const d = parseDeclaration(c.body);
		const blocks = d
			? [d]
			: parseHandoffs(c.body).filter(
					(h) => typeof h.risk === "string" && riskHead(h.risk) === h.head,
				);
		for (const b of blocks) {
			if (
				(b.ticket === ticket || b.ticket === sourceId) &&
				typeof b.risk === "string" &&
				riskHead(b.risk) &&
				signedBy(c, b.by, authorOf(c))
			)
				latest = { time, risk: b.risk };
		}
	}
	return latest?.risk;
}

export function declarationBody(d: Declaration): string {
	return [
		`Risk declaration for ${d.ticket}`,
		"",
		"```toon ttt-declaration",
		encode({ declaration: [{ ...d }] }),
		"```",
		"",
	].join("\n");
}

export function parseDeclaration(body: string): Declaration | undefined {
	const match = /^```toon ttt-declaration\n([\s\S]*?)\n```$/m.exec(
		body.replaceAll("\r\n", "\n"),
	);
	if (!match) return undefined;
	try {
		const raw = decode(match[1]) as { declaration?: unknown[] };
		const d = raw?.declaration?.[0] as Partial<Declaration> | undefined;
		if (
			typeof d?.ticket === "string" &&
			typeof d.by === "string" &&
			typeof d.at === "string" &&
			typeof d.risk === "string" &&
			riskHead(d.risk)
		)
			return { ticket: d.ticket, by: d.by, at: d.at, risk: d.risk };
	} catch {
		/* Not a declaration written by ttt. */
	}
	return undefined;
}
