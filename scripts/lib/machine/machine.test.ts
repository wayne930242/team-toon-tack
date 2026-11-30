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
	stderrLine,
	TttError,
} from "./index.js";
import { REDACTED, redactText, redactValue, registerSecret } from "./redact.js";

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
				Object.assign(new Error("Authentication required"), {
					type: "AuthenticationError",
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

	test("every string of a value is redacted, keys included; other values stay", () => {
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
			nested: { [REDACTED]: "x" },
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
