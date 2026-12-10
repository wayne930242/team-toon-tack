import { spawnSync } from "node:child_process";
import path from "node:path";
import type { Config } from "../../utils.js";
import { resolveLinearCredential } from "../linear-auth.js";
import { TttError } from "../machine/index.js";
import { registerSecret } from "../machine/redact.js";
import { getPaths } from "../paths.js";
import {
	cliDroppedEnv,
	DEFAULT_TOKEN_ENV,
	envValue,
	readForgeAuth,
} from "./forge/auth.js";
import { renderedGitHubImage } from "./github-rendered-attachment.js";
import { forgeRepoOf, sourceTypeOf } from "./registry.js";
import type { SourceIssue } from "./types.js";

const GH_IMAGES = [
	"user-images.githubusercontent.com",
	"private-user-images.githubusercontent.com",
	"github-production-user-asset-6210df.s3.amazonaws.com",
];
const LINEAR_STORAGE = "linear-uploads.s3.us-west-2.amazonaws.com";
const TRELLO_STORAGE = [
	"attachments.trello.com",
	"trello-attachments.s3.amazonaws.com",
];
const onHost = (u: URL, hosts: readonly string[]) =>
	hosts.some((host) => u.origin === `https://${host}`);
function https(raw: string): URL | undefined {
	try {
		const u = new URL(raw);
		return u.protocol === "https:" && !u.username && !u.password
			? u
			: undefined;
	} catch {
		return undefined;
	}
}
export type AttachmentTarget =
	| { kind: "remote"; url: URL; authenticated: boolean }
	| { kind: "local"; relative: string };

/** Classify untrusted destinations before consulting any credential. External links and unsupported schemes have no target. */
export function attachmentSource(config: Config) {
	const type = sourceTypeOf(config),
		forge = forgeRepoOf(config);
	function classify(raw: string): AttachmentTarget | undefined {
		if (type === "local") {
			let relative: string;
			try {
				relative = decodeURIComponent(raw.split(/[?#]/, 1)[0]).replace(
					/^\.\//,
					"",
				);
			} catch {
				return;
			}
			if (
				!relative.startsWith("attachments/") ||
				relative.includes("\\") ||
				relative.includes("\0") ||
				relative.split("/").includes("..")
			)
				return;
			return { kind: "local", relative };
		}
		let url = https(raw);
		if (type === "gitlab" && forge) {
			// GitLab's /uploads links are relative to the issue's *project*, not the origin root.
			if (/^\/?uploads\//.test(raw))
				url = https(
					`https://${forge.host}/${forge.project}/${raw.replace(/^\//, "")}`,
				);
			if (!url || !onHost(url, [forge.host])) return;
			const prefix = `/${forge.project}/uploads/`;
			if (!url.pathname.startsWith(prefix)) return;
			const tail = url.pathname.slice(prefix.length);
			if (!/^[a-f\d]{32}\/[^/]+$/i.test(tail) || /%2f|%5c/i.test(tail)) return;
			return {
				kind: "remote",
				url: new URL(
					`https://${forge.host}/api/v4/projects/${encodeURIComponent(forge.project)}/uploads/${tail}`,
				),
				authenticated: true,
			};
		}
		if (!url) return;
		let authenticated = false;
		if (type === "linear") {
			if (onHost(url, ["uploads.linear.app"])) authenticated = true;
			else if (!onHost(url, [LINEAR_STORAGE])) return;
		} else if (type === "github" && forge) {
			if (
				onHost(url, [forge.host]) &&
				/^\/user-attachments\/(assets|files)\//.test(url.pathname)
			)
				authenticated = true;
			else if (forge.host !== "github.com" || !onHost(url, GH_IMAGES)) return;
		} else if (type === "trello") {
			if (
				onHost(url, ["api.trello.com", "trello.com"]) &&
				/^\/1\/cards\/[^/]+\/attachments\/[^/]+\/download\//.test(url.pathname)
			) {
				url.hostname = "api.trello.com";
				url.searchParams.delete("key");
				url.searchParams.delete("token");
				authenticated = true;
			} else if (!onHost(url, TRELLO_STORAGE)) return;
		} else return;
		return { kind: "remote", url, authenticated };
	}
	// Signed CDN redirects are anonymous. Do not expand a host allowlist from ticket text.
	function redirectAllowed(next: URL, current: URL, initial: URL) {
		if (!https(next.href)) return false;
		// Only the configured forge's upload handler may delegate to storage;
		// a link in the ticket or another site's redirect has no such authority.
		if (
			current.href === initial.href &&
			next.origin !== initial.origin &&
			forge &&
			onHost(initial, [forge.host])
		) {
			if (
				type === "gitlab" &&
				initial.pathname.startsWith(
					`/api/v4/projects/${encodeURIComponent(forge.project)}/uploads/`,
				)
			)
				return true;
			if (
				type === "github" &&
				initial.pathname.startsWith("/user-attachments/") &&
				/(?:^|\.)s3(?:[.-][a-z\d-]+)*\.amazonaws\.com(?:\.cn)?$/.test(
					next.hostname,
				) &&
				!next.port
			)
				return true;
		}
		if (next.origin === initial.origin && next.pathname === initial.pathname)
			return true;
		if (
			type === "github" &&
			forge?.host === "github.com" &&
			onHost(next, [...GH_IMAGES, "objects.githubusercontent.com"])
		)
			return true;
		if (type === "linear" && onHost(next, [LINEAR_STORAGE])) return true;
		if (type === "trello" && onHost(next, TRELLO_STORAGE)) return true;
		const target = classify(next.href);
		return (
			target?.kind === "remote" &&
			target.url.origin === next.origin &&
			target.url.pathname === next.pathname
		);
	}
	let authorization: string | undefined;
	function headers(): Record<string, string> {
		if (!authorization) {
			if (type === "linear") {
				const cred = resolveLinearCredential();
				authorization =
					cred.kind === "apiKey" ? cred.apiKey : `Bearer ${cred.accessToken}`;
			} else if (type === "trello") {
				const key = config.source?.trello?.apiKey || process.env.TRELLO_API_KEY,
					token = config.source?.trello?.token || process.env.TRELLO_TOKEN;
				if (!key || !token)
					throw new TttError(
						"auth",
						"Trello attachment credentials unavailable.",
					);
				authorization = `OAuth oauth_consumer_key="${key}", oauth_token="${token}"`;
			} else if (forge)
				authorization = `Bearer ${forgeToken(forge.provider, forge.host)}`;
		}
		return authorization ? { Authorization: authorization } : {};
	}
	return {
		type,
		classify,
		renderedImage: (issue: SourceIssue, commentId?: string) =>
			renderedGitHubImage(forge, issue, commentId, headers),
		redirectAllowed,
		headers,
		workspace: path.dirname(getPaths().baseDir),
	};
}
export type AttachmentSource = ReturnType<typeof attachmentSource>;

function forgeToken(provider: "github" | "gitlab", host: string): string {
	const { localPath, envPath } = getPaths(),
		auth = readForgeAuth(localPath);
	let token: string | undefined;
	if (auth.mode === "token")
		token = envValue(
			auth.tokenEnv ?? DEFAULT_TOKEN_ENV[provider],
			envPath,
		)?.trim();
	else {
		const env = { ...process.env };
		for (const k of cliDroppedEnv(provider, auth, envPath)) delete env[k];
		const gh = provider === "github";
		const r = spawnSync(
			gh ? "gh" : "glab",
			gh
				? ["auth", "token", "--hostname", host]
				: ["auth", "git-credential", "get"],
			{
				env,
				encoding: "utf8",
				input: gh ? "" : `protocol=https\nhost=${host}\n\n`,
				stdio: ["pipe", "pipe", "ignore"],
				timeout: 10000,
				maxBuffer: 65536,
			},
		);
		if (r.status === 0)
			token = gh
				? r.stdout.trim()
				: /^password=([^\r\n]+)$/m.exec(r.stdout)?.[1];
	}
	if (!token || /[\r\n]/.test(token))
		throw new TttError(
			"auth",
			`Cannot authenticate the ${provider} attachment with this workspace's login.`,
		);
	registerSecret(token);
	return token;
}
