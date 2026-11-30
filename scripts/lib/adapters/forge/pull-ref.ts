/**
 * What a typed pull or merge request names, for the commands that take one
 * (`ttt order export --to-pr`, `import --from-pr`): a number in the
 * workspace's repo. Ticket ids refuse these forms (ticket-ref.ts); here they
 * are the point, and an issue, another repo, or another host is refused.
 */
import type { ForgeRepo } from "./ticket-ref.js";

export type PullInput =
	| { ok: true; number: number }
	| { ok: false; reason: string };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** `#42` on GitHub, `!42` on GitLab: how the forge writes one. */
export function pullName(repo: ForgeRepo, number: number): string {
	return repo.provider === "gitlab"
		? `merge request !${number}`
		: `pull request #${number}`;
}

function forms(repo: ForgeRepo): string {
	const mark = repo.provider === "gitlab" ? "!" : "#";
	const kind = repo.provider === "gitlab" ? "merge request" : "pull request";
	return `a ${kind} of ${repo.project} on ${repo.host}: 42, '${mark}42', ${repo.project}${mark}42, or its URL`;
}

/** The pull or merge request number `input` names in `repo`, or why it names none there. */
export function parsePullInput(input: string, repo: ForgeRepo): PullInput {
	const text = input.trim();
	let match = /^[#!]?(\d+)$/.exec(text);
	if (match) return { ok: true, number: Number(match[1]) };
	match = /^([\w.-]+(?:\/[\w.-]+)+)[#!](\d+)$/.exec(text);
	if (match) {
		if (same(match[1], repo.project)) {
			return { ok: true, number: Number(match[2]) };
		}
		return {
			ok: false,
			reason: `${text} is in another repo: take ${forms(repo)}`,
		};
	}
	if (/^https?:\/\//i.test(text)) {
		let url: URL | undefined;
		try {
			url = new URL(text);
		} catch {
			url = undefined;
		}
		const path = url?.pathname.replace(/\/+$/, "") ?? "";
		const found =
			/^\/(.+?)(?:\/-)?\/(pull|pulls|merge_requests|issues)\/(\d+)$/.exec(path);
		if (url && found) {
			const [, project, kind, number] = found;
			if (!same(url.host, repo.host) || !same(project, repo.project)) {
				return {
					ok: false,
					reason: `${text} is not here: take ${forms(repo)}`,
				};
			}
			if (kind === "issues") {
				return {
					ok: false,
					reason: `${text} is an issue: take ${forms(repo)}`,
				};
			}
			return { ok: true, number: Number(number) };
		}
	}
	return {
		ok: false,
		reason: `"${text}" names no pull request: take ${forms(repo)}`,
	};
}
