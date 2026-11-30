/**
 * Live check of the GitLab source against real GitLab, through glab with
 * the login it holds (GITLAB_TOKEN with the api scope, or 'glab auth
 * login'); GITLAB_HOST picks a self-managed host.
 *
 *   GITLAB_TOKEN=<token> bun live/gitlab.live.ts --slice 3   # plain issues
 *   GITLAB_TOKEN=<token> bun live/gitlab.live.ts --slice 7   # a work order through an MR description
 *
 * Each slice's check lives in live/gitlab-slice<n>.ts; every sandbox project
 * it creates in the token owner's namespace is deleted in a finally, and
 * the run ends by checking that no ttt-live- project remains.
 */
import { liveProjects } from "./gitlab-sandbox.js";
import { gitlabSliceThree } from "./gitlab-slice3.js";
import { gitlabSliceSeven } from "./gitlab-slice7.js";
import { check, fail } from "./harness.js";

async function main(): Promise<void> {
	const at = process.argv.indexOf("--slice");
	const slice = at >= 0 ? process.argv[at + 1] : undefined;
	if (slice === "3") {
		await gitlabSliceThree();
	} else if (slice === "7") {
		await gitlabSliceSeven();
	} else {
		fail("Usage: bun live/gitlab.live.ts --slice 3|7");
	}
	const left = liveProjects();
	check(left.length === 0, `no ttt-live- project remains (${left.length})`);
	console.log(`\nGitLab live check slice ${slice} passed.`);
}

try {
	await main();
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
}
