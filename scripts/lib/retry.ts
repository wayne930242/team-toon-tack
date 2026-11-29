/**
 * Retry a source call on a transient network or server error. Depends on
 * nothing else in ttt, so the adapters can use it without importing
 * utils.ts.
 */

// Node and undici error codes, as whole upper-case words: Linear's errors
// echo the query, and a type name such as "IssueConnection" holds "ECONN"
// read case-insensitively
const TRANSIENT_CODES =
	/\b(ECONN[A-Z]+|ETIMEDOUT|ENETUNREACH|ENOTFOUND|EAI_AGAIN|UND_ERR\w*)\b/;
const TRANSIENT_WORDS =
	/\b(terminated|socket|fetch failed|other side closed|network|timeout|502|503|504)\b/i;

export function isTransientError(err: unknown): boolean {
	if (!err) return false;
	const e = err as {
		message?: unknown;
		cause?: { message?: unknown };
		raw?: { message?: unknown; cause?: { message?: unknown } };
		type?: unknown;
		status?: unknown;
	};
	const parts = [
		typeof e.message === "string" ? e.message : "",
		typeof e.cause?.message === "string" ? e.cause.message : "",
		typeof e.raw?.message === "string" ? e.raw.message : "",
		typeof e.raw?.cause?.message === "string" ? e.raw.cause.message : "",
		typeof e.type === "string" ? e.type : "",
	];
	const status = typeof e.status === "number" ? e.status : 0;
	if (status >= 500 && status < 600) return true;
	if (status === 429) return true;
	const text = parts.join(" ");
	return TRANSIENT_CODES.test(text) || TRANSIENT_WORDS.test(text);
}

export async function withRetry<T>(
	fn: () => Promise<T>,
	opts: { retries?: number; label?: string } = {},
): Promise<T> {
	const retries = opts.retries ?? 4;
	let lastErr: unknown;
	for (let attempt = 0; attempt <= retries; attempt++) {
		try {
			return await fn();
		} catch (err) {
			lastErr = err;
			if (!isTransientError(err) || attempt === retries) throw err;
			const delay = Math.min(2 ** attempt * 500, 8000) + Math.random() * 250;
			const msg = (err as { message?: string })?.message ?? String(err);
			if (opts.label) {
				process.stdout.write(
					`\n  [retry ${attempt + 1}/${retries}] ${opts.label}: ${msg.slice(0, 120)}\n`,
				);
			}
			await new Promise((r) => setTimeout(r, delay));
		}
	}
	throw lastErr;
}
