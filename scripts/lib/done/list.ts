/**
 * `ttt done --list`: the tickets to close, each with its own commit,
 * repository and message, as one JSON array. No file or source is read
 * here. The whole list is checked before any ticket moves: an entry that is
 * malformed is the caller's mistake, not one ticket's failure.
 */
import { TttError } from "../machine/index.js";

export interface DoneListEntry {
	id: string;
	/** Commit-ish to record, read from `repo` */
	commit?: string;
	/** Default: the working directory */
	repo?: string;
	message?: string;
}

const FIELDS = ["id", "commit", "repo", "message"] as const;

const SHAPE =
	'[{"id": "MP-1", "commit": "<sha>", "repo": "<path>", "message": "<text>"}, ...]';

function refuse(why: string): never {
	throw new TttError(
		"usage",
		`--list: ${why}. It takes ${SHAPE}; only id is required. Nothing changed.`,
	);
}

function entryOf(value: unknown, at: string): DoneListEntry {
	if (!value || typeof value !== "object" || Array.isArray(value)) {
		refuse(`${at} is not an object`);
	}
	const given = value as Record<string, unknown>;
	const id = typeof given.id === "string" ? given.id.trim() : "";
	if (!id) refuse(`${at} needs an id`);
	const named = `${at} (${id})`;
	for (const [key, field] of Object.entries(given)) {
		if (!(FIELDS as readonly string[]).includes(key)) {
			refuse(`${named} has an unknown field "${key}"`);
		}
		if (typeof field !== "string" || !field.trim()) {
			refuse(`${named}: "${key}" must be text`);
		}
	}
	const { commit, repo, message } = given as Partial<DoneListEntry>;
	if (commit?.startsWith("-")) refuse(`${named}: commit "${commit}" is no sha`);
	if (repo && !commit) refuse(`${named}: repo only applies with commit`);
	if (commit && !message) {
		refuse(
			`${named}: a commit is recorded in the completion comment, which needs a message`,
		);
	}
	return {
		id,
		...(commit ? { commit } : {}),
		...(repo ? { repo } : {}),
		...(message ? { message } : {}),
	};
}

/**
 * The entries of `text`. `keyOf` is the ticket an id names, so one ticket
 * written two ways is seen as listed twice.
 */
export function parseDoneList(
	text: string,
	keyOf: (id: string) => string,
): DoneListEntry[] {
	let list: unknown;
	try {
		list = JSON.parse(text);
	} catch {
		refuse("it is not a JSON array");
	}
	if (!Array.isArray(list)) refuse("it is not a JSON array");
	if (list.length === 0) refuse("it names no ticket");
	const entries = list.map((value, i) => entryOf(value, `entry ${i + 1}`));
	const seen = new Set<string>();
	for (const { id } of entries) {
		const key = keyOf(id);
		if (seen.has(key)) refuse(`${key} is listed twice`);
		seen.add(key);
	}
	return entries;
}
