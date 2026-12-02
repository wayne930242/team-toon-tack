import { HandoffRefusal } from "./verify.js";

/** Keep the worker's line verbatim: it is copied from the ticket onto the slip. */
export function riskHead(line: unknown): string | undefined {
	if (typeof line !== "string" || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(line))
		return undefined;
	const m =
		/^(?:light|medium|heavy) @ ([0-9a-f]{40}) \| scope: ([^|]+) \| signals: (.+)$/u.exec(
			line,
		);
	if (!m || !m[2].trim() || [...m[2]].length > 160) return undefined;
	const signals = m[3].split("; ");
	if (
		signals.length > 6 ||
		signals.some((s) => !s.trim() || s.includes(";") || [...s].length > 80)
	)
		return undefined;
	return m[1];
}

export function checkRisk(line: string, head?: string): string {
	const sha = riskHead(line);
	if (!sha)
		throw new HandoffRefusal(
			'--risk must be "<light|medium|heavy> @ <sha40> | scope: <1–160 characters> | signals: <1–6 items of up to 80 characters, separated by ; >".',
			"usage",
		);
	if (head !== undefined && sha !== head)
		throw new HandoffRefusal(
			"--risk must name the same full SHA as --head.",
			"conflict",
		);
	return line;
}
