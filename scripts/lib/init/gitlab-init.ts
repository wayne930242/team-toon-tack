/**
 * GitLab initialization: one project's plain issues, through its chosen
 * auth path. Whether an issue keeps several assignees comes from the plan of
 * the project's namespace; unknown is one, so a claim never replaces an
 * assignee.
 */

import type { Config, GitLabSourceConfig, LocalConfig } from "../../utils.js";
import { ForgeLabelApi } from "../adapters/forge/labels.js";
import {
	defaultForgeKey,
	type ForgeRepo,
} from "../adapters/forge/ticket-ref.js";
import { GitLabAdapter } from "../adapters/gitlab-adapter.js";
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
	forgeProjectArg,
	initLabelBindings,
} from "./forge-prompts.js";
import type { InitOptions, InitPaths } from "./types.js";

export async function initGitLab(
	options: InitOptions,
	paths: InitPaths,
): Promise<void> {
	const host = options.host?.trim() || "gitlab.com";
	const project = await forgeProjectArg(options, host);
	const key = forgeKeyArg(options.key ?? defaultForgeKey(project));
	const repo: ForgeRepo = { provider: "gitlab", host, project, key };
	const { transport, auth, via } = initTransport(
		"gitlab",
		host,
		options,
		paths.envPath,
	);
	const adapter = new GitLabAdapter(repo, {}, transport);

	const labelApi = new ForgeLabelApi(repo, transport);
	const log = options.json ? console.error : console.log;
	log(`\n📡 Reading ${project} on ${host} through ${via}...`);
	// glab missing, not logged in, or a project this login cannot read stops init
	const me = await adapter.currentLogin();
	const info = await adapter.readProject();
	const [users, labels, multiAssignee] = await Promise.all([
		adapter.getUsers(project),
		labelApi.list(),
		adapter.multiAssigneePlan(info),
	]);
	log(`  Logged in as: ${me.username}`);
	log(`  Project users: ${users.length}`);
	log(`  Labels: ${labels.length}`);
	log(
		`  Assignees per issue: ${multiAssignee ? "several" : "one (claims refuse a ticket assigned to someone else)"}`,
	);

	const bindings = await initLabelBindings(labelApi, labels, options, true);
	const inProgress = bindings.in_progress?.name;
	const inReview = bindings.in_review?.name;
	const canceled = bindings.canceled?.name;

	const login = options.user?.trim() || me.username;
	const { users: usersConfig, userKey } = forgeUsers(
		users,
		{ id: me.id, login: me.username },
		login,
	);
	const mapped: GitLabSourceConfig["labels"] = {
		...(inProgress ? { in_progress: inProgress } : {}),
		...(inReview ? { in_review: inReview } : {}),
		...(canceled ? { canceled } : {}),
	};
	const name = project.split("/").pop() ?? project;
	const teamKey = keyOf(name);
	const config: Config = {
		source: {
			type: "gitlab",
			gitlab: {
				host,
				project,
				key,
				labels: mapped,
				multi_assignee: multiAssignee,
			},
		},
		teams: { [teamKey]: { id: String(info.id), name } },
		users: usersConfig,
		labels: forgeLabelsConfig(labels),
		status_transitions: forgeStatusTransitions(inProgress, inReview),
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
			source: "gitlab",
			host,
			project,
			user: login,
			labels: bindings,
		});
		return;
	}

	console.log("\n✅ Initialization complete!\n");
	console.log("Configuration summary:");
	console.log("  Source: GitLab (preview)");
	console.log(`  Project: ${project} on ${host}`);
	console.log(
		`  Tickets: ${key}-<IID> (also 42, '#42', ${project}#42, or the issue URL)`,
	);
	console.log(`  User: ${login}`);
	const none = (key: string, what: string) =>
		`(none: ${what} is refused until source.gitlab.labels.${key} is set)`;
	console.log(
		`  In Progress label: ${inProgress ?? none("in_progress", "claim")}`,
	);
	console.log(
		`  In Review label: ${inReview ?? none("in_review", "order review")}`,
	);
	console.log(`  Canceled label: ${canceled ?? none("canceled", "cancel")}`);
	console.log("\nNext steps:");
	console.log("  1. Run sync: ttt sync");
	console.log(`  2. Read a ticket: ttt show ${key}-1 --remote`);
	if (inProgress) console.log(`  3. Claim one: ttt claim ${key}-1`);
}
