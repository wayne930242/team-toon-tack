import { createHash } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "../atomic-file.js";
import { withFileLock } from "../file-lock.js";
import { TttError } from "../machine/index.js";

export interface SavedAttachment {
	name: string;
	url: string;
	path: string;
	bytes: number;
	mime: string;
}
interface Entry {
	url: string;
	file: string;
	bytes: number;
	mime: string;
	sha256: string;
}
interface Manifest {
	version: 1;
	files: Record<string, Entry>;
}
const MANIFEST = ".ttt-attachments.json";
const error = (s: string) => new TttError("refused", s);
const code = (e: unknown) => (e as NodeJS.ErrnoException)?.code;
const digest = (value: string | Buffer) =>
	createHash("sha256").update(value).digest("hex");
const plainName = (s: unknown): s is string =>
	typeof s === "string" &&
	s.length > 0 &&
	!s.startsWith(".") &&
	!/[\\/:<>"|?*\0]/.test(s);

async function readManifest(file: string): Promise<Manifest> {
	let h: fs.FileHandle;
	try {
		h = await fs.open(
			file,
			constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
		);
	} catch (e) {
		if (code(e) === "ENOENT") return { version: 1, files: {} };
		throw error("Cannot read the attachment manifest.");
	}
	try {
		const stat = await h.stat();
		if (!stat.isFile() || stat.nlink !== 1 || stat.size > 8 * 1024 * 1024)
			throw error("Invalid attachment manifest.");
		const doc = JSON.parse(await h.readFile("utf8"));
		if (
			doc?.version !== 1 ||
			!doc.files ||
			typeof doc.files !== "object" ||
			Array.isArray(doc.files)
		)
			throw error("Invalid attachment manifest.");
		return doc;
	} finally {
		await h.close();
	}
}
async function unchanged(dir: string, entry: Entry) {
	if (
		!entry ||
		!plainName(entry.file) ||
		!Number.isSafeInteger(entry.bytes) ||
		entry.bytes < 0 ||
		entry.bytes > 50 * 1024 * 1024 ||
		typeof entry.mime !== "string" ||
		!/^\w[\w.+-]*\/[\w.+-]+$/.test(entry.mime) ||
		typeof entry.sha256 !== "string" ||
		!/^[0-9a-f]{64}$/.test(entry.sha256)
	)
		return false;
	let h: fs.FileHandle;
	try {
		h = await fs.open(
			path.join(dir, entry.file),
			constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW,
		);
	} catch {
		return false;
	}
	try {
		const stat = await h.stat();
		if (!stat.isFile() || stat.nlink !== 1 || stat.size !== entry.bytes)
			return false;
		const hash = createHash("sha256");
		let size = 0;
		const stream = h.createReadStream();
		try {
			for await (const chunk of stream) {
				size += chunk.length;
				if (size > entry.bytes) return false;
				hash.update(chunk);
			}
		} finally {
			stream.destroy();
		}
		return size === entry.bytes && hash.digest("hex") === entry.sha256;
	} finally {
		await h.close();
	}
}

/** No remote work under the manifest lock. Concurrent misses recheck before naming a file. */
export async function attachmentCache(
	out: string,
	group: string,
	scope: string,
	localBytes?: Buffer,
) {
	// Local paths can be edited in place. Both lookup and the locked recheck
	// must match the source snapshot, not just the verified destination file.
	const sourceHash = localBytes === undefined ? undefined : digest(localBytes);
	if (!plainName(group)) throw error("Invalid attachment group id.");
	await fs.mkdir(out, { recursive: true });
	const root = await fs.realpath(out),
		dir = path.join(root, group);
	try {
		await fs.mkdir(dir, { mode: 0o700 });
	} catch (e) {
		if (code(e) !== "EEXIST") throw e;
	}
	const identity = await fs.lstat(dir);
	async function checkDirectory() {
		const stat = await fs.lstat(dir);
		if (
			!stat.isDirectory() ||
			stat.dev !== identity.dev ||
			stat.ino !== identity.ino ||
			(await fs.realpath(dir)) !== dir
		)
			throw error("Attachment output group is not the original directory.");
	}
	await checkDirectory();
	const manifest = path.join(dir, MANIFEST),
		lock = `${manifest}.lock`;
	// Hash the full identity: two signed URLs may have the same display URL. Never persist their queries.
	const key = (raw: string) => digest(JSON.stringify([scope, raw]));
	const saved = (e: Entry, url: string): SavedAttachment => ({
		name: e.file,
		url,
		path: path.resolve(out, group, e.file),
		bytes: e.bytes,
		mime: e.mime,
	});
	async function hit(doc: Manifest, raw: string, url: string) {
		const e = doc.files[key(raw)];
		if (
			e &&
			e.url === url &&
			(sourceHash === undefined || e.sha256 === sourceHash) &&
			(await unchanged(dir, e))
		)
			return saved(e, url);
	}
	return {
		async find(raw: string, url: string) {
			await checkDirectory();
			return hit(await readManifest(manifest), raw, url);
		},
		async save(
			raw: string,
			url: string,
			name: string,
			mime: string,
			data: Buffer,
		) {
			await checkDirectory();
			if (!plainName(name)) throw error("Invalid attachment filename.");
			try {
				const s = await fs.lstat(lock);
				if (!s.isFile() || s.nlink !== 1 || s.size > 4096)
					throw error("Invalid attachment manifest lock.");
			} catch (e) {
				if (code(e) !== "ENOENT") throw e;
			}
			return withFileLock(
				lock,
				() => error("Attachment manifest is busy."),
				async () => {
					await checkDirectory();
					const doc = await readManifest(manifest);
					const existing = await hit(doc, raw, url);
					if (existing) return existing;
					const ext = path.extname(name),
						stem = path.basename(name, ext);
					for (let i = 1; ; i++) {
						const file = i === 1 ? name : `${stem}-${i}${ext}`,
							dest = path.join(dir, file);
						let h: fs.FileHandle;
						try {
							h = await fs.open(dest, "wx", 0o600);
						} catch (e) {
							if (code(e) === "EEXIST") continue;
							throw e;
						}
						const entry = {
							url,
							file,
							bytes: data.length,
							mime,
							sha256: sourceHash ?? digest(data),
						};
						try {
							try {
								await h.writeFile(data);
							} finally {
								await h.close();
							}
							doc.files[key(raw)] = entry;
							await writeFileAtomic(manifest, JSON.stringify(doc), {
								privateFile: true,
							});
						} catch (e) {
							await fs.unlink(dest);
							throw e;
						}
						return saved(entry, url);
					}
				},
			);
		},
	};
}
