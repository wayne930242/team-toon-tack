import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { AttachmentSource } from "../adapters/attachment-source.js";
import type { SourceComment, SourceIssue } from "../adapters/types.js";
import { TttError } from "../machine/index.js";
import { redactText } from "../machine/redact.js";
import { attachmentCache, type SavedAttachment } from "./cache.js";
import { displayUrl, type Reference, references } from "./references.js";

const LIMIT = 50 * 1024 * 1024,
	TIMEOUT = 30000;
const tooLarge = () =>
	new TttError("refused", "Attachment exceeds the 50 MiB limit.");
const io = (message: string) => new TttError("refused", message);
interface Content {
	data: Buffer;
	mime?: string;
	filename?: string;
}
interface UnfetchedLink {
	url: string;
	reason: string;
}
type ImageLookup = ReturnType<AttachmentSource["renderedImage"]>;
const knownTypes: Record<string, string> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".svg": "image/svg+xml",
	".webp": "image/webp",
	".pdf": "application/pdf",
	".txt": "text/plain",
	".csv": "text/csv",
	".json": "application/json",
	".zip": "application/zip",
};

/** Bounded even when no Content-Length was supplied, or the server compressed the data. */
async function collect(stream: AsyncIterable<Uint8Array>) {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of stream) {
		size += chunk.length;
		if (size > LIMIT) throw tooLarge();
		chunks.push(Buffer.from(chunk));
	}
	return Buffer.concat(chunks, size);
}
function disposition(header: string | null): string | undefined {
	if (!header) return;
	const extended = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(header);
	if (extended) {
		try {
			return decodeURIComponent(extended[1].trim());
		} catch {
			/* Try the plain name. */
		}
	}
	const plain = /(?:^|;)\s*filename\s*=\s*(?:"([^"]+)"|([^;]+))/i.exec(header);
	return plain ? (plain[1] ?? plain[2]).trim() : undefined;
}
async function remote(
	source: AttachmentSource,
	url: URL,
	authenticated: boolean,
	image: ImageLookup,
): Promise<Content> {
	const signal = AbortSignal.timeout(TIMEOUT);
	let current = url;
	let headers = authenticated ? source.headers() : {};
	for (let hops = 0; hops <= 5; hops++) {
		let r: Response;
		try {
			r = await fetch(current, { headers, redirect: "manual", signal });
		} catch {
			throw io("Attachment request failed or timed out.");
		}
		const redirect = [301, 302, 303, 307, 308].includes(r.status);
		let next: URL | undefined;
		if (redirect) {
			const location = r.headers.get("location");
			try {
				if (location) next = new URL(location, current);
			} catch {
				/* Invalid redirect below. */
			}
		}
		const login = next?.origin === url.origin && next.pathname === "/login";
		if (
			source.type === "github" &&
			authenticated &&
			current.href === url.href &&
			(r.status === 404 || login)
		) {
			await r.body?.cancel();
			const signed = await image?.(url, signal);
			if (!signed)
				throw io(
					`${login ? "GitHub sign-in required" : "GitHub returned HTTP 404"}; no authorized image available for this reference.`,
				);
			current = signed;
			headers = {};
			continue;
		}
		if (redirect) {
			await r.body?.cancel();
			if (!next) throw io("Invalid attachment redirect.");
			if (!source.redirectAllowed(next, current, url))
				throw io(
					"Attachment redirected outside the permitted provider endpoints.",
				);
			if (current.origin !== next.origin) headers = {};
			current = next;
			continue;
		}
		if (!r.ok) {
			await r.body?.cancel();
			throw new TttError(
				r.status === 401 || r.status === 403 ? "auth" : "network",
				`Attachment download returned HTTP ${r.status}.`,
			);
		}
		if (Number(r.headers.get("content-length")) > LIMIT) {
			await r.body?.cancel();
			throw tooLarge();
		}
		try {
			const data = r.body
				? await collect(r.body as unknown as AsyncIterable<Uint8Array>)
				: Buffer.alloc(0);
			return {
				data,
				mime: r.headers.get("content-type")?.split(";")[0].trim(),
				filename: disposition(r.headers.get("content-disposition")),
			};
		} catch (err) {
			if (err instanceof TttError) throw err;
			throw io("Attachment response interrupted or timed out.");
		}
	}
	throw io("Too many attachment redirects.");
}

async function local(
	workspace: string,
	relative: string,
): Promise<Content | undefined> {
	const root = path.join(await fs.realpath(workspace), "attachments");
	// The attachment root itself must not be a symlink to a private directory.
	let file: string;
	try {
		if ((await fs.realpath(root)) !== root) return;
		file = await fs.realpath(path.join(workspace, relative));
	} catch {
		return;
	}
	if (!file.startsWith(root + path.sep)) return;
	const stat = await fs.stat(file);
	if (!stat.isFile()) return;
	const h = await fs.open(
		file,
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	);
	try {
		const current = await h.stat();
		if (
			!current.isFile() ||
			stat.dev !== current.dev ||
			stat.ino !== current.ino
		)
			return;
		if ((await fs.realpath(file)) !== file) return;
		if (current.size > LIMIT) throw tooLarge();
		const stream = h.createReadStream({ signal: AbortSignal.timeout(TIMEOUT) });
		try {
			return { data: await collect(stream) };
		} finally {
			stream.destroy();
		}
	} finally {
		await h.close();
	}
}

function safeName(raw: string): string {
	const basename = path.posix.basename(raw.replaceAll("\\", "/"));
	const clean = Array.from(basename)
		.filter((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127)
		.join("")
		.replace(/[<>:"|?*]/g, "_")
		.replace(/^\.+|[. ]+$/g, "")
		.trim();
	if (Buffer.byteLength(clean) <= 240) return clean || "attachment";
	const ext = path.extname(clean);
	let prefix = "";
	for (const c of path.basename(clean, ext)) {
		if (Buffer.byteLength(prefix + c) > 200) break;
		prefix += c;
	}
	return prefix + (Buffer.byteLength(ext) < 35 ? ext : "");
}
async function saveReference(
	source: AttachmentSource,
	group: string,
	out: string,
	scope: string,
	ref: Reference,
	image: ImageLookup,
): Promise<SavedAttachment> {
	const target = source.classify(ref.url);
	if (!target) throw io("Unsupported or external attachment reference.");
	const localContent =
		target.kind === "local"
			? await local(source.workspace, target.relative)
			: undefined;
	if (target.kind === "local" && !localContent)
		throw io("Not a regular file inside the workspace attachments directory.");
	const cache = await attachmentCache(out, group, scope, localContent?.data);
	const url = redactText(displayUrl(ref.url));
	const existing = await cache.find(ref.url, url);
	if (existing) return existing;
	const content =
		target.kind === "remote"
			? await remote(source, target.url, target.authenticated, image)
			: localContent;
	if (!content) throw io("Local attachment unavailable.");
	let basename = path.posix.basename(
		target.kind === "local" ? target.relative : target.url.pathname,
	);
	if (target.kind === "remote")
		try {
			basename = decodeURIComponent(basename);
		} catch {
			/* Keep the encoded spelling. */
		}
	const name = safeName(
		redactText(
			content.filename ||
				(path.extname(basename) ? basename : ref.name || basename),
		),
	);
	const mime =
		(content.mime && redactText(content.mime)) ||
		knownTypes[path.extname(name).toLowerCase()] ||
		"application/octet-stream";
	return cache.save(
		ref.url,
		redactText(displayUrl(ref.url)),
		name,
		mime,
		content.data,
	);
}
export async function downloadAttachments(
	source: AttachmentSource,
	issue: SourceIssue,
	out: string,
	only?: SourceComment,
) {
	const attachments: SavedAttachment[] = [],
		links: UnfetchedLink[] = [];
	const scope = JSON.stringify([
		source.type,
		issue.ref ?? source.workspace,
		issue.sourceId,
	]);
	const groups = only
		? []
		: [
				{
					group: "ticket",
					refs: references(issue.description ?? "", issue.attachments),
				},
			];
	for (const c of only ? [only] : (issue.comments ?? []))
		groups.push({ group: c.id, refs: references(c.body) });
	for (const { group, refs } of groups) {
		const image = source.renderedImage(
			issue,
			group === "ticket" ? undefined : group,
		);
		for (const ref of refs) {
			try {
				attachments.push(
					await saveReference(source, group, out, scope, ref, image),
				);
			} catch (e) {
				links.push({
					url: redactText(displayUrl(ref.url)),
					reason:
						e instanceof TttError
							? redactText(e.message)
							: "Could not read or save this attachment.",
				});
			}
		}
	}
	return { attachments, links };
}
export function manifestLines(
	result: Awaited<ReturnType<typeof downloadAttachments>>,
): string[] {
	return [
		...result.attachments.map((f) => `${f.path}\t${f.bytes} bytes\t${f.mime}`),
		...result.links.map(
			({ url, reason }) => `Link (not downloaded): ${url} — ${reason}`,
		),
	];
}
