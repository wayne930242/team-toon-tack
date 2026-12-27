/**
 * A provider rule lives in its adapter or the source registry
 * (lib/adapters/registry.ts), not in a command: commands ask what the
 * source can do (`sourceCapabilities(config)`), never which source it is.
 * Modules that belong to one provider are exempt: the adapters, the init
 * flows, and the local-board migration.
 */
import { expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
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

/**
 * What a ticket's state means is written once, in lib/ticket-state.ts. Each
 * rule matches a second copy elsewhere and lists the lines that may hold
 * one; the lists only shrink. Setup and one-time paths read a team's states
 * to offer them, not to judge a ticket.
 */
const STATE_EXEMPT = [
	"lib/ticket-state.ts",
	"config/",
	"lib/config-builder.ts",
	"lib/init/",
	"lib/migrate/",
	"lib/local/migrate-store.ts",
	"test-support/",
];
const CLOSED = '"(?:completed|cancell?ed|duplicate)"';
// A local status, a label's key and GitHub's close reason use the same words
const CLOSED_TYPE = new RegExp(
	`(?<!localStatus|key|state_reason|stateReason) [!=]== ${CLOSED}|\\[(?:${CLOSED}(?:, )?)+\\]\\.includes|new Set(?:<\\w+>)?\\(\\[[^\\]]*${CLOSED}`,
);
const STATE_RULES: {
	name: string;
	copy: RegExp;
	/** Allowed for good, with the reason */
	keep?: Record<string, string>;
}[] = [
	{
		name: "closed, by the source's type: closedAs, isClosedStatus, isDoneStatus",
		copy: CLOSED_TYPE,
	},
	{
		name: "closed, by the done name: isClosedStatus, isDoneStatus",
		copy: /status [!=]== (?:\w+(?:\([^()]*\))?\??\.)*done(?:Status)?\b|\bdone(?:Status)? [!=]== (?:\w+(?:\([^()]*\))?\??\.)*\w*status\b/i,
		keep: {
			"lib/sync/push.ts: status !== transitions.done":
				"where a push moves a completed ticket, not whether it is closed",
		},
	},
	{
		name: "this workspace writes the source: writesSource",
		copy: /status_source\)?\s*(?:\|\||\?\?|[!=]==)/,
	},
	{
		name: "the default status names: getStatusTransitions",
		copy: /status_transitions\s*(?:\|\||\?\?) \{(?!\})|\btodo: "Todo"/,
	},
	{
		name: "the ticket is mine: isMine",
		copy: /trelloMemberIds\??\.\w+\([^;]*?\bmemberIds|(?:assignee|identit)\w*(?:\(\w+\))?\.some\(\(\w+\) => (?:[^;]*?\b(?:me|mine|identities)\b|[\w.]+\.(?:includes|has)\()/,
		keep: {
			"lib/adapters/forge/claim.ts: assignees.some((a) => !same(a, me":
				"someone else holds it: the forge claim protocol's own check",
		},
	},
];

/**
 * A module's code on one line, as if never wrapped: a copy the formatter
 * broke over several lines reads the same as one on a single line.
 */
function joinedCode(file: string): string {
	return readFileSync(file, "utf8")
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => !/^(?:\/?\*|\/\/)/.test(line))
		.join(" ")
		.replace(/\s+/g, " ")
		.replace(/,? (?=[)\]]|\??\.\w)/g, "")
		.replace(/(?<=[([]) /g, "");
}

/** Every second copy of a rule in `dir`, as `file: the code that matched`. */
function stateCopies(dir: string): Record<string, string[]> {
	const found: Record<string, string[]> = {};
	for (const file of sources(dir)) {
		const relative = path.relative(dir, file).split(path.sep).join("/");
		if (STATE_EXEMPT.some((prefix) => relative.startsWith(prefix))) continue;
		const code = joinedCode(file);
		for (const { name, copy } of STATE_RULES) {
			for (const [match] of code.matchAll(new RegExp(copy, `g${copy.flags}`))) {
				found[name] = [...(found[name] ?? []), `${relative}: ${match}`];
			}
		}
	}
	return found;
}

test("what a ticket's state means is written in ticket-state.ts only", () => {
	const allowed = Object.fromEntries(
		STATE_RULES.map(({ name, keep = {} }) => [
			name,
			Object.keys(keep).sort(),
		]).filter(([, lines]) => lines.length > 0),
	);
	const found = Object.fromEntries(
		Object.entries(stateCopies(scriptsDir)).map(([name, lines]) => [
			name,
			lines.sort(),
		]),
	);
	expect(found).toEqual(allowed);
});

test.each([
	'const closed = state.type === "completed";',
	'if (issue.statusType !== "canceled") return;',
	'const shut = ["completed", "canceled"].includes(type);',
	"if (issue.status === transitions.done) return;",
	'const remote = (localConfig.status_source || "remote") === "remote";',
	'if (localConfig.status_source === "local") return;',
	'const names = config.status_transitions ?? { todo: "Todo" };',
	"task.trelloMemberIds?.some((id) => memberIds.includes(id))",
	"assigneesOf(task).some((a) => mine.has(a.toLowerCase()))",
	"assigneesOf(task).some((a) =>\n\tscope.emails.includes(a.toLowerCase()),\n);",
	"if (x.status === getStatusTransitions(c).done) return;",
	"if (transitions.done === x.status) return;",
	"const shut =\n\tissue.status ===\n\tgetStatusTransitions(config).done;",
	'const shut = new Set(["completed", "canceled"]).has(type);',
	'const shut = new Set([\n\t"completed",\n\t"canceled",\n]).has(type);',
])("a second copy of a state rule is caught: %s", (line) => {
	const dir = mkdtempSync(path.join(tmpdir(), "ttt-routing-"));
	writeFileSync(path.join(dir, "planted.ts"), `${line}\n`);
	expect(Object.keys(stateCopies(dir))).toHaveLength(1);
});

/**
 * A Linear ticket is read and written through its adapter. The raw client
 * is for setup, one-time paths and the full sync; this list only shrinks.
 */
const RAW_LINEAR = [
	"config/",
	"lib/adapters/linear-",
	"lib/init/",
	// The workflow states `ttt config status` offers
	"lib/linear.ts",
	"lib/migrate/",
	"migrate.ts",
	"lib/sync/linear.ts",
	// Where the two are defined
	"lib/linear-auth.ts",
	"utils.ts",
];

/** The one line that gives `done --from-remote` its hint when no key is set */
const KEY_HINT = {
	file: "lib/sync/single.ts",
	code: "new LinearAdapter(getLinearClient())",
};

function rawLinearClients(dir: string): string[] {
	return sources(dir)
		.map((file) => path.relative(dir, file).split(path.sep).join("/"))
		.filter((file) => !RAW_LINEAR.some((allowed) => file.startsWith(allowed)))
		.filter((file) => {
			const code = joinedCode(path.join(dir, file));
			return /\b(?:getLinearClient|createLinearClient|new LinearClient)\(/.test(
				// The first one only: a second is a second copy
				file === KEY_HINT.file ? code.replace(KEY_HINT.code, "") : code,
			);
		});
}

test("only setup and the full sync reach Linear past its adapter", () => {
	expect(rawLinearClients(scriptsDir)).toEqual([]);
	const dir = mkdtempSync(path.join(tmpdir(), "ttt-routing-"));
	writeFileSync(
		path.join(dir, "planted.ts"),
		"await getLinearClient().issue(id);\n",
	);
	expect(rawLinearClients(dir)).toEqual(["planted.ts"]);
	const single = path.join(dir, KEY_HINT.file);
	mkdirSync(path.dirname(single), { recursive: true });
	writeFileSync(single, `const adapter = ${KEY_HINT.code};\n`);
	expect(rawLinearClients(dir)).toEqual(["planted.ts"]);
	writeFileSync(
		single,
		`const adapter = ${KEY_HINT.code};\nawait getLinearClient().issue(id);\n`,
	);
	expect(rawLinearClients(dir).sort()).toEqual([KEY_HINT.file, "planted.ts"]);
});

/** Modules that belong to one provider: only the registry wires them in. */
const PROVIDER_MODULE =
	/from "[^"]*(?:-adapter|-init|sync\/linear|sync\/trello|sync\/github)\.js"/;

test("the registry entry is each source's one wiring: adapter, init flow, sync, owner identity", () => {
	for (const entry of Object.values(SOURCES)) {
		expect(typeof entry.createAdapter).toBe("function");
		expect(typeof entry.loadInit).toBe("function");
		expect(typeof entry.ownerIdentity).toBe("function");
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
