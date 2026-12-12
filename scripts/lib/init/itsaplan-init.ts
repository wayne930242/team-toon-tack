/**
 * It's a Plan initialization: one project of an instance, read through its
 * REST API with a personal API key that ttt reads from an environment
 * variable (or .ttt/.env) and never writes.
 */
import fs from "node:fs/promises";
import type {
	Config,
	ItsaplanSourceConfig,
	LocalConfig,
	StatusTransitions,
	UserConfig,
} from "../../utils.js";
import { envValue } from "../adapters/forge/auth.js";
import {
	ItsaplanAdapter,
	type ItsaplanTarget,
	itsaplanClient,
} from "../adapters/itsaplan-adapter.js";
import {
	DEFAULT_ITSAPLAN_KEY_ENV,
	type ItsaplanColumn,
	type ItsaplanScaffold,
	type ItsaplanUser,
	itsaplanBaseUrl,
} from "../adapters/itsaplan-client.js";
import { TttError } from "../machine/index.js";
import { input, select } from "../machine/prompt.js";
import { formatTodoStatus } from "../status-helpers.js";
import { availableLabelKey, keyOf } from "./forge-init.js";
import { selectLabelFilter, selectStatusSource } from "./prompts.js";
import type { InitOptions, InitPaths } from "./types.js";

/**
 * Which column claim, done, and review move to, from the columns' state
 * types: the first unstarted (else backlog) one is Todo, the first started
 * one In Progress, a later started one named like review or test the
 * testing status, and the first completed one Done.
 */
export function itsaplanTransitions(
	columns: Pick<ItsaplanColumn, "name" | "stateType" | "position">[],
): StatusTransitions {
	const ordered = [...columns].sort((a, b) => a.position - b.position);
	if (ordered.length === 0) {
		throw new TttError("refused", "The It's a Plan project has no columns.");
	}
	const todo =
		ordered.find((c) => c.stateType === "unstarted") ??
		ordered.find((c) => c.stateType === "backlog");
	const started = ordered.filter((c) => c.stateType === "started");
	const done = ordered.find((c) => c.stateType === "completed");
	const testing =
		started.slice(1).find((c) => /review|test|qa/i.test(c.name)) ?? started[1];
	return {
		todo: todo?.name ?? ordered[0].name,
		in_progress: started[0]?.name ?? ordered[0].name,
		done: done?.name ?? ordered[ordered.length - 1].name,
		...(testing ? { testing: testing.name } : {}),
	};
}

/** config.toon's users: the project's members, keyed by username or email. */
export function itsaplanUsers(
	scaffold: ItsaplanScaffold,
): Record<string, UserConfig> {
	const users: Record<string, UserConfig> = Object.create(null);
	for (const member of scaffold.assignees.filter((a) => a.kind === "member")) {
		const base = keyOf(member.username || member.email.split("@")[0] || "user");
		let key = base;
		for (let i = 2; Object.hasOwn(users, key); i++) key = `${base}_${i}`;
		users[key] = {
			id: member.userId,
			email: member.email,
			displayName: member.name,
			...(member.username ? { login: member.username } : {}),
		};
	}
	return users;
}

/** config.toon for the project `scaffold` describes. */
export function itsaplanConfig(
	target: Pick<ItsaplanTarget, "baseUrl" | "webUrl">,
	scaffold: ItsaplanScaffold,
	transitions: StatusTransitions,
): Config {
	const { project } = scaffold;
	const source: ItsaplanSourceConfig = {
		base_url: target.baseUrl,
		project: project.ref,
		key: project.key,
		...(target.webUrl ? { web_url: target.webUrl } : {}),
	};
	const labels: NonNullable<Config["labels"]> = Object.create(null);
	for (const label of scaffold.labels) {
		labels[availableLabelKey(labels, label.name)] = {
			id: String(label.id),
			name: label.name,
			...(label.color ? { color: label.color } : {}),
		};
	}
	const statuses: NonNullable<Config["statuses"]> = Object.create(null);
	for (const column of [...scaffold.columns].sort(
		(a, b) => a.position - b.position,
	)) {
		let key = keyOf(column.name);
		for (let i = 2; Object.hasOwn(statuses, key); i++)
			key = `${keyOf(column.name)}_${i}`;
		statuses[key] = { name: column.name, type: column.stateType };
	}
	return {
		source: { type: "itsaplan", itsaplan: source },
		teams: { [keyOf(project.key)]: { id: project.ref, name: project.name } },
		users: itsaplanUsers(scaffold),
		labels: { ...labels },
		statuses: { ...statuses },
		status_transitions: transitions,
	};
}

/** The config key of the member the key acts as, or of `--user`. */
function currentUserKey(
	users: Record<string, UserConfig>,
	me: ItsaplanUser,
	wanted: string | undefined,
): string {
	const needle = (wanted ?? me.email).toLowerCase();
	const found = Object.entries(users).find(
		([key, user]) =>
			key === needle ||
			user.email.toLowerCase() === needle ||
			user.login?.toLowerCase() === needle ||
			(!wanted && user.id === me.id),
	);
	if (!found) {
		throw new TttError(
			"not_found",
			wanted
				? `--user ${wanted} is not a member of the project: use a member's email or username.`
				: `The key's user (${me.email}) is not a member of the project: pass --user <email>.`,
		);
	}
	return found[0];
}

async function askBaseUrl(options: InitOptions): Promise<string> {
	if (options.baseUrl) return itsaplanBaseUrl(options.baseUrl);
	if (!options.interactive) {
		throw new TttError(
			"usage",
			"--base-url is required: the It's a Plan API root, e.g. https://plan.example.com/api.",
		);
	}
	return itsaplanBaseUrl(
		await input({
			message: "It's a Plan API root (e.g. https://plan.example.com/api):",
		}),
	);
}

async function askProject(
	options: InitOptions,
	adapter: { listProjects: () => Promise<{ ref: string; name: string }[]> },
): Promise<string> {
	if (options.project) return options.project.trim();
	if (!options.interactive) {
		throw new TttError(
			"usage",
			"--project is required: the project's ref, <team>.<KEY> (e.g. acme.MKT).",
		);
	}
	const projects = await adapter.listProjects();
	if (projects.length === 0) {
		throw new TttError(
			"not_found",
			"The API key's user is a member of no It's a Plan project.",
		);
	}
	return select({
		message: "Select the project:",
		choices: projects.map((p) => ({
			name: `${p.name} (${p.ref})`,
			value: p.ref,
		})),
	});
}

export async function initItsaplan(
	options: InitOptions,
	paths: InitPaths,
): Promise<void> {
	const baseUrl = await askBaseUrl(options);
	const webUrl = options.webUrl ? itsaplanBaseUrl(options.webUrl) : undefined;
	const keyEnv = options.apiKeyEnv ?? DEFAULT_ITSAPLAN_KEY_ENV;
	if (!envValue(keyEnv, paths.envPath)?.trim()) {
		throw new TttError(
			"auth",
			`${options.apiKeyEnv ? "The variable --api-key-env names" : keyEnv} is empty: ttt reads the It's a Plan API key from it (the environment or .ttt/.env) and takes no key flag. Create a key under Account settings → API keys.`,
		);
	}
	const client = itsaplanClient(baseUrl, keyEnv, paths.envPath);
	console.log(`\n📡 Reading It's a Plan at ${client.host}...`);
	const me = await client.me();
	const ref = await askProject(options, {
		listProjects: () => client.projects(),
	});
	const scaffold = await client.scaffold(ref);
	const target: ItsaplanTarget = {
		baseUrl,
		project: scaffold.project.ref,
		key: scaffold.project.key,
		...(webUrl ? { webUrl } : {}),
	};
	// The portable settings name the project; the instance must answer for it
	const portable = options.portable?.source.itsaplan;
	if (portable && portable.project !== scaffold.project.ref) {
		throw new TttError(
			"refused",
			`The instance answers project ${scaffold.project.ref}, not ${portable.project} as project.toon names.`,
		);
	}
	const adapter = new ItsaplanAdapter(client, target);
	const members = scaffold.assignees.filter((a) => a.kind === "member");
	console.log(`  Signed in as: ${me.name} <${me.email}>`);
	console.log(`  Project: ${scaffold.project.name} (${scaffold.project.ref})`);
	console.log(`  Columns: ${scaffold.columns.map((c) => c.name).join(", ")}`);
	console.log(`  Members: ${members.length}`);
	console.log(`  Labels: ${scaffold.labels.length}`);

	const transitions =
		options.portable?.status_transitions ??
		itsaplanTransitions(scaffold.columns);
	const config = itsaplanConfig(target, scaffold, transitions);
	const userKey = currentUserKey(config.users, me, options.user);
	const labelFilter = options.portable
		? undefined
		: await selectLabelFilter(
				(await adapter.getLabels(ref)).map((l) => ({
					id: l.id,
					name: l.name,
					color: l.color,
				})),
				options,
			);
	const statusSource = options.portable
		? (options.portable.status_source ?? "remote")
		: await selectStatusSource(options);
	const localConfig: LocalConfig = {
		current_user: userKey,
		team: Object.keys(config.teams)[0],
		completion_mode: "simple",
		status_source: statusSource,
		...(labelFilter ? { labels: labelFilter } : {}),
		...(keyEnv !== DEFAULT_ITSAPLAN_KEY_ENV
			? { itsaplan_api_key_env: keyEnv }
			: {}),
	};

	console.log("\n📝 Writing configuration files...");
	await fs.mkdir(paths.baseDir, { recursive: true });
	await paths.persist(config, localConfig);

	console.log("\n✅ Initialization complete!\n");
	console.log("Configuration summary:");
	console.log("  Source: It's a Plan");
	console.log(`  API: ${baseUrl} (key from ${keyEnv})`);
	console.log(`  Project: ${scaffold.project.name} (${scaffold.project.ref})`);
	console.log(`  Tickets: ${target.key}-<number> (also 42 or '#42')`);
	console.log(`  User: ${config.users[userKey].displayName}`);
	console.log("  Status mappings:");
	console.log(`    Todo: ${formatTodoStatus(transitions.todo)}`);
	console.log(`    In Progress: ${transitions.in_progress}`);
	console.log(`    Done: ${transitions.done}`);
	if (transitions.testing) console.log(`    Testing: ${transitions.testing}`);
	console.log("\nNext steps:");
	console.log("  1. Run sync: ttt sync");
	console.log(`  2. Claim a ticket: ttt claim ${target.key}-1`);
}
