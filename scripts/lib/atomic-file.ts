/**
 * Write a file through a temp file and a rename: a reader or a crash sees
 * the old content or the new, never half of it.
 */
import fs from "node:fs/promises";

export async function writeFileAtomic(
	file: string,
	content: string,
): Promise<void> {
	const temp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
	try {
		await fs.writeFile(temp, content, "utf8");
		await fs.rename(temp, file);
	} catch (error) {
		await fs.rm(temp, { force: true });
		throw error;
	}
}
