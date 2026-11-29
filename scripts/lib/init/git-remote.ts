/**
 * The repo or project path of the cwd's `git remote get-url origin`, when
 * that remote is on `host`. Init takes it when no --repo or --project flag
 * names one.
 */
import { execFileSync } from "node:child_process";

/** owner/name (or group/sub/name) of a remote URL on `host`, if it is one. */
export function projectOfRemote(url: string, host: string): string | undefined {
	const trimmed = url.trim();
	// git@host:path, ssh://git@host[:port]/path, https://[user@]host[:port]/path
	const scp = /^[\w.-]+@([^:/]+):(?!\/)(.+)$/.exec(trimmed);
	const full =
		/^(?:ssh|https?|git):\/\/(?:[^@/]+@)?([^:/]+)(?::\d+)?\/(.+)$/.exec(
			trimmed,
		);
	const match = scp ?? full;
	if (!match || match[1].toLowerCase() !== host.toLowerCase()) return undefined;
	const path = match[2].replace(/\.git$/, "").replace(/\/+$/, "");
	return path.includes("/") ? path : undefined;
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
