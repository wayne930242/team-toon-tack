/**
 * cycle.toon has one writer, updateCycleData in lib/cycle-cache.ts: a
 * command that saved the copy it read at start would put back a stale copy
 * of tickets another command changed meanwhile.
 */
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));

function sources(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) return sources(full);
		return /\.ts$/.test(entry.name) && !/\.(test|cases)\.ts$/.test(entry.name)
			? [full]
			: [];
	});
}

test("only updateCycleData saves cycle.toon", () => {
	const calls = sources(scriptsDir).flatMap((file) => {
		const relative = path.relative(scriptsDir, file).split(path.sep).join("/");
		return readFileSync(file, "utf8")
			.split("\n")
			.flatMap((line, index) =>
				/\bsaveCycleData\(/.test(line) && !/function saveCycleData/.test(line)
					? [`${relative}:${index + 1}: ${line.trim()}`]
					: [],
			);
	});
	// The one call is the write inside updateCycleData
	expect(calls).toHaveLength(1);
	expect(calls[0]).toMatch(
		/^lib\/cycle-cache\.ts:\d+: await saveCycleData\(next\);$/,
	);
});

/**
 * Writes that name cycle.toon's path directly, outside updateCycleData. The
 * one exception is first initialization: `ttt init` creates the file before
 * any other command can hold it.
 */
const FIRST_INIT = ["lib/init/local-init.ts"];

test("no module writes cycle.toon by its path except updateCycleData and first init (B-F005)", () => {
	const writes = sources(scriptsDir).flatMap((file) => {
		const relative = path.relative(scriptsDir, file).split(path.sep).join("/");
		if (FIRST_INIT.includes(relative)) return [];
		return readFileSync(file, "utf8")
			.split("\n")
			.flatMap((line, index) =>
				/\b(writeFileAtomic|writeFile|writeFileSync|rename)\(.*cyclePath/.test(
					line,
				)
					? [`${relative}:${index + 1}: ${line.trim()}`]
					: [],
			);
	});
	// saveCycleData, the write inside updateCycleData
	expect(writes).toEqual([
		expect.stringMatching(
			/^lib\/cycle-cache\.ts:\d+: await writeFileAtomic\(getPaths\(\)\.cyclePath, encode\(data\)\);$/,
		),
	]);
});
