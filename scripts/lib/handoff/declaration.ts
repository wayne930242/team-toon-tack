import { decode, encode } from "@toon-format/toon";
import { riskHead } from "./risk.js";

export interface Declaration {
	ticket: string;
	by: string;
	at: string;
	risk: string;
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
