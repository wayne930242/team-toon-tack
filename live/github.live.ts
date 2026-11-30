/**
 * Live check of the GitHub source against real GitHub, through the gh
 * logged in on this machine.
 *
 *   bun live/github.live.ts --slice 1   # reads, then Skald read-only
 *   bun live/github.live.ts --slice 2   # writes and the claim protocol
 *   bun live/github.live.ts --slice 4   # headless init with a token, --toon reads
 *   bun live/github.live.ts --slice 5   # ttt handoff: preview, post, rerun, --release
 *   bun live/github.live.ts --slice 7   # a work order handed off through a PR description
 *
 * Each slice's check lives in live/github-slice<n>.ts; every sandbox repo
 * it creates is deleted in a finally, and the run ends by checking that no
 * ttt-live- repo remains.
 */
import { skaldReadOnly, sliceOne } from "./github-slice1.js";
import { sliceTwo } from "./github-slice2.js";
import { sliceFour } from "./github-slice4.js";
import { sliceFive } from "./github-slice5.js";
import { sliceSeven } from "./github-slice7.js";
import { check, fail } from "./harness.js";
import { liveRepos } from "./sandbox.js";

async function main(): Promise<void> {
	const at = process.argv.indexOf("--slice");
	const slice = at >= 0 ? process.argv[at + 1] : undefined;
	if (slice === "1") {
		sliceOne();
		skaldReadOnly();
	} else if (slice === "2") {
		await sliceTwo();
	} else if (slice === "4") {
		sliceFour();
	} else if (slice === "5") {
		sliceFive();
	} else if (slice === "7") {
		sliceSeven();
	} else {
		fail("Usage: bun live/github.live.ts --slice 1|2|4|5|7");
	}
	const left = liveRepos();
	check(left.length === 0, `no ttt-live- repo remains (${left.length})`);
	console.log(`\nLive check slice ${slice} passed.`);
}

try {
	await main();
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
}
