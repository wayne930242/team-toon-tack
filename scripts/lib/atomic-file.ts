/**
 * Write a file through a temp file and a rename: a reader or a crash sees
 * the old content or the new, never half of it. The file keeps the mode it
 * had: a config made private (0600) stays private.
 */
import fs from "node:fs/promises";
import path from "node:path";

export interface AtomicWriteOptions {
	/** Mode of a file that does not exist yet; default 0666 less the umask */
	newFileMode?: number;
	privateFile?: boolean;
}

/** The mode of `file`, or undefined when it does not exist. */
async function existingMode(file: string): Promise<number | undefined> {
	try {
		return (await fs.stat(file)).mode & 0o7777;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

export async function writeFileAtomic(
	file: string,
	content: string,
	options: AtomicWriteOptions = {},
): Promise<void> {
	const dir = path.dirname(file);
	if (
		options.privateFile &&
		process.platform !== "win32" &&
		path.basename(path.dirname(dir)) === "projects" &&
		/^[0-9a-f]{64}$/.test(path.basename(dir))
	)
		await fs.chmod(dir, 0o700);
	const mode = options.privateFile
		? 0o600
		: ((await existingMode(file)) ?? options.newFileMode);
	const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
	try {
		if (mode === undefined) {
			await fs.writeFile(temp, content, "utf8");
		} else {
			// Private from the start, then the file's own mode: the content may
			// hold credentials, and no moment shows it to more readers than that
			await fs.writeFile(temp, content, { encoding: "utf8", mode: 0o600 });
			await fs.chmod(temp, mode);
		}
		await fs.rename(temp, file);
	} catch (error) {
		await fs.rm(temp, { force: true });
		throw error;
	}
}
