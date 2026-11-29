/**
 * GitHub initialization: one repository, read through the logged-in GitHub
 * CLI. ttt never reads the token, and never creates a label.
 */
import fs from "node:fs/promises";
import { encode } from "@toon-format/toon";
import type {
	Config,
	GitHubSourceConfig,
	LocalConfig,
	StatusTransitions,
	UserConfig,
} from "../../utils.js";
import { CLOSED, OPEN } from "../adapters/forge/status-map.js";
import {
	defaultForgeKey,
	type ForgeRepo,
} from "../adapters/forge/ticket-ref.js";
import { GhCliTransport } from "../adapters/forge/transport.js";
import { GitHubAdapter } from "../adapters/github-adapter.js";
import { updateGitignore, writeConfigFile } from "./file-ops.js";
import {
	forgeKeyArg,
	forgeRepoArg,
	selectForgeLabel,
} from "./forge-prompts.js";
import type { InitOptions, InitPaths } from "./types.js";

const keyOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "_");

export async function initGitHub(
	options: InitOptions,
	paths: InitPaths,
): Promise<void> {
	const host = options.host?.trim() || "github.com";
	const project = await forgeRepoArg(options);
	const key = forgeKeyArg(options.key ?? defaultForgeKey(project));
	const repo: ForgeRepo = { provider: "github", host, project, key };
	const adapter = new GitHubAdapter(repo, {}, new GhCliTransport(host));

	console.log(`\n📡 Reading ${project} on ${host} through gh...`);
	// gh missing, not logged in, or a repo this login cannot read stops init
	const me = await adapter.currentLogin();
	await adapter.validateConnection();
	const [users, labels] = await Promise.all([
		adapter.getUsers(project),
		adapter.getLabels(project),
	]);
	console.log(`  Logged in as: ${me.login}`);
	console.log(`  Assignable users: ${users.length}`);
	console.log(`  Labels: ${labels.length}`);

	const inProgress = await selectForgeLabel(
		labels,
		{ name: "--in-progress-label", value: options.inProgressLabel },
		"In Progress",
		options,
	);
	const inReview = await selectForgeLabel(
		labels,
		{ name: "--in-review-label", value: options.inReviewLabel },
		"In Review",
		options,
	);

	const login = options.user?.trim() || me.login;
	const usersConfig: Record<string, UserConfig> = {};
	for (const user of users) {
		usersConfig[keyOf(user.login ?? user.id)] = {
			id: user.id,
			login: user.login,
			email: "",
			displayName: user.displayName,
		};
	}
	const userKey = keyOf(login);
	if (!usersConfig[userKey]) {
		usersConfig[userKey] = {
			id: login === me.login ? String(me.id) : login,
			login,
			email: "",
			displayName: login,
		};
	}

	const labelsConfig: NonNullable<Config["labels"]> = {};
	for (const label of labels) {
		labelsConfig[keyOf(label.name)] = {
			id: label.id,
			name: label.name,
			color: label.color,
		};
	}

	const mapped: GitHubSourceConfig["labels"] = {
		...(inProgress ? { in_progress: inProgress } : {}),
		...(inReview ? { in_review: inReview } : {}),
	};
	// Without a mapped label there is no In Progress: claim refuses there
	const statusTransitions: StatusTransitions = {
		todo: OPEN,
		in_progress: inProgress ?? "",
		done: CLOSED,
		...(inReview ? { testing: inReview } : {}),
	};
	const repoName = project.split("/").pop() ?? project;
	const teamKey = keyOf(repoName);
	const config: Config = {
		source: {
			type: "github",
			github: { host, repo: project, key, labels: mapped },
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
	};

	console.log("\n📝 Writing configuration files...");
	await fs.mkdir(paths.baseDir, { recursive: true });
	await writeConfigFile(paths.configPath, encode(config));
	console.log(`  ✓ ${paths.configPath}`);
	await writeConfigFile(paths.localPath, encode(localConfig));
	console.log(`  ✓ ${paths.localPath}`);
	await updateGitignore(".ttt", options.interactive ?? true);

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
