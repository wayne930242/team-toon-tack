/**
 * The repo or project path of the cwd's `git remote get-url origin`, when
 * that remote is on `host`. Init takes it when no --repo or --project flag
 * names one.
 */
import { execFileSync } from "node:child_process";

const DEFAULT_PORT: Record<string, string> = { http: "80", https: "443" };

/**
 * owner/name (or group/sub/name) of a remote URL on `host`, if it is one.
 * An http(s) remote is compared with its port (`host` may carry one, as a
 * self-managed host on :8443 does); an ssh remote by host name only, since
 * its port is the ssh daemon's, not the web host's.
 */
export function projectOfRemote(url: string, host: string): string | undefined {
	const trimmed = url.trim();
	const want = host.trim().toLowerCase();
	let authority: string;
	let path: string;
	let scheme = "ssh";
	// ssh://git@host[:port]/path, https://[user@]host[:port]/path, git://host/path
	const full = /^(ssh|https?|git):\/\/(?:[^@/]+@)?([^/]+)\/(.+)$/.exec(trimmed);
	// [user@]host:path (scp form; the user is optional)
	const scp = /^(?:[^@/:]+@)?([^:/]+):(?!\/)(.+)$/.exec(trimmed);
	if (full) {
		[, scheme, authority, path] = full;
	} else if (scp) {
		[, authority, path] = scp;
	} else {
		return undefined;
	}
	authority = authority.toLowerCase();
	const nameOf = (a: string) => a.replace(/:\d+$/, "");
	const bare = (a: string) =>
		a.replace(new RegExp(`:${DEFAULT_PORT[scheme] ?? "none"}$`), "");
	const onHost =
		scheme === "http" || scheme === "https"
			? bare(authority) === bare(want)
			: nameOf(authority) === nameOf(want);
	if (!onHost) return undefined;
	const project = path
		.replace(/\/+$/, "")
		.replace(/\.git$/, "")
		.replace(/\/+$/, "");
	return project.includes("/") ? project : undefined;
}

/** The project path of origin in the cwd's git repo, when on `host`. */
export function remoteProject(host: string): string | undefined {
	let url: string;
	try {
		const out = execFileSync("git", ["remote", "get-url", "origin"], {
			stdio: ["ignore", "pipe", "ignore"],
		});
		url = Buffer.from(out).toString("utf8");
	} catch {
		return undefined;
	}
	return projectOfRemote(url, host);
}
