/**
 * Preloaded (`bun --preload`) into GitHub CLI runs: every fetch is refused,
 * so a run that tried the network instead of `gh` (the fake one on PATH)
 * fails loudly.
 */
globalThis.fetch = (async (input: RequestInfo | URL) => {
	throw new Error(`Unmocked fetch in a GitHub run: ${String(input)}`);
}) as unknown as typeof fetch;
