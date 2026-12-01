/**
 * Secrets never reach a `--json` document: every string in it is scrubbed
 * of the values of the credential variables, of every value registered at
 * run time (a `.ttt/.env` value, a token a transport read, an OAuth token),
 * and of anything shaped like an Authorization header or a known token.
 * Only string values change: keys and the JSON syntax never do.
 */
import { credentialNames } from "../credential-names.js";

export const REDACTED = "[redacted]";

/** A variable whose name says it holds a credential. */
const SECRET_NAME =
	/(TOKEN|SECRET|API_?KEY|PASSWORD|PASSWD|CREDENTIAL|PRIVATE_KEY|AUTH)/i;

/**
 * A known credential (a token variable, a `.ttt/.env` value, a token read at
 * run time) is scrubbed from this length; a variable only named like one,
 * which may hold a flag or a path, from the longer one.
 */
const MIN_KNOWN = 4;
const MIN_NAMED = 8;

/** A key whose value is a credential whatever it holds. */
const SECRET_KEYS = new Set([
	"authorization",
	"proxyauthorization",
	"cookie",
	"setcookie",
	"privatetoken",
	"jobtoken",
	"xapikey",
	"apikey",
	"accesstoken",
	"refreshtoken",
	"idtoken",
	"clientsecret",
	"password",
	"secret",
	"token",
	"bearer",
]);

const isSecretKey = (key: string) =>
	SECRET_KEYS.has(key.toLowerCase().replace(/[-_\s]/g, ""));

const registered = new Set<string>();

/** Remember a credential value read at run time, so it is scrubbed too. */
export function registerSecret(value: string | undefined | null): void {
	const trimmed = value?.trim();
	if (trimmed && trimmed.length >= MIN_KNOWN) registered.add(trimmed);
}

/** The forms a value takes in a URL, a form body, or a JSON string. */
function encodedForms(value: string): string[] {
	const forms = new Set([value]);
	const component = encodeURIComponent(value);
	forms.add(component);
	forms.add(component.replace(/%[0-9A-F]{2}/g, (h) => h.toLowerCase()));
	forms.add(component.replace(/%20/g, "+"));
	forms.add(encodeURI(value));
	forms.add(JSON.stringify(value).slice(1, -1));
	forms.add(JSON.stringify(JSON.stringify(value)).slice(3, -3));
	return [...forms].filter((form) => form.length > 0);
}

function secretValues(): string[] {
	const values = new Set<string>();
	const add = (value: string | undefined, min: number) => {
		const trimmed = value?.trim();
		if (!trimmed || trimmed.length < min) return;
		for (const form of encodedForms(trimmed)) values.add(form);
	};
	for (const value of registered) add(value, MIN_KNOWN);
	for (const name of credentialNames()) add(process.env[name], MIN_KNOWN);
	for (const [name, value] of Object.entries(process.env)) {
		if (
			SECRET_NAME.test(name) &&
			!/^(true|false|yes|no|\d+)$/i.test(value ?? "")
		)
			add(value, MIN_NAMED);
	}
	// Longest first: a value that contains another is replaced whole
	return [...values].sort((a, b) => b.length - a.length);
}

/** Header and field names whose value is a credential, longest first. */
const SECRET_FIELD =
	"(?:proxy-)?authorization|private-token|job-token|x-api-key|client[-_]?secret|refresh[-_]?token|access[-_]?token|api[-_]?key|set-cookie|cookie|password|token";

/**
 * A credential field as text: a header name (quoted or not, JSON-escaped
 * or not) followed, across any spaces and line breaks, by `:` or `=`.
 */
const HEADER_FIELD = new RegExp(
	`(?<![A-Za-z0-9_-])\\\\?["']?(?:${SECRET_FIELD})\\\\?["']?\\s*[:=]`,
	"i",
);

/** A quoted key of a JSON-like object, at any depth, before its colon. */
const QUOTED_KEY = /\\?["']([^"'\\\n]{1,64})\\?["']\s*[:=]/g;

/** A key whose name says its value is a credential (`github_token`, ...). */
const isSecretKeyName = (key: string) => {
	const name = key.toLowerCase().replace(/[-_\s]/g, "");
	return (
		SECRET_KEYS.has(name) ||
		/(token|secret|password|passwd|apikey|authorization)$/.test(name)
	);
};

/**
 * Whether `text` holds a credential structure: a header line, or an object
 * or array (any nesting, any line breaks) under a credential-named key.
 * Such a field is replaced whole: no pattern can tell where its value ends.
 */
function carriesCredential(text: string): boolean {
	if (HEADER_FIELD.test(text)) return true;
	for (const match of text.matchAll(QUOTED_KEY)) {
		if (isSecretKeyName(match[1])) return true;
	}
	return false;
}

const PATTERNS: [RegExp, string][] = [
	[/\b(bearer)\s+[A-Za-z0-9._~+/=-]+/gi, `$1 ${REDACTED}`],
	[/\b(token)\s+[A-Za-z0-9._~+/=-]{12,}/gi, `$1 ${REDACTED}`],
	[
		/([?&;](?:access_token|refresh_token|private_token|oauth_token|token|key|api_key|apikey|client_secret|secret|password)=)[^&#\s"'\\]+/gi,
		`$1${REDACTED}`,
	],
	[/(\/\/[^/\s:@"']+:)[^/\s@"']+@/g, `$1${REDACTED}@`],
	[
		/\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|gloas-[A-Za-z0-9_-]{16,}|lin_api_[A-Za-z0-9]{16,}|lin_oauth_[A-Za-z0-9]{16,})/g,
		REDACTED,
	],
];

/**
 * `text` (a field, or one write to stderr) scrubbed: `[redacted]` whole
 * when it holds a credential structure; else every known secret, in any
 * encoding, and every token shape replaced where it stands.
 */
export function redactText(text: string, secrets = secretValues()): string {
	if (carriesCredential(text)) return REDACTED;
	let out = text;
	for (const secret of secrets) out = out.split(secret).join(REDACTED);
	for (const [pattern, replacement] of PATTERNS) {
		out = out.replace(pattern, replacement);
	}
	return out;
}

/** Every string under a credential key, whatever its shape, redacted. */
function blank(value: unknown): unknown {
	if (typeof value === "string") return REDACTED;
	if (Array.isArray(value)) return value.map(blank);
	if (value && typeof value === "object") {
		return Object.fromEntries(
			Object.entries(value as Record<string, unknown>).map(([k, v]) => [
				k,
				blank(v),
			]),
		);
	}
	return value;
}

/** Marks a map whose keys come from the user, not from ttt's schema. */
const USER_KEYED = Symbol("ttt.userKeyed");

/**
 * `map` marked as keyed by the user (a config.toon map such as
 * `status_transitions`): when a `--json` document is written, every key in
 * it, at every depth, is checked. A key that holds a known credential or
 * names one (`*_TOKEN`, `client_secret`, ...) is replaced by a placeholder
 * (`[redacted]`, `[redacted 2]`, ...) no other key of its object has, and
 * its value is masked. The keys of ttt's own schema are never touched.
 */
export function userKeyed<T extends object>(map: T): T;
export function userKeyed<T extends object>(
	map: T | null | undefined,
): T | null | undefined;
export function userKeyed<T extends object>(
	map: T | null | undefined,
): T | null | undefined {
	if (!map) return map;
	const copy = { ...map };
	Object.defineProperty(copy, USER_KEYED, { value: true, enumerable: false });
	return copy;
}

/** Whether a user's key carries a credential: holds one, or names one. */
function secretKey(key: string, secrets: string[]): boolean {
	return (
		isSecretKey(key) ||
		SECRET_NAME.test(key) ||
		redactText(key, secrets) !== key
	);
}

/**
 * The entries of a user-keyed object: a credential-carrying key becomes the
 * next placeholder that no kept key and no earlier placeholder has.
 */
function maskUserKeys(
	entries: [string, unknown][],
	secrets: string[],
): { key: string; masked: boolean; value: unknown }[] {
	const masked = entries.map(([key]) => secretKey(key, secrets));
	const taken = new Set(entries.filter((_, i) => !masked[i]).map(([k]) => k));
	let n = 0;
	const placeholder = () => {
		let key: string;
		do {
			n++;
			key = n === 1 ? REDACTED : `[redacted ${n}]`;
		} while (taken.has(key));
		taken.add(key);
		return key;
	};
	return entries.map(([key, value], i) =>
		masked[i]
			? { key: placeholder(), masked: true, value }
			: { key, masked: false, value },
	);
}

/**
 * A deep copy of `value` with every string value redacted and every value
 * under a credential key (`Authorization`, `token`, ...) blanked. Keys of
 * ttt's schema stay as they are; under a user-keyed map every key, at
 * every depth, is checked (`userKeyed`).
 */
export function redactValue<T>(value: T, secrets = secretValues()): T {
	const walk = (v: unknown, byUser: boolean): unknown => {
		if (typeof v === "string") return redactText(v, secrets);
		if (Array.isArray(v)) return v.map((item) => walk(item, byUser));
		if (v instanceof Set) return [...v].map((item) => walk(item, byUser));
		if (v instanceof Map) return walk(Object.fromEntries(v), byUser);
		if (v && typeof (v as { toJSON?: unknown }).toJSON === "function") {
			return walk((v as { toJSON: () => unknown }).toJSON(), byUser);
		}
		if (v && typeof v === "object") {
			const entries = Object.entries(v as Record<string, unknown>);
			if (byUser || USER_KEYED in v) {
				return Object.fromEntries(
					maskUserKeys(entries, secrets).map(({ key, masked, value }) => [
						key,
						masked ? (value == null ? value : blank(value)) : walk(value, true),
					]),
				);
			}
			return Object.fromEntries(
				entries.map(([k, inner]) => [
					k,
					isSecretKey(k) && inner !== null && inner !== undefined
						? blank(inner)
						: walk(inner, false),
				]),
			);
		}
		return v;
	};
	return walk(value, false) as T;
}

/**
 * The one line a `--json` document is written as: its string leaves
 * redacted, then serialized once. Nothing replaces text in the serialized
 * line, so no credential can change its syntax.
 */
export function serializeDocument(doc: unknown): string {
	return JSON.stringify(redactValue(doc)) ?? "null";
}
