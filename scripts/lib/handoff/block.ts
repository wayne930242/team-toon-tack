/**
 * The handoff comment: a short summary for people (the next step, the
 * blockers) and a fenced `toon ttt-handoff` block for the next session.
 * Every value in the block was verified before it was built (verify.ts).
 * The marker is the block's ticket, head, and next step: a comment with the
 * same three is the same handoff, and a rerun posts nothing.
 */
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { decode } from "@toon-format/toon";
import type { SourceComment } from "../adapters/types.js";
import { encodeRiskDocument as encode } from "./risk-toon.js";

export interface HandoffTest {
	command: string;
	sha: string;
	result: "pass" | "fail";
}

export interface Handoff {
	ticket: string;
	/** A standalone forge ticket URL that the approved body is scoped to. */
	target?: string;
	/**
	 * The poster: the current user's owner identity (a forge login, an
	 * email elsewhere), the same identity commentAuthor gives its comment
	 */
	by: string;
	/** When the preview was built, ISO 8601 with the local offset */
	at: string;
	branch: string;
	/** origin/<branch> after a fetch */
	head: string;
	reviewed_head?: string;
	review?: string;
	risk?: string;
	tests: HandoffTest[];
	blockers: string[];
	next: string;
	pr?: number;
	order?: string;
	/** Posted with --release: the poster took back its claim */
	released?: boolean;
}

export const FENCE = "toon ttt-handoff";

/** The block's fields in the documented order, optional ones only when set. */
function fields(h: Handoff): Record<string, unknown> {
	return {
		ticket: h.ticket,
		...(h.target ? { target: h.target } : {}),
		by: h.by,
		at: h.at,
		branch: h.branch,
		head: h.head,
		...(h.reviewed_head ? { reviewed_head: h.reviewed_head } : {}),
		...(h.review ? { review: h.review } : {}),
		...(h.risk ? { risk: h.risk } : {}),
		tests: h.tests.map((t) => ({ ...t })),
		blockers: [...h.blockers],
		next: h.next,
		...(h.pr !== undefined ? { pr: h.pr } : {}),
		...(h.order ? { order: h.order } : {}),
		...(h.released ? { released: true } : {}),
	};
}

/** The comment body: summary lines, then the fenced block. */
export function handoffBody(h: Handoff): string {
	const blockers =
		h.blockers.length === 0
			? ["Blockers: none"]
			: ["Blockers:", ...h.blockers.map((b) => `- ${b}`)];
	return [
		`Handoff of ${h.ticket} by ${h.by} (${h.branch} @ ${h.head.slice(0, 12)})`,
		"",
		`Next: ${h.next}`,
		...blockers,
		"",
		`\`\`\`${FENCE}`,
		encode(fields(h)),
		"```",
		"",
	].join("\n");
}

/** What the preview shows and the post must match: a hash of the body. */
export function digestOf(body: string): string {
	return createHash("sha256").update(body, "utf8").digest("hex").slice(0, 16);
}

const BLOCK = new RegExp(
	`^\`\`\`${FENCE.replace(" ", "[ \\t]+")}[ \\t]*\\n([\\s\\S]*?)\\n\`\`\``,
	"gm",
);

/** The handoff blocks in one comment body that decode as one; others are skipped. */
export function parseHandoffs(body: string): Handoff[] {
	const found: Handoff[] = [];
	for (const match of body.replaceAll("\r\n", "\n").matchAll(BLOCK)) {
		try {
			const raw = decode(match[1]) as Record<string, unknown>;
			if (
				typeof raw.ticket !== "string" ||
				typeof raw.head !== "string" ||
				typeof raw.next !== "string"
			) {
				continue;
			}
			found.push({
				...(raw as unknown as Handoff),
				tests: Array.isArray(raw.tests) ? (raw.tests as HandoffTest[]) : [],
				blockers: Array.isArray(raw.blockers)
					? (raw.blockers as string[]).map(String)
					: [],
			});
		} catch {
			// Not a block ttt wrote: leave it out
		}
	}
	return found;
}

export function signedBy(
	c: SourceComment,
	by: unknown,
	author: string | undefined,
): boolean {
	return (
		typeof by === "string" &&
		by.length > 0 &&
		(c.viaApp === true || author?.toLowerCase() === by.toLowerCase())
	);
}

/**
 * The handoffs a ticket's comments carry, newest first, trusting only
 * blocks their comment's author signed: the author (`authorOf`, by default
 * the comment's `user`) is the block's `by` (case-insensitive), or the
 * GitHub App the token is installed as (`viaApp`), which posts on behalf of
 * every login. A block anyone else posted is ignored, so it can neither
 * pre-empt a real post's dedupe nor be read as a handoff.
 */
export function trustedHandoffs(
	comments: SourceComment[] = [],
	authorOf: (c: SourceComment) => string | undefined = (c) => c.user,
): Handoff[] {
	return comments
		.flatMap((c) => {
			const author = authorOf(c);
			return parseHandoffs(c.body).filter((h) => signedBy(c, h.by, author));
		})
		.reverse();
}

/**
 * True when the comment's block decodes to `h` again. @toon-format/toon
 * 2.1 misreads some text in a quoted value (an "[n]:" inside it), so such
 * a block would never be found again: no dedupe, no pickup.
 */
export function readsBack(h: Handoff): boolean {
	const found = parseHandoffs(handoffBody(h));
	return found.length === 1 && isDeepStrictEqual(fields(found[0]), fields(h));
}

/** The same handoff: ticket, head, and next step are equal. */
export function sameMarker(a: Handoff, b: Handoff): boolean {
	return (
		a.ticket === b.ticket &&
		a.target === b.target &&
		(a.target === undefined || a.by.toLowerCase() === b.by.toLowerCase()) &&
		a.head === b.head &&
		a.next === b.next &&
		a.risk === b.risk
	);
}

/** `<cmd> @ <sha> = <result>`, split at the last ` @ ` and the last ` = `. */
export function parseTestArg(
	arg: string,
): { command: string; sha: string; result: string } | null {
	const eq = arg.lastIndexOf(" = ");
	if (eq < 0) return null;
	const at = arg.lastIndexOf(" @ ", eq);
	if (at < 0) return null;
	const command = arg.slice(0, at).trim();
	const sha = arg.slice(at + 3, eq).trim();
	const result = arg.slice(eq + 3).trim();
	if (!command || !sha || !result) return null;
	return { command, sha, result };
}

/** Now as ISO 8601 with the machine's offset, seconds precision. */
export function localTimestamp(date = new Date()): string {
	const pad = (n: number) => String(Math.abs(n)).padStart(2, "0");
	const offset = -date.getTimezoneOffset();
	const sign = offset >= 0 ? "+" : "-";
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${pad(Math.trunc(offset / 60))}:${pad(offset % 60)}`;
}
