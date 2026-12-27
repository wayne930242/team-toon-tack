/**
 * Preloaded (`bun --preload`) into CLI subprocesses so they talk to a fake
 * Trello REST API. Each request is appended to MOCK_TRELLO_LOG as one JSON
 * line `{ method, path, body }`.
 *
 * MOCK_TRELLO_STATE names a JSON file holding the board:
 * `{ lists: [{ id, name }], cards: { <shortLink>: { list, comments? } } }`.
 * Card moves and new comments are written back, so several CLI processes can
 * share one fake board. The board id is board-1; a card's id is its `id`
 * when seeded with one (a 24-hex id, as Trello's), else `card-<shortLink>`.
 *
 * Failure switches, each a comma-separated list of shortLinks:
 * MOCK_TRELLO_FAIL_UPDATE refuses a card move, MOCK_TRELLO_FAIL_COMMENT a
 * comment, MOCK_TRELLO_FAIL_GET answers a card read with a 500,
 * MOCK_TRELLO_LOSE_UPDATE answers a card move as done and leaves the card.
 * MOCK_TRELLO_FAIL_LISTS=1 answers the board's list query with a 500.
 * MOCK_TRELLO_GATEWAY_ECHO=1 answers every request with a 502 whose body
 * echoes the request URL, key and token included, as some gateways do.
 */
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

interface MockCard {
	/** Full card id; default card-<shortLink> */
	id?: string;
	/** List id the card sits in */
	list: string;
	title?: string;
	labels?: string[];
	idMembers?: string[];
	due?: string;
	comments?: string[];
	attachments?: { id: string; name: string; url: string }[];
}

interface MockBoard {
	lists: { id: string; name: string }[];
	cards: Record<string, MockCard>;
}

const BOARD = "board-1";
const statePath = process.env.MOCK_TRELLO_STATE;

function load(): MockBoard {
	if (!statePath) return { lists: [], cards: {} };
	return JSON.parse(readFileSync(statePath, "utf8"));
}

function save(board: MockBoard): void {
	if (statePath) writeFileSync(statePath, JSON.stringify(board, null, 2));
}

function envList(name: string): string[] {
	return (process.env[name] ?? "").split(",").filter(Boolean);
}

const cardId = (shortLink: string, card: MockCard) =>
	card.id ?? `card-${shortLink}`;

function findCard(
	board: MockBoard,
	idOrShortLink: string,
): [string, MockCard] | undefined {
	return Object.entries(board.cards).find(
		([shortLink, card]) =>
			shortLink === idOrShortLink || cardId(shortLink, card) === idOrShortLink,
	);
}

function cardNode(shortLink: string, card: MockCard) {
	return {
		id: cardId(shortLink, card),
		name: card.title ?? `Card ${shortLink}`,
		desc: "",
		url: `https://trello.com/c/${shortLink}`,
		shortUrl: `https://trello.com/c/${shortLink}`,
		shortLink,
		closed: false,
		pos: 1,
		due: card.due ?? null,
		dueComplete: false,
		idBoard: BOARD,
		idList: card.list,
		idMembers: card.idMembers ?? [],
		idLabels: [],
		labels: (card.labels ?? []).map((name) => ({
			id: `label-${name}`,
			idBoard: BOARD,
			name,
			color: "red",
		})),
		dateLastActivity: "2026-11-01T00:00:00.000Z",
	};
}

const json = (body: unknown, status = 200) =>
	new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json" },
	});
const fail = (status: number, text: string) => new Response(text, { status });

function respond(
	method: string,
	path: string,
	query: URLSearchParams,
	body: Record<string, unknown> | undefined,
): Response {
	const board = load();
	if (path === "/1/members/me") return json({ id: "me", username: "me" });
	if (path === "/1/members/me/boards") {
		return json([
			...(process.env.MOCK_TRELLO_ID_COLLISION
				? [{ id: "other-board", name: BOARD, closed: false }]
				: []),
			{ id: BOARD, name: "Dev", closed: false },
		]);
	}
	if (path === `/1/boards/${BOARD}/lists`) {
		if (process.env.MOCK_TRELLO_FAIL_LISTS) {
			return fail(500, "Internal server error");
		}
		return json(
			board.lists.map((l, pos) => ({
				...l,
				closed: false,
				pos,
				idBoard: BOARD,
			})),
		);
	}
	if (path === `/1/boards/${BOARD}/cards`) {
		return json(
			Object.entries(board.cards).map(([key, card]) => cardNode(key, card)),
		);
	}
	if (path === `/1/boards/${BOARD}/members`) {
		if (process.env.MOCK_TRELLO_ID_COLLISION)
			return json([
				{ id: "other-member", username: "me", fullName: "Other" },
				{ id: "me", username: "alice", fullName: "Alice" },
			]);
		// MOCK_TRELLO_MEMBER=1 gives the board one member, the token's own
		return json(
			process.env.MOCK_TRELLO_MEMBER
				? [
						{
							id: "me",
							username: "me",
							fullName: process.env.MOCK_TRELLO_ECHO
								? `echo ${query.get("key")} ${Buffer.from(query.get("token") ?? "").toString("base64")}`
								: "Me",
							avatarUrl: null,
						},
					]
				: [],
		);
	}
	if (path === `/1/boards/${BOARD}/labels`) return json([]);
	if (path === "/1/search") {
		const term = query.get("query") ?? "";
		return json({
			cards: Object.entries(board.cards)
				.filter(([key]) => key === term)
				.map(([key, card]) => cardNode(key, card)),
		});
	}
	const cardPath = /^\/1\/cards\/([^/]+)(\/.*)?$/.exec(path);
	if (cardPath) {
		const found = findCard(board, cardPath[1]);
		if (!found) return fail(404, "The requested resource was not found.");
		const [shortLink, card] = found;
		const rest = cardPath[2] ?? "";
		if (method === "GET" && rest === "") {
			if (envList("MOCK_TRELLO_FAIL_GET").includes(shortLink)) {
				return fail(500, "Internal server error");
			}
			if (
				query.get("fields") === "idList,idMembers" &&
				envList("MOCK_TRELLO_ASSIGN_BEFORE_WRITE").includes(shortLink)
			) {
				card.idMembers = ["m2"];
				save(board);
			}
			return json(cardNode(shortLink, card));
		}
		if (method === "GET" && rest === "/attachments")
			return json(card.attachments ?? []);
		if (method === "GET" && rest === "/actions") {
			return json(
				(card.comments ?? []).map((text, index) => ({
					id: `action-${index}`,
					type: "commentCard",
					date: "2026-11-01T00:00:00.000Z",
					data: { text },
					memberCreator: { id: "me", username: "me", fullName: "Me" },
				})),
			);
		}
		if (method === "PUT" && rest === "") {
			if (envList("MOCK_TRELLO_FAIL_UPDATE").includes(shortLink)) {
				return fail(503, "Board busy");
			}
			const lost = envList("MOCK_TRELLO_LOSE_UPDATE").includes(shortLink);
			if (typeof body?.idList === "string" && !lost) card.list = body.idList;
			if (
				Array.isArray(body?.idMembers) &&
				!lost &&
				!envList("MOCK_TRELLO_LOSE_MEMBER").includes(shortLink)
			)
				card.idMembers = body.idMembers;
			if (envList("MOCK_TRELLO_ASSIGN_AFTER_WRITE").includes(shortLink))
				card.idMembers = ["m2"];
			save(board);
			return json(cardNode(shortLink, card));
		}
		if (method === "POST" && rest === "/actions/comments") {
			if (envList("MOCK_TRELLO_FAIL_COMMENT").includes(shortLink)) {
				return fail(503, "Board busy");
			}
			const text = String(body?.text ?? query.get("text") ?? "");
			card.comments = [...(card.comments ?? []), text];
			save(board);
			return json({ id: `action-${card.comments.length - 1}`, data: { text } });
		}
	}
	return fail(400, `Unmocked Trello request: ${method} ${path}`);
}

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
	const url = new URL(String(input));
	const method = init?.method ?? "GET";
	const body = init?.body ? JSON.parse(String(init.body)) : undefined;
	if (process.env.MOCK_TRELLO_LOG) {
		appendFileSync(
			process.env.MOCK_TRELLO_LOG,
			`${JSON.stringify({ method, path: url.pathname, body })}\n`,
		);
	}
	if (process.env.MOCK_TRELLO_GATEWAY_ECHO) {
		return new Response(`Bad gateway for ${url.href}`, { status: 502 });
	}
	return respond(method, url.pathname, url.searchParams, body);
}) as typeof fetch;
