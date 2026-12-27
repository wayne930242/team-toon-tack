/**
 * Trello REST API Client
 * Low-level wrapper for Trello API calls
 */

import { registerSecret } from "./machine/redact.js";

const BASE_URL = "https://api.trello.com/1";

// ============================================
// Trello API Types
// ============================================

export interface TrelloBoard {
	id: string;
	name: string;
	desc: string;
	url: string;
	shortUrl: string;
	closed: boolean;
	idOrganization?: string;
}

export interface TrelloList {
	id: string;
	name: string;
	closed: boolean;
	pos: number;
	idBoard: string;
}

export interface TrelloCard {
	id: string;
	name: string;
	desc: string;
	url: string;
	shortUrl: string;
	shortLink: string;
	closed: boolean;
	pos: number;
	due?: string | null;
	dueComplete: boolean;
	idBoard: string;
	idList: string;
	idMembers: string[];
	idLabels: string[];
	labels: TrelloLabel[];
	badges: TrelloBadges;
	dateLastActivity: string;
}

export interface TrelloLabel {
	id: string;
	idBoard: string;
	name: string;
	color: string | null;
}

export interface TrelloMember {
	id: string;
	username: string;
	fullName: string;
	avatarUrl?: string | null;
}

export interface TrelloBadges {
	attachments: number;
	comments: number;
	checkItems: number;
	checkItemsChecked: number;
	description: boolean;
}

export interface TrelloAction {
	id: string;
	type: string;
	date: string;
	data: {
		text?: string;
		card?: { id: string; name: string };
		list?: { id: string; name: string };
		board?: { id: string; name: string };
	};
	memberCreator?: {
		id: string;
		username: string;
		fullName: string;
	};
}

export interface TrelloAttachment {
	id: string;
	name: string;
	url: string;
	date: string;
	mimeType?: string;
}

// ============================================
// Trello Client
// ============================================

/** A Trello API answer other than 2xx; `status` tells absent from failed. */
export class TrelloApiError extends Error {
	constructor(
		readonly status: number,
		readonly body: string,
	) {
		super(`Trello API error (${status}): ${body}`);
		this.name = "TrelloApiError";
	}

	/** Trello's answer for an id that names nothing: absent, not refused */
	get absent(): boolean {
		return this.status === 400 && /invalid id/i.test(this.body);
	}
}

/** Trello says the card or board does not exist (or the id is not one). */
export function isTrelloAbsent(error: unknown): boolean {
	return (
		error instanceof TrelloApiError && (error.status === 404 || error.absent)
	);
}

/** Trello refused the key or token. */
export function isTrelloRefused(error: unknown): boolean {
	return (
		error instanceof TrelloApiError &&
		(error.status === 401 || error.status === 403)
	);
}

export class TrelloClient {
	private apiKey: string;
	private token: string;

	constructor(apiKey: string, token: string) {
		registerSecret(apiKey);
		registerSecret(token);
		this.apiKey = apiKey;
		this.token = token;
	}

	/**
	 * Make an authenticated request to the Trello API
	 */
	private async request<T>(
		method: "GET" | "POST" | "PUT" | "DELETE",
		endpoint: string,
		body?: Record<string, unknown>,
	): Promise<T> {
		const url = new URL(`${BASE_URL}${endpoint}`);
		url.searchParams.set("key", this.apiKey);
		url.searchParams.set("token", this.token);

		const options: RequestInit = {
			method,
			headers: {
				Accept: "application/json",
			},
		};

		if (body && (method === "POST" || method === "PUT")) {
			options.headers = {
				...options.headers,
				"Content-Type": "application/json",
			};
			options.body = JSON.stringify(body);
		}

		let response: Response;
		try {
			response = await fetch(url.toString(), options);
		} catch (error) {
			// A network error may name the URL, key and token in it
			const message = error instanceof Error ? error.message : String(error);
			throw new Error(this.redact(message), { cause: error });
		}

		if (!response.ok) {
			// A gateway's error page may echo the request URL
			const errorText = this.redact(await response.text());
			throw new TrelloApiError(response.status, errorText);
		}

		return response.json() as Promise<T>;
	}

	/** `text` with the key and token taken out, before it reaches any output. */
	private redact(text: string): string {
		let clean = text;
		for (const secret of [this.apiKey, this.token]) {
			if (!secret) continue;
			for (const form of new Set([secret, encodeURIComponent(secret)])) {
				clean = clean.split(form).join("[redacted]");
			}
		}
		return clean;
	}

	/** Read the token's member: throws the answer that refused it. */
	async checkCredentials(): Promise<void> {
		await this.request<TrelloMember>("GET", "/members/me");
	}

	/**
	 * Validate the API credentials
	 */
	async validateCredentials(): Promise<boolean> {
		try {
			await this.request<TrelloMember>("GET", "/members/me");
			return true;
		} catch (error) {
			// Refused is false; a failure to ask (429, 5xx, network) is thrown
			if (isTrelloRefused(error)) return false;
			throw error;
		}
	}

	/**
	 * Get the current user
	 */
	async getCurrentUser(): Promise<TrelloMember> {
		return this.request<TrelloMember>("GET", "/members/me");
	}

	/**
	 * Get all boards for the authenticated user
	 */
	async getBoards(): Promise<TrelloBoard[]> {
		return this.request<TrelloBoard[]>(
			"GET",
			"/members/me/boards?filter=open&fields=id,name,desc,url,shortUrl,closed,idOrganization",
		);
	}

	/**
	 * Get a specific board by ID
	 */
	async getBoard(boardId: string): Promise<TrelloBoard> {
		return this.request<TrelloBoard>(
			"GET",
			`/boards/${boardId}?fields=id,name,desc,url,shortUrl,closed,idOrganization`,
		);
	}

	/**
	 * Get all lists on a board
	 */
	async getBoardLists(boardId: string): Promise<TrelloList[]> {
		return this.request<TrelloList[]>(
			"GET",
			`/boards/${boardId}/lists?filter=open&fields=id,name,closed,pos,idBoard`,
		);
	}

	/**
	 * Get all cards on a board
	 */
	async getBoardCards(boardId: string): Promise<TrelloCard[]> {
		return this.request<TrelloCard[]>(
			"GET",
			`/boards/${boardId}/cards?filter=open&fields=id,name,desc,url,shortUrl,shortLink,closed,pos,due,dueComplete,idBoard,idList,idMembers,idLabels,labels,badges,dateLastActivity&attachments=false&members=false`,
		);
	}

	/**
	 * Get all labels on a board
	 */
	async getBoardLabels(boardId: string): Promise<TrelloLabel[]> {
		return this.request<TrelloLabel[]>(
			"GET",
			`/boards/${boardId}/labels?fields=id,idBoard,name,color`,
		);
	}

	/**
	 * Get all members of a board
	 */
	async getBoardMembers(boardId: string): Promise<TrelloMember[]> {
		return this.request<TrelloMember[]>(
			"GET",
			`/boards/${boardId}/members?fields=id,username,fullName,avatarUrl`,
		);
	}

	getCardClaim(cardId: string) {
		return this.request<Pick<TrelloCard, "idList" | "idMembers">>(
			"GET",
			`/cards/${cardId}?fields=idList,idMembers`,
		);
	}

	/**
	 * Get a specific card by ID
	 */
	async getCard(cardId: string): Promise<TrelloCard> {
		return this.request<TrelloCard>(
			"GET",
			`/cards/${cardId}?fields=id,name,desc,url,shortUrl,shortLink,closed,pos,due,dueComplete,idBoard,idList,idMembers,idLabels,labels,badges,dateLastActivity&attachments=false&members=false`,
		);
	}

	/**
	 * Get card attachments
	 */
	async getCardAttachments(cardId: string): Promise<TrelloAttachment[]> {
		return this.request<TrelloAttachment[]>(
			"GET",
			`/cards/${cardId}/attachments?fields=id,name,url,date,mimeType`,
		);
	}

	/**
	 * Get card comments (actions of type commentCard)
	 */
	async getCardComments(cardId: string): Promise<TrelloAction[]> {
		return this.request<TrelloAction[]>(
			"GET",
			// 1000 is the most Trello returns; the default is 50
			`/cards/${cardId}/actions?filter=commentCard&limit=1000`,
		);
	}

	/**
	 * Update a card
	 */
	async updateCard(
		cardId: string,
		data: Partial<{
			name: string;
			desc: string;
			idList: string;
			due: string | null;
			dueComplete: boolean;
			closed: boolean;
			idMembers: string[];
			idLabels: string[];
		}>,
	): Promise<TrelloCard> {
		return this.request<TrelloCard>("PUT", `/cards/${cardId}`, data);
	}

	/**
	 * Add a comment to a card
	 */
	async addComment(cardId: string, text: string): Promise<TrelloAction> {
		return this.request<TrelloAction>(
			"POST",
			`/cards/${cardId}/actions/comments`,
			{
				text,
			},
		);
	}

	/**
	 * Create a new card
	 */
	async createCard(data: {
		name: string;
		idList: string;
		desc?: string;
		due?: string;
		idMembers?: string[];
		idLabels?: string[];
	}): Promise<TrelloCard> {
		return this.request<TrelloCard>("POST", "/cards", data);
	}

	/**
	 * Search for cards
	 */
	async searchCards(
		query: string,
		options?: {
			idBoards?: string[];
			modelTypes?: string[];
			partial?: boolean;
		},
	): Promise<{ cards: TrelloCard[] }> {
		const params = new URLSearchParams();
		params.set("query", query);
		params.set("modelTypes", options?.modelTypes?.join(",") ?? "cards");
		if (options?.idBoards) {
			params.set("idBoards", options.idBoards.join(","));
		}
		if (options?.partial !== undefined) {
			params.set("partial", String(options.partial));
		}

		const url = `/search?${params.toString()}`;
		return this.request<{ cards: TrelloCard[] }>("GET", url);
	}

	/**
	 * Get authorization URL for OAuth token generation
	 */
	static getAuthorizationUrl(
		apiKey: string,
		options?: {
			name?: string;
			scope?: string;
			expiration?: string;
			returnUrl?: string;
		},
	): string {
		const url = new URL("https://trello.com/1/authorize");
		url.searchParams.set("key", apiKey);
		url.searchParams.set("name", options?.name ?? "Team Toon Tack");
		url.searchParams.set("scope", options?.scope ?? "read,write");
		url.searchParams.set("expiration", options?.expiration ?? "never");
		url.searchParams.set("response_type", "token");
		if (options?.returnUrl) {
			url.searchParams.set("return_url", options.returnUrl);
		}
		return url.toString();
	}
}
