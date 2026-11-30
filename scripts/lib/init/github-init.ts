/**
 * GitHub initialization: one repository, through its chosen auth path.
 */

import type { Config, GitHubSourceConfig, LocalConfig } from "../../utils.js";
import { ForgeLabelApi } from "../adapters/forge/labels.js";
import {
	defaultForgeKey,
	type ForgeRepo,
} from "../adapters/forge/ticket-ref.js";
import { GitHubAdapter } from "../adapters/github-adapter.js";
import { legacyResult } from "../machine/index.js";
import {
	authFields,
	forgeLabelsConfig,
	forgeStatusTransitions,
	forgeUsers,
	initTransport,
	keyOf,
	writeForgeWorkspace,
} from "./forge-init.js";
import {
	forgeKeyArg,
	forgeRepoArg,
	initLabelBindings,
} from "./forge-prompts.js";
import type { InitOptions, InitPaths } from "./types.js";

export async function initGitHub(
	options: InitOptions,
	paths: InitPaths,
): Promise<void> {
	const host = options.host?.trim() || "github.com";
	const project = await forgeRepoArg(options, host);
	const key = forgeKeyArg(options.key ?? defaultForgeKey(project));
	const repo: ForgeRepo = { provider: "github", host, project, key };
	const { transport, auth, via } = initTransport(
		"github",
		host,
		options,
		paths.envPath,
	);
	const adapter = new GitHubAdapter(repo, {}, transport);

	const labelApi = new ForgeLabelApi(repo, transport);
	const log = options.json ? console.error : console.log;
	log(`\n📡 Reading ${project} on ${host} through ${via}...`);
	// gh missing, not logged in, or a repo this login cannot read stops init.
	// With --user there is no logged-in user to read: an installation token
	// has none (GET /user answers 403), so the repo read is the check
	const named = options.user?.trim();
	const me = named ? undefined : await adapter.currentLogin();
	await adapter.validateConnection();
	const [users, labels] = await Promise.all([
		adapter.getUsers(project),
		labelApi.list(),
	]);
	log(me ? `  Logged in as: ${me.login}` : `  User (--user): ${named}`);
	log(`  Assignable users: ${users.length}`);
	log(`  Labels: ${labels.length}`);

	const bindings = await initLabelBindings(labelApi, labels, options, false);
	const inProgress = bindings.in_progress?.name;
	const inReview = bindings.in_review?.name;

	const login = named || (me?.login ?? "");
	const { users: usersConfig, userKey } = forgeUsers(users, me, login);
	const labelsConfig = forgeLabelsConfig(labels);

	const mapped: GitHubSourceConfig["labels"] = {
		...(inProgress ? { in_progress: inProgress } : {}),
		...(inReview ? { in_review: inReview } : {}),
	};
	const statusTransitions = forgeStatusTransitions(inProgress, inReview);
	const repoName = project.split("/").pop() ?? project;
	const teamKey = keyOf(repoName);
	const config: Config = {
		source: {
			type: "github",
			github: {
				host,
				repo: project,
				key,
				labels: mapped,
				...(options.appSlug ? { app_slug: options.appSlug } : {}),
			},
		},
		teams: { [teamKey]: { id: project, name: repoName } },
		users: usersConfig,
		labels: labelsConfig,
		status_transitions: statusTransitions,
	};
	const localConfig: LocalConfig = {
		current_user: userKey,
		team: teamKey,
		completion_mode: "simple",
		status_source: "remote",
		...authFields(auth),
	};

	await writeForgeWorkspace(
		paths,
		config,
		localConfig,
		options.interactive ?? true,
		log,
	);
	if (options.json) {
		// pi-team-work reads this object: --json keeps its shape
		legacyResult({
			source: "github",
			host,
			repo: project,
			user: login,
			labels: bindings,
		});
		return;
	}

	console.log("\n✅ Initialization complete!\n");
	console.log("Configuration summary:");
	console.log("  Source: GitHub");
	console.log(`  Repository: ${project} on ${host}`);
	console.log(
		`  Tickets: ${key}-<number> (also 42, '#42', ${project}#42, or the issue URL)`,
	);
	console.log(`  User: ${login}`);
	console.log(
		`  In Progress label: ${inProgress ?? "(none: claim is refused until source.github.labels.in_progress is set)"}`,
	);
	console.log(
		`  In Review label: ${inReview ?? "(none: order review is refused until source.github.labels.in_review is set)"}`,
	);
	console.log("\nNext steps:");
	console.log("  1. Run sync: ttt sync");
	console.log(`  2. Read a ticket: ttt show ${key}-1 --remote`);
	if (inProgress) console.log(`  3. Claim one: ttt claim ${key}-1`);
}
