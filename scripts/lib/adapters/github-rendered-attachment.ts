import type { ForgeRepo } from "./forge/ticket-ref.js";
import { apiRoot } from "./forge/token-transport.js";
import type { SourceIssue } from "./types.js";

/** Accept a signed image only when this rendered source identifies its original reference. */
function matchingImage(html: string, raw: URL): URL | undefined {
	let href: string | undefined;
	const id = raw.pathname.split("/").at(-1) ?? "";
	const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)
		? id.toLowerCase()
		: undefined;
	for (const m of html.matchAll(
		/<!--[\s\S]*?-->|<(\/?(?:[a-z][\w:-]*))\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi,
	)) {
		const tag = m[1]?.toLowerCase();
		if (tag === "/a") {
			href = undefined;
			continue;
		}
		if (tag !== "a" && tag !== "img") continue;
		const attrs: Record<string, string> = Object.create(null);
		for (const a of m[0].matchAll(
			/\s([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g,
		))
			attrs[a[1].toLowerCase()] = (a[2] ?? a[3] ?? a[4]).replace(
				/&amp;/gi,
				"&",
			);
		if (tag === "a") {
			href = attrs.href;
			continue;
		}
		let src: URL;
		try {
			src = new URL(attrs.src);
		} catch {
			continue;
		}
		if (
			src.origin !== "https://private-user-images.githubusercontent.com" ||
			src.username ||
			src.password ||
			!src.searchParams.get("jwt")
		)
			continue;
		const basename = src.pathname
			.split("/")
			.at(-1)
			?.split(".")[0]
			?.toLowerCase();
		if (
			href === raw.href ||
			attrs["data-canonical-src"] === raw.href ||
			(uuid && (basename === uuid || basename?.endsWith(`-${uuid}`)))
		)
			return src;
	}
}

/** Read the existing issue/comment representation, never render caller-supplied Markdown. The signed URLs stay in memory for this group only. */
export function renderedGitHubImage(
	forge: ForgeRepo | undefined,
	issue: SourceIssue,
	commentId: string | undefined,
	headers: () => Record<string, string>,
) {
	if (
		forge?.provider !== "github" ||
		issue.ref?.provider !== "github" ||
		issue.ref.host !== forge.host ||
		issue.ref.project !== forge.project ||
		!Number.isSafeInteger(issue.ref.number) ||
		(commentId !== undefined && !/^\d+$/.test(commentId))
	)
		return;
	const api = `${apiRoot("github", forge.host)}/repos/${forge.project.split("/").map(encodeURIComponent).join("/")}/issues`,
		issueURL = `${api}/${issue.ref.number}`,
		endpoint = commentId ? `${api}/comments/${commentId}` : issueURL;
	let cached: Promise<string> | undefined;
	async function rendered(signal: AbortSignal) {
		try {
			const r = await fetch(endpoint, {
				headers: {
					...headers(),
					Accept: "application/vnd.github.full+json",
					"User-Agent": "team-toon-tack",
				},
				redirect: "manual",
				signal,
			});
			const limit = 4 * 1024 * 1024;
			if (!r.ok || Number(r.headers.get("content-length")) > limit || !r.body) {
				await r.body?.cancel();
				return "";
			}
			const chunks: Buffer[] = [];
			let size = 0;
			for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
				size += chunk.length;
				if (size > limit) return "";
				chunks.push(Buffer.from(chunk));
			}
			const info = JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
			const matches = commentId
				? String(info.id) === commentId && info.issue_url === issueURL
				: info.number === issue.ref?.number && info.url === issueURL;
			return matches && typeof info.body_html === "string"
				? info.body_html
				: "";
		} catch {
			return "";
		}
	}
	return async (asset: URL, signal: AbortSignal) => {
		if (
			asset.origin !== `https://${forge.host}` ||
			!asset.pathname.startsWith("/user-attachments/assets/")
		)
			return;
		cached ??= rendered(signal);
		return matchingImage(await cached, asset);
	};
}
