/**
 * The secrets ttt holds never reach a `--json` document or stderr: the
 * values of its credential variables and every value registered at run
 * time (a `.ttt/.env` value, a token a transport read, an OAuth token, a
 * Basic credential ttt built), in their wire forms, are masked wherever
 * they appear. Text the user wrote is never guessed at: without one of
 * these values it comes out as it went in. Only string values change:
 * keys of ttt's documents and the JSON syntax never do.
 */
import { credentialNames } from "../credential-names.js";

export const REDACTED = "[redacted]";

/** A user's map key whose name says it holds a credential. */
const SECRET_NAME =
	/(TOKEN|SECRET|API_?KEY|PASSWORD|PASSWD|CREDENTIAL|PRIVATE_KEY|AUTH)/i;

/** Shorter known values are not masked: they would hit common words. */
const MIN_SECRET = 8;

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

/** Remember a credential value read at run time, so it is masked too. */
export function registerSecret(value: string | undefined | null): void {
	const trimmed = value?.trim();
	if (trimmed && trimmed.length >= MIN_SECRET) registered.add(trimmed);
}

/**
 * The `Authorization` value of a Basic credential: its password and its
 * base64 wire form are registered, so neither reaches the output.
 */
export function basicAuthorization(user: string, password: string): string {
	const wire = Buffer.from(`${user}:${password}`).toString("base64");
	registerSecret(password);
	registerSecret(wire);
	return `Basic ${wire}`;
}

/** The forms a value takes in a URL, a form body, a JSON string, base64. */
function encodedForms(value: string): string[] {
	const forms = new Set([value]);
	const component = encodeURIComponent(value);
	forms.add(component);
	forms.add(component.replace(/%[0-9A-F]{2}/g, (h) => h.toLowerCase()));
	forms.add(component.replace(/%20/g, "+"));
	forms.add(encodeURI(value));
	forms.add(JSON.stringify(value).slice(1, -1));
	forms.add(JSON.stringify(JSON.stringify(value)).slice(3, -3));
	const base64 = Buffer.from(value).toString("base64");
	forms.add(base64);
	forms.add(base64.replace(/=+$/, ""));
	forms.add(Buffer.from(value).toString("base64url"));
	return [...forms].filter((form) => form.length >= MIN_SECRET);
}

/** Every known secret in every wire form, longest first. */
function secretValues(): string[] {
	const values = new Set<string>();
	const add = (value: string | undefined) => {
		const trimmed = value?.trim();
		if (!trimmed || trimmed.length < MIN_SECRET) return;
		for (const form of encodedForms(trimmed)) values.add(form);
	};
	for (const value of registered) add(value);
	for (const name of credentialNames()) add(process.env[name]);
	// Longest first: a value that contains another is replaced whole
	return [...values].sort((a, b) => b.length - a.length);
}

/**
 * `text` (a field, or one write to stderr) with every known secret, in any
 * of its wire forms, replaced where it stands. Nothing else changes.
 */
export function redactText(text: string, secrets = secretValues()): string {
	let out = text;
	for (const secret of secrets) out = out.split(secret).join(REDACTED);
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
