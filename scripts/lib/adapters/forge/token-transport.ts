/**
 * The `token` transport: `fetch` against the forge's REST API with a
 * bearer token read from one environment variable (or `.ttt/.env`) at each
 * request. The token is never written, printed, or put in an error: an
 * answer or a network error that echoes it has it replaced first.
 */
import { bearerValue } from "../../credential-names.js";
import { TttError } from "../../machine/index.js";
import { registerSecret } from "../../machine/redact.js";
import {
	ForgeHttpError,
	type ForgeResponse,
	type ForgeTransport,
} from "./transport.js";

export type ForgeProvider = "github" | "gitlab";

/** The REST API root of a forge host. */
export function apiRoot(provider: ForgeProvider, host: string): string {
	if (provider === "gitlab") return `https://${host}/api/v4`;
	const name = host.toLowerCase();
	if (name === "github.com") return "https://api.github.com";
	// GitHub Enterprise Cloud with data residency serves its API at api.<host>
	if (name.endsWith(".ghe.com")) return `https://api.${name}`;
	return `https://${host}/api/v3`;
}

const HIDDEN = "[token hidden]";

/** `text` with every occurrence of `token` replaced. */
export function hideToken(text: string, token: string): string {
	return token ? text.split(token).join(HIDDEN) : text;
}

export class TokenTransport implements ForgeTransport {
	readonly forge: string;
	private readonly root: string;

	constructor(
		provider: ForgeProvider,
		readonly host: string,
		/** The variable holding the token, named in errors */
		readonly tokenEnv: string,
		private readonly readToken: () => string | undefined,
	) {
		this.forge = provider === "gitlab" ? "GitLab" : "GitHub";
		this.root = apiRoot(provider, host);
	}

	async request(
		method: string,
		path: string,
		body?: unknown,
	): Promise<ForgeResponse> {
		const token = bearerValue(this.readToken());
		registerSecret(token);
		if (!token) {
			throw new TttError(
				"auth",
				`${this.tokenEnv} is empty: auth token reads the ${this.forge} token from it. Set it in the environment or .ttt/.env (ttt takes no token flag), or rerun init with --auth cli.`,
			);
		}
		const url = `${this.root}/${path.replace(/^\/+/, "")}`;
		let response: Response;
		try {
			response = await fetch(url, {
				method,
				headers: {
					Authorization: `Bearer ${token}`,
					Accept:
						this.forge === "GitHub"
							? "application/vnd.github+json"
							: "application/json",
					"Content-Type": "application/json",
					"User-Agent": "team-toon-tack",
				},
				body: body === undefined ? undefined : JSON.stringify(body),
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			// The cause keeps the connection error's code (ECONNRESET, ...)
			throw new Error(
				`${this.forge} request to ${this.host} failed: ${hideToken(message, token)}`,
				{ cause: error },
			);
		}
		const bytes = Buffer.from(await response.arrayBuffer());
		const text = hideToken(bytes.toString("utf8"), token);
		let parsed: unknown = null;
		if (text.trim()) {
			try {
				parsed = JSON.parse(text);
			} catch {
				parsed = { message: text.slice(0, 300) };
			}
		}
		if (response.status === 401) {
			throw new ForgeHttpError(
				401,
				`${this.forge} refused the token in ${this.tokenEnv} (401): it is expired, revoked, or for another host than ${this.host}.`,
			);
		}
		return { status: response.status, body: parsed };
	}
}
