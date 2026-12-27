/**
 * Test fixture: a temp `.ttt` directory wired to the fake Trello in
 * `trello-mock.ts`. Run scripts against it with `runCli` from
 * `linear-workspace.ts`; nothing here reaches a real Trello board.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { encode } from "@toon-format/toon";
import type { LinearWorkspace } from "./linear-workspace.js";

const scriptsDir = path.join(
	path.dirname(fileURLToPath(import.meta.url)),
	"..",
);

/** The board's lists: Todo, In Progress, Review, Done. */
export const TRELLO_LISTS = [
	{ id: "list-todo", name: "Todo" },
	{ id: "list-progress", name: "In Progress" },
	{ id: "list-review", name: "Review" },
	{ id: "list-done", name: "Done" },
];

const LIST_NAMES = Object.fromEntries(TRELLO_LISTS.map((l) => [l.id, l.name]));
const LOCAL_STATUS: Record<string, string> = {
	"list-progress": "in-progress",
	"list-review": "in-review",
	"list-done": "completed",
};

export interface TrelloCardSeed {
	/** Full card id (24 hex, as Trello's); default card-<shortLink> */
	id?: string;
	/** List id: list-todo, list-progress, list-review, list-done */
	list: string;
	idMembers?: string[];
	due?: string;
	comments?: string[];
	attachments?: { id: string; name: string; url: string }[];
}

/**
 * Build a workspace whose board holds `cards`, keyed by 8-character
 * shortLink. `localIds` picks the cards that also sit in cycle.toon
 * (default: all of them).
 */
export function makeTrelloWorkspace(
	cards: Record<string, TrelloCardSeed>,
	options: {
		localIds?: string[];
		localConfig?: Record<string, unknown>;
	} = {},
): LinearWorkspace {
	const dir = mkdtempSync(path.join(tmpdir(), "ttt-trello-test-"));
	const statePath = path.join(dir, "mock-trello.json");
	const logPath = path.join(dir, "requests.jsonl");
	writeFileSync(statePath, JSON.stringify({ lists: TRELLO_LISTS, cards }));
	writeFileSync(logPath, "");
	writeFileSync(
		path.join(dir, "config.toon"),
		encode({
			source: { type: "trello" },
			teams: { dev: { id: "board-1", name: "Dev" } },
			users: { me: { id: "m1", email: "", displayName: "Me" } },
			status_transitions: {
				todo: "Todo",
				in_progress: "In Progress",
				done: "Done",
				testing: "Review",
			},
		}),
	);
	writeFileSync(
		path.join(dir, "local.toon"),
		encode({
			current_user: "me",
			team: "dev",
			status_source: "remote",
			...options.localConfig,
		}),
	);
	const localIds = options.localIds ?? Object.keys(cards);
	writeFileSync(
		path.join(dir, "cycle.toon"),
		encode({
			cycleId: "board-1",
			cycleName: "Dev",
			updatedAt: "2026-09-01T00:00:00.000Z",
			tasks: localIds.map((id) => ({
				id,
				linearId: cards[id].id ?? `card-${id}`,
				sourceId: cards[id].id ?? `card-${id}`,
				sourceType: "trello",
				title: `Card ${id}`,
				status: LIST_NAMES[cards[id].list],
				localStatus: LOCAL_STATUS[cards[id].list] ?? "pending",
				priority: 0,
				labels: [],
			})),
		}),
	);
	return {
		dir,
		statePath,
		logPath,
		preload: path.join(scriptsDir, "test-support/trello-mock.ts"),
		env: {
			TRELLO_API_KEY: "test-key",
			TRELLO_TOKEN: "test-token",
			MOCK_TRELLO_STATE: statePath,
			MOCK_TRELLO_LOG: logPath,
		},
	};
}

/** Each card's list name and comments on the fake board. */
export function readBoard(
	workspace: LinearWorkspace,
): Record<string, { status: string; comments: string[] }> {
	const board = JSON.parse(readFileSync(workspace.statePath, "utf8")) as {
		cards: Record<string, TrelloCardSeed>;
	};
	return Object.fromEntries(
		Object.entries(board.cards).map(([id, card]) => [
			id,
			{ status: LIST_NAMES[card.list], comments: card.comments ?? [] },
		]),
	);
}
