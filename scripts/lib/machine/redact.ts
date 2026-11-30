/**
 * Secrets never reach a `--json` document: every string in it is scrubbed
 * of the values of the credential variables, of every value registered at
 * run time (a `.ttt/.env` value, a token a transport read, an OAuth token),
 * and of anything shaped like an Authorization header or a known token.
 */
import { credentialNames } from "../credential-names.js";

export const REDACTED = "[redacted]";

/** A variable whose name says it holds a credential. */
const SECRET_NAME =
	/(TOKEN|SECRET|API_?KEY|PASSWORD|PASSWD|CREDENTIAL|PRIVATE_KEY|AUTH)/i;

/** Values shorter than this are too common to replace safely. */
const MIN_LENGTH = 6;

const registered = new Set<string>();

/** Remember a credential value read at run time, so it is scrubbed too. */
export function registerSecret(value: string | undefined | null): void {
	const trimmed = value?.trim();
	if (trimmed && trimmed.length >= MIN_LENGTH) registered.add(trimmed);
}

function secretValues(): string[] {
	const values = new Set(registered);
	const add = (value: string | undefined) => {
		const trimmed = value?.trim();
		if (trimmed && trimmed.length >= MIN_LENGTH) values.add(trimmed);
	};
	for (const name of credentialNames()) add(process.env[name]);
	for (const [name, value] of Object.entries(process.env)) {
		if (SECRET_NAME.test(name)) add(value);
	}
	// Longest first: a value that contains another is replaced whole
	return [...values].sort((a, b) => b.length - a.length);
}

const PATTERNS: [RegExp, string][] = [
	[
		/(authorization["']?\s*[:=]\s*["']?)(?:(?:bearer|token|basic)\s+)?[^\s"',;}]+/gi,
		`$1${REDACTED}`,
	],
	[/\b(bearer|token)\s+[A-Za-z0-9._~+/=-]{12,}/gi, `$1 ${REDACTED}`],
	[
		/\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|gloas-[A-Za-z0-9_-]{16,}|lin_api_[A-Za-z0-9]{16,}|lin_oauth_[A-Za-z0-9]{16,})/g,
		REDACTED,
	],
];

/** `text` with every known secret and token-shaped value replaced. */
export function redactText(text: string, secrets = secretValues()): string {
	let out = text;
	for (const secret of secrets) out = out.split(secret).join(REDACTED);
	for (const [pattern, replacement] of PATTERNS) {
		out = out.replace(pattern, replacement);
	}
	return out;
}

/** A deep copy of `value` with every string (keys included) redacted. */
export function redactValue<T>(value: T): T {
	const secrets = secretValues();
	const walk = (v: unknown): unknown => {
		if (typeof v === "string") return redactText(v, secrets);
		if (Array.isArray(v)) return v.map(walk);
		if (v instanceof Set) return [...v].map(walk);
		if (v instanceof Map) return walk(Object.fromEntries(v));
		if (v && typeof (v as { toJSON?: unknown }).toJSON === "function") {
			return walk((v as { toJSON: () => unknown }).toJSON());
		}
		if (v && typeof v === "object") {
			return Object.fromEntries(
				Object.entries(v as Record<string, unknown>).map(([k, inner]) => [
					redactText(k, secrets),
					walk(inner),
				]),
			);
		}
		return v;
	};
	return walk(value) as T;
}
