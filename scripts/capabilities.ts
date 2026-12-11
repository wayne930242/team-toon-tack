#!/usr/bin/env bun
import { readFileSync } from "node:fs";
import { decode, encode } from "@toon-format/toon";
import { readForgeAuth } from "./lib/adapters/forge/auth.js";
import {
	githubRepoOf,
	gitlabProjectOf,
	SOURCES,
	sourceOf,
} from "./lib/adapters/registry.js";
import { classify, fail, result } from "./lib/machine/index.js";
import { getPaths } from "./lib/paths.js";
/**
 * ttt capabilities - what this ttt and the workspace's source can do.
 * Offline: it reads the install and config.toon, never a source, and takes
 * no lease. `--toon` is the machine interface pi-team-work checks first.
 */
import {
	effectiveConfig,
	effectiveLocal,
	storedLocal,
} from "./lib/project-store.js";
import { packageVersion } from "./lib/skills.js";
import type { Config } from "./utils.js";

/**
 * Interfaces a caller may rely on, by name: `capabilities` (this command),
 * `show-toon` (`ttt show <id> --remote --toon`), `comment-file`
 * (`ttt comment <id> --file <path|->`), `handoff` (`ttt handoff`, and the
 * `handoffs` of `show-toon`), `json` (the global `--json` envelope and the
 * exit-code table, docs/machine-interface.md).
 */
export const FEATURES = [
	"capabilities",
	"show-toon",
	"comment-file",
	"handoff",
	"json",
	"risk-declaration",
];

const HELP = `ttt capabilities - what this ttt and the workspace's source can do

USAGE:
  ttt capabilities [--toon]

Reads the installed version and workspace settings: no source is reached
and nothing is written. --toon prints one TOON document: ttt (the version),
features, sources, and workspace (null outside a workspace).`;

function readConfig(): Config | null {
	try {
		const paths = getPaths();
		return effectiveConfig(
			decode(readFileSync(paths.configPath, "utf8"), {
				strict: false,
			}) as unknown as Config,
			paths,
		);
	} catch {
		return null;
	}
}

function workspaceOf(config: Config | null) {
	if (!config) return null;
	const entry = sourceOf(config);
	let localTeam: string | undefined;
	if (entry.validateConfig || entry.workspaceReport) {
		try {
			const paths = getPaths();
			const local = storedLocal(paths.localPath);
			const effective = local && effectiveLocal(local, paths);
			entry.validateConfig?.(config, effective);
			localTeam = effective?.team;
		} catch (error) {
			const { message, details } = classify(error);
			const field = details?.field;
			return {
				source: entry.type,
				error: message.startsWith("invalid config:")
					? message
					: `invalid config: ${typeof field === "string" ? field : "workspace"}`,
			};
		}
	}
	const forge =
		entry.type === "github"
			? githubRepoOf(config)
			: entry.type === "gitlab"
				? gitlabProjectOf(config)
				: undefined;
	return {
		source: entry.type,
		name: entry.name,
		...(forge
			? {
					project: forge.project,
					key: forge.key,
					auth: readForgeAuth(getPaths().localPath).mode,
				}
			: {}),
		...entry.workspaceReport?.(config, localTeam),
		capabilities: entry.capabilitiesOf(config),
	};
}

function main(): void {
	const args = process.argv.slice(2);
	if (args.includes("--help") || args.includes("-h")) {
		console.log(HELP);
		return;
	}
	const unknown = args.find((arg) => arg !== "--toon");
	if (unknown) {
		fail("usage", `Error: unknown argument ${unknown}. ${HELP}`);
	}
	const report = {
		ttt: packageVersion(),
		features: FEATURES,
		sources: Object.keys(SOURCES),
		workspace: workspaceOf(readConfig()),
	};
	result(report);
	if (args.includes("--toon")) {
		console.log(encode(report));
		return;
	}
	console.log(`team-toon-tack v${report.ttt}`);
	console.log(`Features: ${report.features.join(", ")}`);
	console.log(`Sources: ${report.sources.join(", ")}`);
	const ws = report.workspace;
	if (!ws) {
		console.log("Workspace: none (run ttt init)");
		return;
	}
	if ("error" in ws) {
		console.log(`Source: ${ws.source} (${ws.error})`);
		return;
	}
	const where = ws.project
		? ` (${ws.project}${"auth" in ws ? `, auth ${ws.auth}` : ""})`
		: "";
	console.log(`Source: ${ws.name}${where}`);
	for (const [name, on] of Object.entries(ws.capabilities)) {
		console.log(`  ${name}: ${on ? "yes" : "no"}`);
	}
}

main();
