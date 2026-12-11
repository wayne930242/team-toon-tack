/**
 * A provider rule lives in its adapter or the source registry
 * (lib/adapters/registry.ts), not in a command: commands ask what the
 * source can do (`sourceCapabilities(config)`), never which source it is.
 * Modules that belong to one provider are exempt: the adapters, the init
 * flows, and the local-board migration.
 */
import { expect, test } from "bun:test";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { decode, encode } from "@toon-format/toon";
import { SOURCES } from "./lib/adapters/registry.js";
import { EXIT_CODES } from "./lib/machine/index.js";
import {
	makeLinearWorkspace,
	runCli,
} from "./test-support/linear-workspace.js";
import { makeTrelloWorkspace } from "./test-support/trello-workspace.js";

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

/** Modules that belong to one provider: only the registry wires them in. */
const PROVIDER_MODULE =
	/from "[^"]*(?:-adapter|-init|sync\/(?:linear|trello|github|gitlab|plane))\.js"/;

test("the registry entry is each source's one wiring: adapter, init flow, sync, owner identity", () => {
	for (const entry of Object.values(SOURCES)) {
		expect(typeof entry.createAdapter).toBe("function");
		expect(typeof entry.loadInit).toBe("function");
		expect(typeof entry.ownerIdentity).toBe("function");
		const caps = entry.capabilitiesOf({ teams: {}, users: {} });
		expect(!!entry.loadCompletionPort).toBe(caps.completionModes);
		expect(!!entry.loadReadBack).toBe(caps.fullReadBack);
		// Only a source that is its own board has nothing to sync
		expect(entry.loadSync === null).toBe(
			entry.capabilitiesOf({ teams: {}, users: {} }).localBoard,
		);
	}
	const wiredFrom = ["sync.ts", "init.ts", "lib/adapters/factory.ts"].flatMap(
		(file) =>
			readFileSync(path.join(scriptsDir, file), "utf8")
				.split("\n")
				.filter((line) => PROVIDER_MODULE.test(line))
				.map((line) => `${file}: ${line.trim()}`),
	);
	expect(wiredFrom).toEqual([]);
});

/** The modules `file` imports for their values; `import type` is erased. */
function runtimeImports(file: string): string[] {
	const text = readFileSync(file, "utf8");
	const statement =
		/^(?:import|export)\s+(?!type\s)([^;]*?)\s+from\s+"(\.[^"]+)";/gm;
	return [...text.matchAll(statement)]
		.filter(([, names]) => {
			const list = names.trim();
			if (!list.startsWith("{")) return true;
			return list
				.replace(/[{}]/g, "")
				.split(",")
				.map((n) => n.trim())
				.filter(Boolean)
				.some((n) => !n.startsWith("type "));
		})
		.map(([, , spec]) =>
			path.resolve(path.dirname(file), spec.replace(/\.js$/, ".ts")),
		);
}

test("the registry is not part of a runtime import cycle", () => {
	const registry = path.join(scriptsDir, "lib/adapters/registry.ts");
	const cycles: string[] = [];
	const seen = new Set<string>();
	const walk = (file: string, trail: string[]) => {
		for (const next of runtimeImports(file)) {
			const chain = [...trail, next];
			if (next === registry) {
				cycles.push(
					chain.map((f) => path.relative(scriptsDir, f)).join(" -> "),
				);
			} else if (!seen.has(next)) {
				seen.add(next);
				walk(next, chain);
			}
		}
	};
	walk(registry, [registry]);
	expect(cycles).toEqual([]);
});

test("init's source menu lists every registry entry, in its order", async () => {
	const { TASK_SOURCE_CHOICES } = await import("./lib/init/prompts.js");
	expect(TASK_SOURCE_CHOICES).toEqual(
		Object.values(SOURCES).map((entry) => ({
			name: entry.menu.label,
			value: entry.type,
			description: entry.menu.description,
		})),
	);
});

test("an unknown source.type fails every command before it reaches Linear", async () => {
	const ws = makeLinearWorkspace({ "MP-1": { state: "s-todo" } });
	const configPath = path.join(ws.dir, "config.toon");
	const config = decode(readFileSync(configPath, "utf8")) as Record<
		string,
		unknown
	>;
	writeFileSync(configPath, encode({ ...config, source: { type: "jira" } }));
	for (const [script, args] of [
		["sync.ts", []],
		["claim.ts", ["MP-1"]],
		["show.ts", ["MP-1", "--remote"]],
		["status.ts", []],
	] as const) {
		const run = await runCli(ws, script, [...args]);
		expect({ script, exitCode: run.exitCode }).toEqual({
			script,
			exitCode: EXIT_CODES.usage,
		});
		expect(run.stderr).toMatch(/Unknown source type "jira"/);
		expect(run.requests).toEqual([]);
	}
});

test("init refuses an unknown --source instead of setting up Linear", async () => {
	const ws = makeLinearWorkspace({});
	for (const flag of [["--source=jira"], ["--source", "jira"]]) {
		const run = await runCli(ws, "init.ts", [...flag, "-y", "--force"]);
		expect(run.exitCode).toBe(EXIT_CODES.usage);
		expect(run.stderr).toMatch(/Unknown source type "jira"/);
		expect(run.requests).toEqual([]);
	}
});

test("ttt config teams, filters, and status refuse on a source without Linear's config, before any request", async () => {
	const ws = makeTrelloWorkspace({ TodoCard: { list: "list-todo" } });
	for (const sub of ["teams", "filters", "status"]) {
		const run = await runCli(ws, "config.ts", [sub]);
		expect({ sub, exitCode: run.exitCode }).toEqual({
			sub,
			exitCode: EXIT_CODES.refused,
		});
		expect(run.stderr).toContain(
			`'ttt config ${sub}' configures Linear teams and workflow states; Trello has none.`,
		);
		expect(run.requests).toEqual([]);
	}
});

test("init's --source error and help list the registry's types", async () => {
	const ws = makeLinearWorkspace({});
	const types = Object.keys(SOURCES);
	const missing = await runCli(ws, "init.ts", ["--source"]);
	expect(missing.exitCode).toBe(EXIT_CODES.usage);
	expect(missing.stderr).toContain(
		`--source needs a type: ${types.join(", ")}.`,
	);
	const help = await runCli(ws, "init.ts", ["--help"]);
	expect(help.stdout).toContain(
		`Task source: ${types.map((t) => `"${t}"`).join(", ")} (default: "linear")`,
	);
});
