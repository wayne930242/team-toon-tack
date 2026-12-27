import { execFileSync } from "node:child_process";

export interface CommitInfo {
	shortHash: string;
	fullHash: string;
	message: string;
	diffStat: string;
	commitUrl: string | null;
}

export interface CommitLookupOptions {
	/** Commit-ish to describe (default: HEAD of the repository). */
	ref?: string;
	/** Repository directory to read from (default: the process cwd). */
	cwd?: string;
}

function git(args: string[], cwd?: string): string {
	return execFileSync("git", args, {
		cwd,
		encoding: "utf-8",
		stdio: ["ignore", "pipe", "ignore"],
	}).trim();
}

function getRemoteUrl(cwd?: string): string | null {
	try {
		return git(["remote", "get-url", "origin"], cwd);
	} catch {
		return null;
	}
}

/**
 * `host[:port]/path` of a remote, without its user, password or token.
 * git@gitlab.com:org/repo.git, ssh://git@gitlab.com:22/org/repo.git and
 * https://user:token@gitlab.com/org/repo.git are gitlab.com/org/repo; an
 * ssh port is not the web server's. Null when what is left may still hold a
 * credential: a host that is not `host` or `host:digits`, an "@" further on
 * (a "/" in a password), written as %40 or not, or a query.
 */
function webAddress(remoteUrl: string): string | null {
	const url = remoteUrl.trim();
	const [, scheme, authority, path] =
		/^(https|ssh):\/\/(?:[^/]*@)?([^/]+)\/(.+)$/i.exec(url) ??
		/^()(?:[^/]*@)?([^/:]+):(?!\/\/)(.+)$/.exec(url) ??
		[];
	if (!authority || !path || !/^[\w.-]+(?::\d+)?$/.test(authority)) return null;
	if (/[@?#]|%40/i.test(path)) return null;
	const host =
		scheme.toLowerCase() === "https"
			? authority
			: authority
					.replace(/:\d+$/, "")
					// Their ssh-over-443 hosts
					.replace(/^(?:alt)?ssh\.(?=git(?:hub|lab)\.com$)/i, "");
	return `${host}/${path.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "")}`;
}

/**
 * `text` (git's output) with the user, password or token of every URL left
 * out: all up to its last "@", written as %40 or not, and its query.
 */
export function withoutCredentials(text: string): string {
	return (
		text
			// A quote may stand in a password, and ends the URL below
			.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/]*@/gi, "$1")
			.replace(
				/\b([a-z][a-z0-9+.-]*:\/\/)([^\s'"`]*)/gi,
				(_url, scheme: string, rest: string) =>
					scheme + rest.replace(/^.*(?:@|%40)/i, "").replace(/[?#].*$/, ""),
			)
	);
}

function buildCommitUrl(remoteUrl: string, fullHash: string): string | null {
	const repo = webAddress(remoteUrl);
	if (!repo) return null;
	const forge = /gitlab|github/i;
	// The host decides: github.com/org/gitlab-tools is GitHub's
	const kind = (forge.exec(repo.split("/")[0]) ?? forge.exec(repo))?.[0];
	if (!kind) return null;
	return `https://${repo}${kind.toLowerCase() === "gitlab" ? "/-" : ""}/commit/${fullHash}`;
}

/**
 * Describe a commit. Without `ref` this is HEAD, and the diff stat is taken
 * against the working tree like before; with `ref` the stat is that commit's
 * own change (`<ref>~1..<ref>`), so a past commit can be recorded from any
 * checkout. Returns null when the commit cannot be resolved.
 */
export function getLatestCommit(
	options: CommitLookupOptions = {},
): CommitInfo | null {
	const { ref, cwd } = options;
	const target = ref ?? "HEAD";
	try {
		const fullHash = git(["rev-parse", "--verify", `${target}^{commit}`], cwd);
		const shortHash = git(["rev-parse", "--short", fullHash], cwd);
		const message = git(["log", "-1", "--format=%s", fullHash], cwd);

		// A root commit has no parent to diff against; keep the commit anyway.
		let diffStat = "";
		try {
			diffStat = git(
				ref
					? ["diff", `${fullHash}~1`, fullHash, "--stat", "--stat-width=60"]
					: ["diff", "HEAD~1", "--stat", "--stat-width=60"],
				cwd,
			);
		} catch {
			diffStat = "";
		}

		let commitUrl: string | null = null;
		const remoteUrl = getRemoteUrl(cwd);
		if (remoteUrl) {
			commitUrl = buildCommitUrl(remoteUrl, fullHash);
		}

		return { shortHash, fullHash, message, diffStat, commitUrl };
	} catch {
		return null;
	}
}

export function formatCommitLink(commit: CommitInfo): string {
	return commit.commitUrl
		? `[${commit.shortHash}](${commit.commitUrl})`
		: `\`${commit.shortHash}\``;
}

export function buildCompletionComment(
	commit: CommitInfo | null,
	promptMessage?: string,
): string {
	if (!commit) return `## ✅ 任務完成\n\n${promptMessage ?? ""}`;
	const commitLink = formatCommitLink(commit);

	const commentParts = [
		"## ✅ 開發完成",
		"",
		"### 🔧 修復說明",
		promptMessage || "_No description provided_",
		"",
		"### 📝 Commit Info",
		`**Commit:** ${commitLink}`,
		`**Message:** ${commit.message}`,
		"",
		"### 📊 Changes",
		"```",
		commit.diffStat,
		"```",
	];

	return commentParts.join("\n");
}
