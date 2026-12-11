import { randomUUID } from "node:crypto";
import type { LookupAddress } from "node:dns";
import dns from "node:dns/promises";
import { createWriteStream } from "node:fs";
import { rename, rm } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import https from "node:https";
import { isIP, SocketAddress } from "node:net";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { TttError } from "../../machine/index.js";
import { isStorageHost, normalizeHost, strict } from "./urls.js";

const MAX_BYTES = 25 * 1024 * 1024;
const TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 10;
const redirects = new Set([301, 302, 303, 307, 308]);
const refuse = (message: string) => new TttError("refused", message);

export function globallyRoutable(address: string): boolean {
	const family = isIP(address);
	if (family === 4) {
		const [a, b, c] = address.split(".").map(Number);
		return !(
			a === 0 ||
			a === 10 ||
			a === 127 ||
			a >= 224 ||
			(a === 100 && b >= 64 && b <= 127) ||
			(a === 169 && b === 254) ||
			(a === 172 && b >= 16 && b <= 31) ||
			(a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)))) ||
			(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
			(a === 203 && b === 0 && c === 113)
		);
	}
	if (family !== 6 || address.includes("%")) return false;
	const normalized = new SocketAddress({ address, family: "ipv6" }).address;
	// Only global unicast, excluding special protocol and documentation ranges.
	return (
		/^[23][\da-f]{3}:/.test(normalized) &&
		!/^(?:2001:(?:0|db8):|2001::|2002:|3fff:)/.test(normalized)
	);
}

async function validatedAddresses(host: string, signal: AbortSignal) {
	signal.throwIfAborted();
	return new Promise<LookupAddress[]>((resolve, reject) => {
		const abort = () => reject(signal.reason);
		signal.addEventListener("abort", abort, { once: true });
		void dns
			.lookup(host, { all: true })
			.then(resolve, reject)
			.finally(() => signal.removeEventListener("abort", abort));
	});
}

async function requestHop(
	url: URL,
	signal: AbortSignal,
): Promise<IncomingMessage> {
	const host = normalizeHost(url.hostname);
	if (!isStorageHost(host))
		throw refuse("storage host is not a known Plane Cloud host");
	if (
		url.protocol !== "https:" ||
		url.username ||
		url.password ||
		/^https:\/\/[^/]*@/i.test(url.href)
	)
		throw refuse("storage target must use HTTPS without userinfo");
	const addresses = await validatedAddresses(host, signal);
	if (
		!Array.isArray(addresses) ||
		!addresses.length ||
		addresses.some(
			({ address, family }) =>
				isIP(address) !== family || !globallyRoutable(address),
		)
	) {
		throw refuse(
			"storage host does not resolve exclusively to public addresses",
		);
	}
	signal.throwIfAborted();
	const { address, family } = addresses[0];
	return new Promise((resolve, reject) => {
		const req = https.request(
			url,
			{
				agent: false,
				family,
				servername: host,
				rejectUnauthorized: true,
				signal,
				lookup: (_hostname, opts, callback) => {
					if (opts.all) callback(null, [{ address, family }]);
					else callback(null, address, family);
				},
			},
			resolve,
		);
		req.on("error", reject);
		req.end();
	});
}

export type StorageResult =
	| { ok: true; path: string }
	| { ok: false; reason: string };

export async function fetchStorage(
	fetchUrl: string,
	target: string | ((contentType?: string) => string),
	timeout = TIMEOUT_MS,
): Promise<StorageResult> {
	let tempPath: string | undefined;
	const signal = AbortSignal.timeout(timeout);
	try {
		let url: URL;
		try {
			url = new URL(fetchUrl);
		} catch {
			throw refuse("invalid storage target");
		}
		for (let hop = 0; ; hop++) {
			const response = await requestHop(url, signal);
			const status = response.statusCode ?? 0;
			if (redirects.has(status)) {
				response.destroy();
				if (hop === MAX_REDIRECTS || !response.headers.location)
					throw refuse("storage redirect did not reach a file");
				try {
					url = new URL(response.headers.location, url);
				} catch {
					throw refuse("invalid storage redirect target");
				}
				continue;
			}
			if (status < 200 || status >= 300) {
				response.destroy();
				throw refuse(`storage HTTP ${status}`);
			}
			const outPath =
				typeof target === "function"
					? target(response.headers["content-type"])
					: target;
			tempPath = `${outPath}.${randomUUID()}.part`;
			let bytes = 0;
			const limited = new Transform({
				transform(chunk: Buffer, _encoding, done) {
					bytes += chunk.length;
					if (bytes > MAX_BYTES) done(refuse("storage file exceeds 25 MiB"));
					else done(null, chunk);
				},
			});
			await pipeline(
				response,
				limited,
				createWriteStream(tempPath, { flags: "wx", mode: 0o600 }),
				{ signal },
			);
			await rename(tempPath, outPath);
			tempPath = undefined;
			return { ok: true, path: outPath };
		}
	} catch (error) {
		const reason = signal.aborted
			? "storage download timed out"
			: error instanceof TttError
				? strict(error.message)
				: "storage transfer failed";
		return { ok: false, reason };
	} finally {
		if (tempPath) await rm(tempPath, { force: true }).catch(() => undefined);
	}
}
