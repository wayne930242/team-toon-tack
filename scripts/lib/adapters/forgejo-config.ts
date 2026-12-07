import { lstatSync } from "node:fs";
import path from "node:path";
import type { Config, LocalConfig } from "../../utils.js";
import { TttError } from "../machine/index.js";
import { getPaths } from "../paths.js";
import {
	type ForgeLabels,
	requireDistinctRoleLabels,
} from "./forge/status-map.js";
import {
	defaultForgeKey,
	type ForgeRepo,
	issueNumberOf,
	parseForgeTicket,
} from "./forge/ticket-ref.js";
import type { TicketInput } from "./types.js";

export interface ForgejoSourceConfig {
	host: string;
	repo: string;
	key?: string;
	labels?: ForgeLabels;
}

export interface ForgejoRepo extends ForgeRepo {
	provider: "forgejo";
	origin: string;
}

const REPO = /^(?!\.\.?\/)[A-Za-z0-9_.-]+\/(?!\.\.?$)[A-Za-z0-9_.-]+$/;
export const FORGEJO_LOGIN = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

/** Validate the literal before URL parsing can discard dot segments or userinfo. */
function forgejoOrigin(value: unknown): URL {
	const invalid = () =>
		new TttError(
			"usage",
			"source.forgejo.host must be an HTTPS origin (HTTP only for explicit loopback), without credentials, path, query or fragment.",
		);
	if (
		typeof value !== "string" ||
		!/^https?:\/\/(?:[A-Za-z0-9.-]+|\[[\da-f:]+\])(?::\d+)?\/?$/i.test(value)
	)
		throw invalid();
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw invalid();
	}
	if (
		url.protocol === "http:" &&
		!/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/?$/i.test(value)
	)
		throw invalid();
	return url;
}

export function forgejoRepoOf(config: Config): ForgejoRepo {
	const spec = config.source?.forgejo;
	const repo = spec?.repo;
	if (typeof repo !== "string" || !REPO.test(repo)) {
		throw new TttError(
			"usage",
			"source.forgejo.repo must be one owner/repo (letters, digits, underscores, dashes or dots).",
		);
	}
	const url = forgejoOrigin(spec?.host);
	const key = spec?.key ?? defaultForgeKey(repo);
	if (typeof key !== "string" || !/^[A-Z0-9]+$/i.test(key)) {
		throw new TttError(
			"usage",
			"source.forgejo.key must contain only letters and digits.",
		);
	}
	return {
		provider: "forgejo",
		host: url.host,
		origin: url.origin,
		project: repo,
		key: key.toUpperCase(),
	};
}

export function forgejoLabelsOf(config: Config): ForgeLabels {
	const configured = config.source?.forgejo?.labels;
	if (
		configured !== undefined &&
		(configured === null ||
			typeof configured !== "object" ||
			Array.isArray(configured))
	) {
		throw new TttError(
			"usage",
			"source.forgejo.labels must be a label mapping.",
		);
	}
	const labels = configured ?? {};
	for (const key of ["in_progress", "in_review", "canceled"] as const) {
		const value = labels[key];
		if (
			value !== undefined &&
			(typeof value !== "string" ||
				value.trim() !== value ||
				!value ||
				/\p{Cc}/u.test(value))
		) {
			throw new TttError(
				"usage",
				`source.forgejo.labels.${key} must be a nonempty label name.`,
			);
		}
	}
	requireDistinctRoleLabels(labels);
	return labels;
}

export function parseForgejoTicket(
	input: string,
	repo: ForgejoRepo,
): TicketInput {
	const raw = input.trim();
	if (/^https?:/i.test(raw)) {
		let url: URL | undefined;
		try {
			url = new URL(raw);
		} catch {
			// Use the same non-echoing refusal for invalid or off-target URLs.
		}
		const parts =
			/^https?:\/\/(?:[A-Za-z0-9.-]+|\[[\da-f:]+\])(?::\d+)?(\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/(?:issues|pulls)\/\d+)\/?$/i.exec(
				raw,
			);
		if (
			!url ||
			url.origin !== repo.origin ||
			url.username ||
			url.password ||
			!parts ||
			parts[1] !== url.pathname.replace(/\/$/, "")
		) {
			return {
				ok: false,
				reason: "Expected an issue URL on this Forgejo origin and repository.",
			};
		}
	}
	const result = parseForgeTicket(raw, repo);
	const number = result.ok ? issueNumberOf(result.id) : undefined;
	return result.ok && (!number || !Number.isSafeInteger(number))
		? {
				ok: false,
				reason: "The Forgejo issue number must be a positive safe integer.",
			}
		: result;
}

/** Forgejo never routes a shell token using checkout-owned settings. */
export function requirePersonalForgejoConfig(): void {
	const paths = getPaths();
	const files = [paths.configPath, paths.localPath];
	if (
		lstatSync(paths.projectPath, { throwIfNoEntry: false }) ||
		files.some(
			(file) =>
				path.dirname(file) !== paths.personal ||
				!lstatSync(file, { throwIfNoEntry: false })?.isFile(),
		)
	) {
		throw new TttError(
			"refused",
			"Forgejo requires private config.toon and local.toon files in this workspace's personal TTT directory (ttt config paths), not checkout-local files or symlinks.",
		);
	}
}

export interface ForgejoIdentity {
	login: string;
	id?: string;
}

/** Standalone writes have exactly one configured identity, not team mode. */
export function forgejoIdentity(
	config: Config,
	local: LocalConfig,
): ForgejoIdentity {
	const key = local.current_user;
	if (typeof key !== "string" || !Object.hasOwn(config.users ?? {}, key)) {
		throw new TttError(
			"refused",
			"Forgejo needs one configured current_user in local.toon.",
		);
	}
	const { login, id } = config.users[key];
	if (typeof login !== "string" || !FORGEJO_LOGIN.test(login)) {
		throw new TttError(
			"refused",
			"The configured Forgejo current_user must have a valid login.",
		);
	}
	const configuredId =
		typeof id === "string"
			? id
			: typeof id === "number"
				? String(id)
				: undefined;
	if (
		id !== undefined &&
		(configuredId === undefined ||
			!/^[1-9]\d*$/.test(configuredId) ||
			!Number.isSafeInteger(Number(configuredId)))
	) {
		throw new TttError(
			"refused",
			"The configured Forgejo user id must be a positive safe integer, if set.",
		);
	}
	return { login, id: configuredId };
}
