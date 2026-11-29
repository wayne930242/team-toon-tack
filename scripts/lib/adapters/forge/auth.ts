/**
 * Which transport a forge workspace uses, from local.toon's `auth` and
 * `token_env`: `cli` (the default: the logged-in gh or glab) or `token`
 * (a bearer token in one environment variable). There is no fallback from
 * one to the other.
 */
import { readFileSync } from "node:fs";
import { decode } from "@toon-format/toon";
import { parseEnv } from "../../env.js";
import { getPaths } from "../../paths.js";
import { type ForgeProvider, TokenTransport } from "./token-transport.js";
import {
	type ForgeTransport,
	GhCliTransport,
	GlabCliTransport,
} from "./transport.js";

export type ForgeAuthMode = "cli" | "token";

export interface ForgeAuth {
	mode: ForgeAuthMode;
	/** The variable holding the token (token mode) */
	tokenEnv?: string;
}

/** Prefixes of GitHub and GitLab tokens, refused as a variable name. */
const TOKEN_PREFIX = /^(gh[pousr]_|github_pat_|glpat-|gloas-)/i;

/** An UPPER_CASE environment variable name that is not a token. */
export function isTokenEnvName(value: string): boolean {
	return /^[A-Z_][A-Z0-9_]*$/.test(value) && !TOKEN_PREFIX.test(value);
}

/** The token variable a provider uses unless init named another. */
export const DEFAULT_TOKEN_ENV: Record<ForgeProvider, string> = {
	github: "GH_TOKEN",
	gitlab: "GITLAB_TOKEN",
};

/** A variable's value from the environment, else from `.ttt/.env`. */
export function envValue(name: string, envPath: string): string | undefined {
	const value = process.env[name];
	if (value) return value;
	try {
		return parseEnv(readFileSync(envPath, "utf8"))[name];
	} catch {
		return undefined;
	}
}

/** The token variables each platform CLI reads over its own login. */
const CLI_TOKEN_VARS: Record<ForgeProvider, string[]> = {
	github: [
		"GH_TOKEN",
		"GITHUB_TOKEN",
		"GH_ENTERPRISE_TOKEN",
		"GITHUB_ENTERPRISE_TOKEN",
	],
	gitlab: ["GITLAB_TOKEN", "GITLAB_ACCESS_TOKEN", "OAUTH_TOKEN"],
};

/**
 * What `auth: cli` keeps from the CLI's environment, so it runs as its own
 * login and never silently as a token: the variable local.toon's
 * `token_env` names, and each token variable the CLI reads whose value
 * came from `.ttt/.env` (bin/cli.ts loads that file into the environment).
 * A token variable of the user's own shell stays: it is how they chose to
 * run gh or glab.
 */
export function cliDroppedEnv(
	provider: ForgeProvider,
	auth: ForgeAuth,
	envPath: string,
): string[] {
	let fromFile: Record<string, string> = {};
	try {
		fromFile = parseEnv(readFileSync(envPath, "utf8"));
	} catch {
		// No .ttt/.env
	}
	const drop = CLI_TOKEN_VARS[provider].filter(
		(name) =>
			fromFile[name] !== undefined && process.env[name] === fromFile[name],
	);
	if (auth.tokenEnv && !drop.includes(auth.tokenEnv)) drop.push(auth.tokenEnv);
	return drop;
}

/** The transport for `auth`. */
export function forgeTransport(
	provider: ForgeProvider,
	host: string,
	auth: ForgeAuth,
	envPath: string,
): ForgeTransport {
	if (auth.mode === "token") {
		const name = auth.tokenEnv || DEFAULT_TOKEN_ENV[provider];
		return new TokenTransport(provider, host, name, () =>
			envValue(name, envPath),
		);
	}
	const dropEnv = cliDroppedEnv(provider, auth, envPath);
	return provider === "gitlab"
		? new GlabCliTransport(host, dropEnv)
		: new GhCliTransport(host, dropEnv);
}

/** local.toon's auth mode; a missing file or field is `cli`. */
export function readForgeAuth(localPath: string): ForgeAuth {
	let local: Record<string, unknown>;
	try {
		local = decode(readFileSync(localPath, "utf8"), {
			strict: false,
		}) as Record<string, unknown>;
	} catch {
		return { mode: "cli" };
	}
	const mode = local.auth;
	if (mode !== undefined && mode !== "cli" && mode !== "token") {
		throw new Error("local.toon auth takes cli or token.");
	}
	const tokenEnv =
		typeof local.token_env === "string" ? local.token_env : undefined;
	if (tokenEnv && !isTokenEnvName(tokenEnv)) {
		// Never echoed: a hand edit may have put the token itself there
		throw new Error(
			"local.toon token_env takes the UPPER_CASE name of the variable holding the token, never a token.",
		);
	}
	return { mode: mode ?? "cli", ...(tokenEnv ? { tokenEnv } : {}) };
}

/** The transport the current workspace's local.toon names. */
export function workspaceTransport(
	provider: ForgeProvider,
	host: string,
): ForgeTransport {
	const { localPath, envPath } = getPaths();
	return forgeTransport(provider, host, readForgeAuth(localPath), envPath);
}
