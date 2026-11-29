/**
 * Live check of the GitHub source against real GitHub, through the gh
 * logged in on this machine.
 *
 *   bun live/github.live.ts --slice 1
 *
 * Each slice's check lives in live/github-slice<n>.ts; every sandbox repo
 * it creates is deleted in a finally, and the run ends by checking that no
 * ttt-live- repo remains.
 */
import { skaldReadOnly, sliceOne } from "./github-slice1.js";
import { check, fail } from "./harness.js";
import { liveRepos } from "./sandbox.js";

function main(): void {
	const at = process.argv.indexOf("--slice");
	const slice = at >= 0 ? process.argv[at + 1] : undefined;
	if (slice !== "1") {
		fail(
			"Usage: bun live/github.live.ts --slice 1 (later slices arrive with their code)",
		);
	}
	sliceOne();
	skaldReadOnly();
	const left = liveRepos();
	check(left.length === 0, `no ttt-live- repo remains (${left.length})`);
	console.log("\nLive check slice 1 passed.");
}

try {
	main();
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
}
