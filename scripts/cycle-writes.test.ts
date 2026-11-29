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

/**
 * Every command writes cached tickets through writeTickets
 * (lib/cycle-cache.ts), which sets only the fields of the groups that
 * command owns, on the copy cycle.toon holds under its lock. A command
 * that wrote a whole ticket record would put back the copy it read at
 * start, and with it fields another command changed meanwhile (A-F015).
 */
test("no command writes a whole ticket record: every write goes through writeTickets", () => {
	const writes = sources(scriptsDir).flatMap((file) => {
		const relative = path.relative(scriptsDir, file).split(path.sep).join("/");
		if (relative === "lib/cycle-cache.ts") return [];
		return readFileSync(file, "utf8")
			.split("\n")
			.flatMap((line, index) =>
				/\b(updateCycleData|saveCycleData|putTasks|upsertTaskInCycleData)\(/.test(
					line,
				) && !/\bfunction \w+\(/.test(line)
					? [`${relative}:${index + 1}: ${line.trim()}`]
					: [],
			);
	});
	expect(writes).toEqual([]);
});

test("only the public upsertTaskInCycleData writes a whole ticket, keeping its local fields", () => {
	const api = sources(scriptsDir).flatMap((file) => {
		const relative = path.relative(scriptsDir, file).split(path.sep).join("/");
		return readFileSync(file, "utf8")
			.split("\n")
			.flatMap((line, index) =>
				/writeTickets\("api"/.test(line) ? [`${relative}:${index + 1}`] : [],
			);
	});
	expect(api).toEqual([expect.stringMatching(/^utils\.ts:\d+$/)]);
});
