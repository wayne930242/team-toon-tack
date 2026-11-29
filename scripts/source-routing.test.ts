/**
 * A provider rule lives in its adapter or the source registry
 * (lib/adapters/registry.ts), not in a command: commands ask what the
 * source can do (`sourceCapabilities(config)`), never which source it is.
 * Modules that belong to one provider are exempt: the adapters, the init
 * flows, and the local-board migration.
 */
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptsDir = path.dirname(fileURLToPath(import.meta.url));
const EXEMPT = ["lib/adapters/", "lib/init/", "lib/migrate/", "test-support/"];
const NAME_CHECK =
	/(getSourceType\([^)]*\)|\bsourceType\b|source\?\.type)\s*[!=]==|[!=]==\s*(getSourceType\(|\bsourceType\b|[\w.]*source\?\.type)/;

function sources(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) return sources(full);
		return /\.ts$/.test(entry.name) && !/\.(test|cases)\.ts$/.test(entry.name)
			? [full]
			: [];
	});
}

function sourceNameChecks(dir: string): string[] {
	return sources(dir).flatMap((file) => {
		const relative = path.relative(dir, file).split(path.sep).join("/");
		if (EXEMPT.some((prefix) => relative.startsWith(prefix))) return [];
		return readFileSync(file, "utf8")
			.split("\n")
			.flatMap((line, index) =>
				NAME_CHECK.test(line)
					? [`${relative}:${index + 1}: ${line.trim()}`]
					: [],
			);
	});
}

test("no command compares the source type outside the adapters and the registry", () => {
	expect(sourceNameChecks(scriptsDir)).toEqual([]);
});
