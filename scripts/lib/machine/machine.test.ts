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
	test("credential variables, registered values, headers, and token shapes", () => {
		process.env.GH_TOKEN = "gh-planted-value-123456";
		process.env.SOME_SERVICE_PASSWORD = "planted-password-123456";
		registerSecret("registered-planted-123456");
		const text = [
			"GH gh-planted-value-123456",
			"pw planted-password-123456",
			"reg registered-planted-123456",
			"Authorization: Bearer abc.def.ghi-jkl",
			'{"authorization":"token xyz123456789"}',
			"bearer QWERTYUIOPASDFGHJ",
			"ghp_abcdefghijklmnopqrstuv glpat-abcdefghijklmnopqrst lin_api_abcdefghijklmnopqrstu",
		].join("\n");
		const out = redactText(text);
		for (const leak of [
			"gh-planted-value-123456",
			"planted-password-123456",
			"registered-planted-123456",
			"abc.def.ghi-jkl",
			"xyz123456789",
			"QWERTYUIOPASDFGHJ",
			"ghp_abcdefghijklmnopqrstuv",
			"glpat-abcdefghijklmnopqrst",
			"lin_api_abcdefghijklmnopqrstu",
		]) {
			expect(out).not.toContain(leak);
		}
		expect(out).toContain(REDACTED);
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
	test("encoded forms and short values of a known secret are gone", () => {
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
		expect(out).not.toContain(SHORT);
	});

	test("query-string tokens, short bearer tokens, and nested Authorization values", () => {
		const doc = {
			url: "https://api.trello.com/1/cards?key=abc123&token=xyz789",
			gitlab: "https://gitlab.com/api/v4/x?private_token=pq12",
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
		for (const leaked of [
			"abc123",
			"xyz789",
			"pq12",
			"k1",
			"dXNlcjpwYXNz",
			"glx9",
			"deep-auth-value",
		]) {
			expect(line).not.toContain(leaked);
		}
		const parsed = JSON.parse(line);
		expect(parsed).toMatchObject({ plain: "ok", count: 3, flag: true });
	});

	test("a secret equal to JSON syntax keeps the document valid", () => {
		registerSecret("true,");
		const line = serializeDocument({ a: true, b: [1, 2], s: "x true, y" });
		expect(JSON.parse(line)).toMatchObject({ a: true, b: [1, 2] });
		expect(line).not.toContain("x true, y");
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

describe("R2-F001: header-shaped text inside a string", () => {
	const cases: [string, string][] = [
		['Authorization: ["Basic hdr-secret-a1"]', "hdr-secret-a1"],
		["Authorization: Basic hdr-secret-a2", "hdr-secret-a2"],
		['authorization="Bearer hdr-secret-a3"', "hdr-secret-a3"],
		["Proxy-Authorization = 'hdr-secret-a4'", "hdr-secret-a4"],
		['{"Authorization":"Bearer hdr-secret-a5"}', "hdr-secret-a5"],
		['{\\"Authorization\\":\\"hdr-secret-a6\\"}', "hdr-secret-a6"],
		["PRIVATE-TOKEN: hdr-secret-a7", "hdr-secret-a7"],
		['token: ["one", "hdr-secret-a8"]', "hdr-secret-a8"],
		["'token': 'hdr-secret-a9'", "hdr-secret-a9"],
		['Authorization: ["Basic hdr-secret-b1', "hdr-secret-b1"],
		['x-api-key="hdr-secret-b2", other=1', "hdr-secret-b2"],
	];
	for (const [text, secret] of cases) {
		test(text, () => {
			// The whole field goes: no pattern can tell where its value ends
			const out = redactText(`before ${text} after`);
			expect(out).not.toContain(secret);
			expect(out).toBe(REDACTED);
		});
	}
});

describe("R3-F001: a field with an auth-header name is replaced whole", () => {
	const cases: string[] = [
		'Authorization: Digest username="r3-a1", realm="r3-a2", nonce=r3-a3, uri="/x", response=r3-a4',
		"Authorization: Digest username=r3-b1, realm=r3-b2, nonce=r3-b3",
		"Proxy-Authorization: Bearer r3-c1 r3-c2",
		"Authorization: Basic r3-d1 trailing-r3-d2",
		'Authorization: "Digest username=\\"r3-e1\\", nonce=\\"r3-e2\\""',
		"PRIVATE-TOKEN: r3-f1 r3-f2",
		"X-API-Key = r3-g1; r3-g2",
		'{"Authorization":"Digest username=\\"r3-h1\\", nonce=r3-h2"}',
		'Authorization: ["Digest r3-i1", "r3-i2"]',
	];
	for (const text of cases) {
		test(text, () => {
			const out = redactText(`before ${text}\nnext line`);
			expect(out).not.toMatch(/r3-[a-z]\d/);
			expect(out).toBe(REDACTED);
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

describe("R4-F001: a field that carries a credential structure is replaced whole", () => {
	const fields: string[] = [
		// Pretty-printed JSON, multi-line, nested
		'leak {\n  "Authorization": [\n    "Basic r4-a1"\n  ]\n}',
		'leak {\n  "headers": {\n    "nested": [\n      {\n        "PRIVATE-TOKEN":\n          "r4-b1"\n      }\n    ]\n  }\n}',
		'{"request":{"headers":{"x-api-key":["r4-c1","r4-c2"]}}}',
		'{\\"auth\\":{\\"client_secret\\":\\"r4-d1\\"}}',
		"{'github_token': 'r4-e1'}",
		// Unquoted keys and header lines
		"leak {Authorization: [\n  'Basic r4-f1'\n]}",
		"line one\nAuthorization: Digest username=r4-g1,\n  nonce=r4-g2\nline after",
		"leak Proxy-Authorization:\n  Bearer r4-h1",
		"token =\n r4-i1",
		"cookie: session=r4-j1",
	];
	for (const field of fields) {
		test(JSON.stringify(field), () => {
			expect(redactText(field)).toBe(REDACTED);
			expect(
				JSON.parse(serializeDocument({ title: field, keep: "plain" })),
			).toEqual({ title: REDACTED, keep: "plain" });
		});
	}

	test("a known value is masked wherever it appears, the field kept", () => {
		registerSecret("r4-known-value-1");
		const out = redactText("before r4-known-value-1 after\nr4-known-value-1");
		expect(out).toBe(`before ${REDACTED} after\n${REDACTED}`);
	});

	test("prose and ttt's own hints are not a credential structure", () => {
		for (const text of [
			"Authored by a token-env user",
			'Set it in your shell: export LINEAR_API_KEY="lin_api_xxxxx"',
			"status: in progress",
			'{"author": "me", "tokens": 3}',
		]) {
			expect(redactText(text)).toBe(text);
		}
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
