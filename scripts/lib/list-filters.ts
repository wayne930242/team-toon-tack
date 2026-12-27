/**
 * The names a list is filtered by (`--status`, `--label`), checked against
 * the names the source has, so a filter that can match nothing is told
 * instead of read as "no such tickets". No source is read here.
 */
import type { SourceStatus } from "./adapters/types.js";

/** The names of a comma-separated value. */
export function namesOf(value: string): string[] {
	return value
		.split(",")
		.map((name) => name.trim())
		.filter(Boolean);
}

export interface MatchedNames {
	/** For each wanted name that matches, the source's names that contain it */
	groups: string[][];
	/** One note per wanted name that matches nothing, with the names there are */
	notes: string[];
}

export function matchNames(
	kind: "status" | "label" | "user",
	wanted: readonly string[],
	available: readonly string[],
): MatchedNames {
	const names = [...new Set(available)];
	const plural = kind === "status" ? "statuses" : `${kind}s`;
	const matched: MatchedNames = { groups: [], notes: [] };
	for (const name of wanted) {
		const group = names.filter((n) =>
			n.toLowerCase().includes(name.toLowerCase()),
		);
		if (group.length > 0) matched.groups.push(group);
		else {
			matched.notes.push(
				`no ${kind} matches "${name}"; ${plural}: ${names.join(", ")}`,
			);
		}
	}
	return matched;
}

const CLOSED_TYPES = new Set(["completed", "canceled", "duplicate"]);

/** Every status of open work; a source without status types has one closed status, `done`. */
export function openStatusNames(
	statuses: readonly SourceStatus[],
	done: string,
): string[] {
	return statuses
		.filter((s) => (s.type ? !CLOSED_TYPES.has(s.type) : s.name !== done))
		.map((s) => s.name);
}
