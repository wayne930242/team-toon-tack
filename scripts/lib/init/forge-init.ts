/**
 * What the forge init flows (GitHub, GitLab) share: config users keyed by
 * login, the repo's labels, status transitions from the mapped labels, and
 * writing config.toon and local.toon.
 */
import fs from "node:fs/promises";
import { encode } from "@toon-format/toon";
import type {
	Config,
	LocalConfig,
	StatusTransitions,
	UserConfig,
} from "../../utils.js";
import {
	DEFAULT_TOKEN_ENV,
	envValue,
	type ForgeAuth,
	forgeTransport,
} from "../adapters/forge/auth.js";
import { CLOSED, OPEN } from "../adapters/forge/status-map.js";
import type { ForgeProvider } from "../adapters/forge/token-transport.js";
import type { ForgeTransport } from "../adapters/forge/transport.js";
import type { SourceLabel, SourceUser } from "../adapters/types.js";
import { updateGitignore, writeConfigFile } from "./file-ops.js";
import type { InitOptions, InitPaths } from "./types.js";

/** A config key for a login, label, or repo name. */
export const keyOf = (name: string) =>
	name.toLowerCase().replace(/[^a-z0-9]/g, "_");

/**
 * Config users from the forge's assignable users, keyed by login, with
 * `login` (the current user) added when the forge did not list it.
 */
export function forgeUsers(
	users: SourceUser[],
	me: { id: number; login: string } | undefined,
	login: string,
): { users: Record<string, UserConfig>; userKey: string } {
	const config: Record<string, UserConfig> = {};
	for (const user of users) {
		config[keyOf(user.login ?? user.id)] = {
			id: user.id,
			login: user.login,
			email: "",
			displayName: user.displayName,
		};
	}
	const userKey = keyOf(login);
	if (!config[userKey]) {
		config[userKey] = {
			id: me && login === me.login ? String(me.id) : login,
			login,
			email: "",
			displayName: login,
		};
	}
	return { users: config, userKey };
}

/** Distinct names can normalize to the same key (including non-ASCII labels). */
export function availableLabelKey(
	labels: NonNullable<Config["labels"]>,
	name: string,
) {
	const base = keyOf(name);
	let key = base;
	for (let i = 2; Object.hasOwn(labels, key); i++) key = `${base}_${i}`;
	return key;
}

/** config.toon's labels: the repo's own, by key. */
export function forgeLabelsConfig(
	labels: SourceLabel[],
): NonNullable<Config["labels"]> {
	const config: NonNullable<Config["labels"]> = Object.create(null);
	for (const label of labels) {
		config[availableLabelKey(config, label.name)] = {
			id: label.id,
			name: label.name,
			color: label.color,
		};
	}
	return config;
}

/** Without a mapped label there is no In Progress: claim refuses there. */
export function forgeStatusTransitions(
	inProgress: string | undefined,
	inReview: string | undefined,
): StatusTransitions {
	return {
		todo: OPEN,
		in_progress: inProgress ?? "",
		done: CLOSED,
		...(inReview ? { testing: inReview } : {}),
	};
}

/** Write config.toon and local.toon (private), and ignore .ttt in git. */
export async function writeForgeWorkspace(
	paths: InitPaths,
	config: Config,
	localConfig: LocalConfig,
	interactive: boolean,
	log = console.log,
): Promise<void> {
	log("\n📝 Writing configuration files...");
	await fs.mkdir(paths.baseDir, { recursive: true });
	await writeConfigFile(paths.configPath, encode(config));
	log(`  ✓ ${paths.configPath}`);
	await writeConfigFile(paths.localPath, encode(localConfig));
	log(`  ✓ ${paths.localPath}`);
	await updateGitignore(".ttt", interactive, log);
}

/**
 * The transport init reads through, from --auth and --token-env. Token
 * mode with an empty variable stops init before any request; the token
 * itself is read at each request and never kept.
 */
export function initTransport(
	provider: ForgeProvider,
	host: string,
	options: InitOptions,
	envPath: string,
): { transport: ForgeTransport; auth: ForgeAuth; via: string } {
	const cli = provider === "gitlab" ? "glab" : "gh";
	if (options.auth !== "token") {
		if (options.tokenEnv) {
			console.error("Error: --token-env needs --auth token.");
			process.exit(1);
		}
		const auth: ForgeAuth = { mode: "cli" };
		return {
			transport: forgeTransport(provider, host, auth, envPath),
			auth,
			via: cli,
		};
	}
	const tokenEnv = options.tokenEnv ?? DEFAULT_TOKEN_ENV[provider];
	// A --token-env value is never put in a message; the default name is ours
	const named = options.tokenEnv ? "the variable --token-env names" : tokenEnv;
	if (!envValue(tokenEnv, envPath)?.trim()) {
		console.error(
			`Error: ${named} is empty: --auth token reads the token from that variable (the environment or .ttt/.env); ttt takes no token flag.`,
		);
		process.exit(1);
	}
	const auth: ForgeAuth = { mode: "token", tokenEnv };
	return {
		transport: forgeTransport(provider, host, auth, envPath),
		auth,
		via: `the token in ${named}`,
	};
}

/** local.toon's auth fields for `auth`. */
export function authFields(
	auth: ForgeAuth,
): Pick<LocalConfig, "auth" | "token_env"> {
	return auth.mode === "token"
		? { auth: "token", token_env: auth.tokenEnv }
		: { auth: "cli" };
}
