import { describe, expect, test } from "bun:test";
import { ForgeHttpError } from "../adapters/forge/transport.js";
import { TicketIdTakenError } from "../cycle-cache.js";
import { HandoffRefusal } from "../handoff/verify.js";
import { LinearAuthError } from "../linear-auth.js";
import { MigrationInProgressError } from "../migration-marker.js";
import { OrderError } from "../order/types.js";
import { TrelloApiError } from "../trello.js";
import {
	classify,
	codeOfExit,
	EXIT_CODES,
	exitOutcome,
	stderrLine,
	TttError,
} from "./index.js";
import {
	basicAuthorization,
	REDACTED,
	redactText,
	redactValue,
	registerSecret,
	serializeDocument,
	userKeyed,
} from "./redact.js";

describe("classify", () => {
	test("each error class names its code in the table", () => {
		const cases: [unknown, string][] = [
			[new TttError("usage", "x"), "usage"],
			[new OrderError("stage forbids it"), "refused"],
			[new OrderError("Usage: ttt order show <id>", "usage"), "usage"],
			[new HandoffRefusal("preview changed", "conflict"), "conflict"],
			[new LinearAuthError("no key"), "auth"],
			[new MigrationInProgressError("migrating"), "conflict"],
			[new TicketIdTakenError("taken"), "conflict"],
			[new ForgeHttpError(401, "Bad credentials"), "auth"],
			[new ForgeHttpError(404, "Not Found"), "not_found"],
			[new ForgeHttpError(409, "Conflict"), "conflict"],
			[new ForgeHttpError(502, "Bad Gateway"), "network"],
			[new TrelloApiError(400, "invalid id"), "not_found"],
			[new TrelloApiError(429, "rate limited"), "network"],
			[
				// A GraphQL answer that names its type (extensions.type)
				Object.assign(new Error("Authentication required"), {
					type: "AuthenticationError",
					errors: [{ type: "AuthenticationError" }],
				}),
				"auth",
			],
			[
				Object.assign(new Error("connect"), { code: "ECONNREFUSED" }),
				"network",
			],
			[new TypeError("fetch failed"), "network"],
			[
				Object.assign(new Error("no such file"), { code: "ENOENT" }),
				"not_found",
			],
			[new Error("boom"), "internal"],
			["a string", "internal"],
		];
		for (const [error, code] of cases) {
			expect(classify(error).code).toBe(code as never);
		}
	});

	test("TttError details travel with it", () => {
		expect(classify(new TttError("not_found", "gone", { id: "MP-1" }))).toEqual(
			{ code: "not_found", message: "gone", details: { id: "MP-1" } },
		);
	});

	test("every exit status maps back to its code", () => {
		for (const [code, status] of Object.entries(EXIT_CODES)) {
			if (code === "ok") continue;
			expect(codeOfExit(status)).toBe(code as never);
		}
		expect(codeOfExit(42)).toBe("internal");
	});
});

describe("redact", () => {
	test("credential variables and registered values; nothing guessed", () => {
		process.env.GH_TOKEN = "gh-planted-value-123456";
		process.env.SOME_SERVICE_PASSWORD = "planted-password-123456";
		registerSecret("registered-planted-123456");
		const guessed = [
			"pw planted-password-123456",
			"Authorization: Bearer abc.def.ghi-jkl",
			'{"authorization":"token xyz123456789"}',
			"ghp_abcdefghijklmnopqrstuv glpat-abcdefghijklmnopqrst",
		];
		const text = [
			"GH gh-planted-value-123456",
			"reg registered-planted-123456",
			...guessed,
		].join("\n");
		const out = redactText(text);
		expect(out).not.toContain("gh-planted-value-123456");
		expect(out).not.toContain("registered-planted-123456");
		// Not a secret ttt holds: user text stays as written
		for (const line of guessed) expect(out).toContain(line);
		delete process.env.GH_TOKEN;
		delete process.env.SOME_SERVICE_PASSWORD;
	});

	test("every string value is redacted; keys and other values stay", () => {
		registerSecret("planted-deep-value-123456");
		expect(
			redactValue({
				n: 1,
				ok: true,
				none: null,
				list: ["a planted-deep-value-123456"],
				nested: { "planted-deep-value-123456": "x" },
				set: new Set(["planted-deep-value-123456"]),
			}),
		).toEqual({
			n: 1,
			ok: true,
			none: null,
			list: [`a ${REDACTED}`],
			nested: { "planted-deep-value-123456": "x" },
			set: [REDACTED],
		});
	});
});

describe("F001: stderr lines", () => {
	test("an error prints its message only, an object never its fields", () => {
		const error = Object.assign(new Error("request failed"), {
			config: { headers: { Authorization: "Bearer raw-config-secret-1" } },
			response: { request: { token: "raw-config-secret-2" } },
		});
		const line = stderrLine([
			"cancel:",
			error,
			{ headers: { Authorization: "raw-config-secret-3" } },
			42,
		]);
		expect(line).toContain("cancel:");
		expect(line).toContain("request failed");
		expect(line).toContain("42");
		expect(line).not.toContain("raw-config-secret");
	});
});

describe("F002: scrubbing at the serialization boundary", () => {
	const ENCODED = "s3cr/et+v@l=ue#9 &x";
	const SHORT = "Zq7w";
	test("encoded forms of a known secret are gone; a value under 8 characters stays", () => {
		registerSecret(ENCODED);
		registerSecret(SHORT);
		const text = [
			ENCODED,
			encodeURIComponent(ENCODED),
			encodeURIComponent(ENCODED).toLowerCase(),
			encodeURI(ENCODED),
			JSON.stringify(ENCODED),
			encodeURIComponent(ENCODED).replace(/%20/g, "+"),
			`id ${SHORT}.`,
		].join(" | ");
		const out = redactText(text);
		expect(out).not.toContain("s3cr");
		expect(out).not.toContain("ue%23");
		expect(out).toContain(`id ${SHORT}.`);
	});

	test("values under ttt's credential keys are blanked; other text stays", () => {
		const doc = {
			url: "https://api.trello.com/1/cards?key=abc123&token=xyz789",
			header: "Bearer k1",
			request: {
				headers: {
					Authorization: "Basic dXNlcjpwYXNz",
					"PRIVATE-TOKEN": "glx9",
				},
				nested: [{ authorization: { value: "deep-auth-value" } }],
			},
			plain: "ok",
			count: 3,
			flag: true,
		};
		const line = serializeDocument(doc);
		for (const leaked of ["dXNlcjpwYXNz", "glx9", "deep-auth-value"]) {
			expect(line).not.toContain(leaked);
		}
		expect(JSON.parse(line)).toMatchObject({
			url: doc.url,
			header: "Bearer k1",
			plain: "ok",
			count: 3,
			flag: true,
		});
	});

	test("a secret equal to JSON syntax keeps the document valid", () => {
		registerSecret('true,"b":');
		const line = serializeDocument({
			a: true,
			b: [1, 2],
			s: 'x true,"b": y',
		});
		expect(JSON.parse(line)).toEqual({
			a: true,
			b: [1, 2],
			s: `x ${REDACTED} y`,
		});
	});
});

describe("F008: an interrupt keeps its exit status", () => {
	test("130 and 143 stay, with no envelope; other statuses get one", () => {
		for (const status of [130, 143]) {
			expect(exitOutcome(status, true)).toEqual({ exitCode: status });
			expect(exitOutcome(status, false)).toEqual({ exitCode: status });
		}
		const failed = exitOutcome(7, true);
		expect(failed.exitCode).toBe(7);
		expect(failed.document).toMatchObject({ ok: false });
		expect(exitOutcome(7, false)).toEqual({ exitCode: 7 });
	});
});

describe("R2-F002: only string leaves are scrubbed", () => {
	const LEGACY: [string, unknown][] = [
		[
			"config paths",
			{
				config: "/w/.ttt/config.toon",
				local: "/w/.ttt/local.toon",
				cycle: "/w/.ttt/cycle.toon",
				env: "/w/.ttt/.env",
				project: "/w/.ttt/project.toon",
				cache: "/w/.ttt/cache",
			},
		],
		[
			"label list",
			[
				{ name: "bug", color: "#d73a4a", description: "Something broken" },
				{ name: "status: in progress", color: "#0e8a16", description: "" },
			],
		],
		[
			"init",
			{
				source: "github",
				host: "github.com",
				repo: "o/r",
				user: "me",
				labels: {
					in_progress: { name: "wip", action: "bound" },
					in_review: { name: "review", action: "created", color: "#123456" },
				},
			},
		],
		[
			"init --resolve",
			{
				board: { id: "board-1", name: "Dev" },
				member: { id: "me", username: "alice", fullName: "Alice" },
			},
		],
	];
	for (const [name, doc] of LEGACY) {
		test(`${name}: a credential equal to a separator or key keeps every byte`, () => {
			const plain = JSON.stringify(doc);
			const fragments = [
				...plain.matchAll(/[,{]"[A-Za-z_]+":"?/g),
				...plain.matchAll(/"[A-Za-z_]{4,}"/g),
				...plain.matchAll(/[A-Za-z_]{4,}(?=":)/g),
			].map((m) => m[0]);
			expect(fragments.length).toBeGreaterThan(0);
			for (const fragment of fragments) {
				// A fragment that is also inside a value would be scrubbed there,
				// rightly: only fragments of the syntax and keys are checked
				const inValue = JSON.stringify(doc, (_k, v) =>
					typeof v === "string" && v.includes(fragment) ? "HIT" : v,
				).includes('"HIT"');
				if (inValue) continue;
				if (fragment.length < 4) continue;
				// A known credential variable: scrubbed from 4 characters
				const before = process.env.TRELLO_TOKEN;
				process.env.TRELLO_TOKEN = fragment;
				try {
					const line = serializeDocument(doc);
					expect({ fragment, line }).toEqual({ fragment, line: plain });
					expect(JSON.parse(line)).toEqual(doc);
				} finally {
					if (before === undefined) delete process.env.TRELLO_TOKEN;
					else process.env.TRELLO_TOKEN = before;
				}
			}
		});
	}
});

describe("R3-F002: user-keyed maps", () => {
	test("a user's key holding or naming a secret is masked; schema keys stay", () => {
		registerSecret("r3-key-secret-value");
		const doc = {
			apiKey: "schema",
			map: userKeyed({
				todo: "Todo",
				"x r3-key-secret-value": "a",
				DEPLOY_TOKEN: "b",
				password: "c",
			}),
		};
		expect(JSON.parse(serializeDocument(doc))).toEqual({
			apiKey: REDACTED,
			map: {
				todo: "Todo",
				[REDACTED]: REDACTED,
				"[redacted 2]": REDACTED,
				"[redacted 3]": REDACTED,
			},
		});
	});
});

describe("R4-F002: user-keyed maps are checked at every depth", () => {
	test("nested secret keys are masked; placeholders never collide", () => {
		registerSecret("r4-nested-key-secret");
		const doc = {
			map: userKeyed({
				"[redacted]": "kept",
				"[redacted 2]": "kept too",
				DEPLOY_TOKEN: "a",
				nested: {
					"r4-nested-key-secret": "b",
					"[redacted]": "inner kept",
					deeper: [{ client_secret: "c", plain: "d" }],
				},
			}),
		};
		expect(JSON.parse(serializeDocument(doc))).toEqual({
			map: {
				"[redacted]": "kept",
				"[redacted 2]": "kept too",
				"[redacted 3]": REDACTED,
				nested: {
					"[redacted]": "inner kept",
					"[redacted 2]": REDACTED,
					deeper: [{ "[redacted]": REDACTED, plain: "d" }],
				},
			},
		});
	});
});

describe("R5-F001: only the secrets ttt holds are masked; user text stays", () => {
	test("text without a known secret comes out unchanged", () => {
		for (const text of [
			"Authorization: add unit tests",
			'leak {\n  "Authorization": [\n    "Basic dXNlcjpwYXNz"\n  ]\n}',
			"Bearer abcdefghijklmnop",
			"https://example.com/?token=abcdefghijkl&x=1",
			"https://user:pass@example.com/",
			"ghp_abcdefghijklmnopqrstuvwxyz0123",
			"token: ['one', 'two']",
		]) {
			expect(redactText(text)).toBe(text);
			expect(
				JSON.parse(serializeDocument({ title: text, labels: [text] })),
			).toEqual({ title: text, labels: [text] });
		}
	});

	test("a known secret is masked in any field, raw, URL-encoded, and base64", () => {
		const secret = "r5+known/secret=value";
		registerSecret(secret);
		for (const text of [
			`title ${secret} end`,
			`https://x.test/?token=${encodeURIComponent(secret)}&a=1`,
			`Basic ${Buffer.from(secret).toString("base64")}`,
			`error: request failed (${secret})`,
		]) {
			const out = redactText(text);
			expect(out).toContain(REDACTED);
			expect(out).not.toContain(secret);
			expect(out).not.toContain(encodeURIComponent(secret));
			expect(out).not.toContain(Buffer.from(secret).toString("base64"));
		}
	});

	test("a Basic credential ttt builds is masked in its wire form", () => {
		const header = basicAuthorization("r5-user", "r5-basic-password");
		const wire = header.slice("Basic ".length);
		expect(Buffer.from(wire, "base64").toString()).toBe(
			"r5-user:r5-basic-password",
		);
		expect(redactText(`sent ${header}`)).toBe(`sent Basic ${REDACTED}`);
	});

	test("a known value under 8 characters is not masked", () => {
		registerSecret("short7x");
		expect(redactText("a short7x word")).toBe("a short7x word");
	});
});

describe("R5-F002: a sensitive user key masks its whole subtree", () => {
	test("one placeholder key, one masked value, no child key kept", () => {
		registerSecret("r5-linear-key-0123456789");
		const doc = {
			map: userKeyed({
				testing: {
					DEPLOY_TOKEN: { "r5-linear-key-0123456789": "x", plain: "y" },
					"x r5-linear-key-0123456789": [{ inner: { deeper: "z" } }],
					keep: { plain: "stays" },
				},
			}),
		};
		expect(JSON.parse(serializeDocument(doc))).toEqual({
			map: {
				testing: {
					[REDACTED]: REDACTED,
					"[redacted 2]": REDACTED,
					keep: { plain: "stays" },
				},
			},
		});
	});
});
