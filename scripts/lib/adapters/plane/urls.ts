import { domainToASCII } from "node:url";
import type { Task } from "../../../utils.js";
import { TttError } from "../../machine/index.js";

export const PLANE_API_ORIGIN = "https://api.plane.so";
export const STORAGE_HOSTS = [
	"assets.plane.so",
	"uploads.plane.so",
	"*.amazonaws.com",
	"storage.googleapis.com",
	"*.blob.core.windows.net",
] as const;

export function normalizeHost(host: string): string {
	return domainToASCII(host.toLowerCase()).replace(/\.$/, "");
}

export function isStorageHost(host: string): boolean {
	const normalized = normalizeHost(host);
	return STORAGE_HOSTS.some((pattern) =>
		pattern.startsWith("*.")
			? normalized.endsWith(pattern.slice(1))
			: normalized === pattern,
	);
}

export interface UrlPolicy {
	trusted: ReadonlySet<string>;
}

export const EMPTY_URL_POLICY: UrlPolicy = { trusted: new Set() };

export function urlPolicy(value: unknown): UrlPolicy {
	if (value === undefined) return EMPTY_URL_POLICY;
	if (!Array.isArray(value))
		throw new TttError("usage", "invalid config: plane_trusted_hosts");
	const trusted = new Set<string>();
	for (const [index, host] of value.entries()) {
		const ascii =
			typeof host === "string" &&
			!/[\s:/?#@*%\\[\]]/.test(host) &&
			!host.endsWith(".")
				? normalizeHost(host)
				: "";
		if (
			!ascii ||
			!ascii
				.split(".")
				.every((label) => /^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/.test(label))
		) {
			throw new TttError(
				"usage",
				`invalid config: plane_trusted_hosts[${index}]`,
			);
		}
		trusted.add(ascii);
	}
	return { trusted };
}

// A redaction placeholder may have been inserted into a wire URL before
// this projection. Its space is not a boundary in the original URL.
const TOKEN = /https?:\/\/(?:\[token hidden\]|\S)+/gi;
const TAIL = /[.,;:!?)\]}>"']+$/;

export function urlTokens(text: string): string[] {
	return Array.from(text.matchAll(TOKEN), ([match]) => match.replace(TAIL, ""));
}

function rewrite(text: string, replace: (token: string) => string): string {
	return text.replace(TOKEN, (match) => {
		const token = match.replace(TAIL, "");
		return replace(token) + match.slice(token.length);
	});
}

function parse(token: string): URL | undefined {
	try {
		return new URL(token);
	} catch {
		return undefined;
	}
}

const origin = (url: URL) => `https://${normalizeHost(url.hostname)}/`;

export function display(
	text: string,
	policy: UrlPolicy = EMPTY_URL_POLICY,
): string {
	return rewrite(text, (token) => {
		const url = parse(token);
		if (!url) return "[invalid link]";
		if (isStorageHost(url.hostname)) return origin(url);
		const bare = token.split(/[?#]/, 1)[0];
		const withoutUser = bare.replace(/^(https?:\/\/)[^/\\]*@/i, "$1");
		const hasUser =
			token !== token.replace(/^(https?:\/\/)[^/\\?#]*@/i, "$1") ||
			!!(url.username || url.password);
		if (
			url.protocol === "https:" &&
			!hasUser &&
			!url.port &&
			policy.trusted.has(normalizeHost(url.hostname))
		)
			return token;
		// Special URLs can treat backslashes as path separators. Do not keep
		// an ambiguous spelling if we could not strip its parsed userinfo.
		return hasUser && bare === withoutUser ? origin(url) : withoutUser;
	});
}

export function strict(text: string): string {
	return rewrite(text, (token) => {
		const url = parse(token);
		return url ? origin(url) : "[invalid link]";
	});
}

export const hasNonBareUrl = (text: string) => strict(text) !== text;
export const unusableName = (text: string) =>
	text.startsWith("<unnamed:") || hasNonBareUrl(text);

export function evidenceAdmissible(body: string): boolean {
	return urlTokens(body).every((token) => {
		const url = parse(token);
		return (
			!!url &&
			(token === origin(url) ||
				/^https:\/\/(?:github\.com|gitlab\.com|app\.plane\.so)\/[^?#]+$/.test(
					token,
				))
		);
	});
}

export function mapStrings<T>(value: T, map: (text: string) => string): T {
	if (typeof value === "string") return map(value) as T;
	if (Array.isArray(value))
		return value.map((item) => mapStrings(item, map)) as T;
	if (value && typeof value === "object") {
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [key, mapStrings(item, map)]),
		) as T;
	}
	return value;
}

export const displayDeep = <T>(value: T, policy: UrlPolicy): T =>
	mapStrings(value, (text) => display(text, policy));

export const PLANE_TEXT_FIELDS = [
	"title",
	"description",
	"comments",
	"attachments",
] as const;

export const isPlaneTask = (task: Task) => task.sourceType === "plane";

export function projectPlaneTask(task: Task, policy: UrlPolicy): Task {
	if (!isPlaneTask(task)) return task;
	const text = Object.fromEntries(
		PLANE_TEXT_FIELDS.filter((field) => Object.hasOwn(task, field)).map(
			(field) => [field, displayDeep(task[field], policy)],
		),
	);
	return { ...task, ...text };
}
