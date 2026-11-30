import type { TrelloBoard, TrelloMember } from "../trello.js";
import { TrelloClient } from "../trello.js";
import type { InitOptions } from "./types.js";

/** An explicit selection must identify exactly one object. Never take the first match. */
type Selector = { id: string } | { name: string | undefined };

function selectOne<T extends { id: string }>(
	choices: T[],
	selector: Selector,
	nameFlag: string,
	names: (item: T) => string[],
	display: (item: T) => string,
): T {
	const byId = "id" in selector;
	const value = byId ? selector.id : selector.name;
	const flag = byId ? `${nameFlag}-id` : nameFlag;
	const key = value?.trim().toLowerCase();
	const matches = choices.filter((item) =>
		byId
			? item.id === selector.id
			: !!key && names(item).some((name) => name.toLowerCase() === key),
	);
	if (matches.length === 1) return matches[0];
	const reason =
		value === undefined
			? "is required in non-interactive mode"
			: `${JSON.stringify(value)} ${matches.length ? "is ambiguous" : "does not match"}`;
	throw new Error(
		`${flag} ${reason}. Available choices: ${choices.map(display).join(", ") || "(none)"}.`,
	);
}
export const selectBoard = (
	boards: TrelloBoard[],
	options: Pick<InitOptions, "team" | "teamId">,
) =>
	selectOne(
		boards,
		options.teamId !== undefined
			? { id: options.teamId }
			: { name: options.team },
		"--team",
		(board) => [board.id, board.name],
		(board) => `${JSON.stringify(board.name)} (${board.id})`,
	);
export const selectMember = (
	members: TrelloMember[],
	options: Pick<InitOptions, "user" | "userId">,
) =>
	selectOne(
		members,
		options.userId !== undefined
			? { id: options.userId }
			: { name: options.user },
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
	const board = selectBoard(await client.getBoards(), options);
	const member = selectMember(await client.getBoardMembers(board.id), options);
	return {
		board: { id: board.id, name: board.name },
		member: {
			id: member.id,
			username: member.username,
			fullName: member.fullName,
		},
	};
}
