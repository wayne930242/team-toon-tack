/**
 * The `q` of GitHub's issue search for one repository. The text is words
 * to find, never search syntax: a `repo:` typed in it would otherwise widen
 * the search to another repository.
 */

/** GitHub serves only the first 1000 results of a search. */
export const GITHUB_SEARCH_CAP = 1000;

export interface GitHubSearch {
	/** owner/name */
	project: string;
	text: string;
	state: "open" | "closed" | "all";
	/** The one login to ask for */
	assignee?: string;
	unassigned?: boolean;
	/** Labels an issue must all have, by exact name */
	labels?: string[];
}

const PLAIN_WORD = /^[\p{L}\p{N}]+$/u;
const OPERATOR = /^(?:AND|OR|NOT)$/;

function words(text: string): string[] {
	return text
		.split(/\s+/)
		.map((word) =>
			PLAIN_WORD.test(word) && !OPERATOR.test(word)
				? word
				: `"${word.replaceAll('"', "")}"`,
		)
		.filter((word) => word !== '""');
}

export function githubSearchQuery(search: GitHubSearch): string {
	return [
		...words(search.text),
		`repo:${search.project}`,
		"is:issue",
		"in:title,body",
		...(search.state === "all" ? [] : [`state:${search.state}`]),
		...(search.assignee ? [`assignee:${search.assignee}`] : []),
		...(search.unassigned ? ["no:assignee"] : []),
		...(search.labels ?? []).map((label) => `label:"${label}"`),
	].join(" ");
}
