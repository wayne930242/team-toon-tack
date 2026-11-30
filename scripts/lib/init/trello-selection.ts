import type { TrelloBoard, TrelloMember } from "../trello.js";
import { TrelloClient } from "../trello.js";
import type { InitOptions } from "./types.js";

/** An explicit selection must identify exactly one object. Never take the first match. */
function named<T>(
	choices: T[],
	value: string | undefined,
	flag: string,
	names: (item: T) => string[],
	display: (item: T) => string,
): T {
	const key = value?.trim().toLowerCase();
	const matches = key
		? choices.filter((item) =>
				names(item).some((name) => name.toLowerCase() === key),
			)
		: [];
	if (matches.length === 1) return matches[0];
	const reason =
		value === undefined
			? "is required in non-interactive mode"
			: `${JSON.stringify(value)} ${matches.length ? "is ambiguous" : "does not match"}`;
	throw new Error(
		`${flag} ${reason}. Available choices: ${choices.map(display).join(", ") || "(none)"}.`,
	);
}
export const namedBoard = (boards: TrelloBoard[], value: string | undefined) =>
	named(
		boards,
		value,
		"--team",
		(board) => [board.id, board.name],
		(board) => `${JSON.stringify(board.name)} (${board.id})`,
	);
export const namedMember = (
	members: TrelloMember[],
	value: string | undefined,
) =>
	named(
		members,
		value,
		"--user",
		(m) => [m.id, m.username, m.fullName],
		(m) => `${JSON.stringify(m.fullName)} (@${m.username}, ${m.id})`,
	);

/** Resolve the same names init would use, without opening a workspace or persisting credentials. */
export async function resolveTrello(options: InitOptions) {
	if (options.source !== "trello" || !options.json || !options.resolve)
		throw new Error(
			"Use ttt init --source trello --team <board> --user <member> --resolve --json.",
		);
	const key = options.trelloApiKey || process.env.TRELLO_API_KEY;
	const token = options.trelloToken || process.env.TRELLO_TOKEN;
	if (!key || !token)
		throw new Error(
			"Trello resolution requires TRELLO_API_KEY and TRELLO_TOKEN.",
		);
	const client = new TrelloClient(key, token);
	const board = namedBoard(await client.getBoards(), options.team);
	const member = namedMember(
		await client.getBoardMembers(board.id),
		options.user,
	);
	return {
		board: { id: board.id, name: board.name },
		member: {
			id: member.id,
			username: member.username,
			fullName: member.fullName,
		},
	};
}
