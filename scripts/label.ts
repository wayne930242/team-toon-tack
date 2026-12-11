#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { workspaceTransport } from "./lib/adapters/forge/auth.js";
import {
	ForgeLabelApi,
	findLabel,
	type LabelEdit,
	NEUTRAL_COLOR,
} from "./lib/adapters/forge/labels.js";
import { forgeRepoOf } from "./lib/adapters/registry.js";
import { type Binding, recordLabel } from "./lib/label-workspace.js";
import {
	isJsonMode,
	legacyResult,
	reportError,
	result,
	TttError,
} from "./lib/machine/index.js";
import { getSourceName, loadConfig } from "./utils.js";

const help = `Usage:
  ttt label list [--json]
  ttt label create <name> [--color <hex>] [--description <text>]
  ttt label edit <name> [--name <new>] [--color <hex>] [--description <text>]
  ttt label bind <in-progress|in-review|canceled> <name>

For GitHub and GitLab workspaces. Only GitLab uses a canceled label.
Bind changes the workspace mapping, not the remote label. Renaming a label
updates mappings in this workspace; rebind other workspaces separately.`;

type Command =
	| { verb: "list"; json: boolean }
	| { verb: "create"; name: string; color: string; description: string }
	| { verb: "edit"; name: string; changes: LabelEdit }
	| { verb: "bind"; name: string; key: Binding };
const metadata = {
	color: { type: "string" },
	description: { type: "string" },
} as const;
function parse([verb, ...args]: string[]): Command {
	if (verb === "list") {
		const { values } = parseArgs({
			args,
			options: { json: { type: "boolean" } },
		});
		return { verb, json: (values.json ?? false) || isJsonMode() };
	}
	if (verb === "bind") {
		const {
			positionals: [status, name, ...extra],
		} = parseArgs({ args, allowPositionals: true });
		const key = status?.replace("-", "_");
		if (
			!name?.trim() ||
			extra.length ||
			(key !== "in_progress" && key !== "in_review" && key !== "canceled")
		)
			throw new TttError("usage", help);
		return { verb, name, key };
	}
	if (verb === "create") {
		const {
			values,
			positionals: [name, ...extra],
		} = parseArgs({ args, allowPositionals: true, options: metadata });
		if (!name?.trim() || extra.length) throw new TttError("usage", help);
		return {
			verb,
			name,
			color: values.color ?? NEUTRAL_COLOR,
			description: values.description ?? "",
		};
	}
	if (verb === "edit") {
		const {
			values,
			positionals: [name, ...extra],
		} = parseArgs({
			args,
			allowPositionals: true,
			options: { ...metadata, name: { type: "string" } },
		});
		if (
			!name?.trim() ||
			extra.length ||
			values.name?.trim() === "" ||
			Object.keys(values).length === 0
		)
			throw new TttError("usage", help);
		return { verb, name, changes: values };
	}
	throw new TttError("usage", help);
}

async function labelCommand(args: string[]) {
	if (args.includes("--help") || args.includes("-h")) {
		console.log(help);
		return;
	}
	const cmd = parse(args);
	const config = await loadConfig();
	const repo = forgeRepoOf(config);
	if (!repo || repo.provider === "forgejo")
		throw new TttError(
			"refused",
			`ttt label supports GitHub and GitLab only; this workspace uses ${getSourceName(config)}.`,
		);
	if (
		cmd.verb === "bind" &&
		cmd.key === "canceled" &&
		repo.provider !== "gitlab"
	)
		throw new TttError(
			"refused",
			"Only GitLab supports binding canceled; GitHub uses an issue's close reason.",
		);
	const api = new ForgeLabelApi(
		repo,
		workspaceTransport(repo.provider, repo.host),
	);
	if (cmd.verb === "list") {
		const labels = (await api.list()).map(({ name, color, description }) => ({
			name,
			color,
			description,
		}));
		// pi-team-work reads this array: --json keeps its shape
		if (cmd.json) legacyResult(labels);
		else
			for (const l of labels)
				console.log(`${l.name}\t${l.color}\t${l.description}`);
		return;
	}
	if (cmd.verb === "create") {
		const label = await api.create(cmd.name, cmd.color, cmd.description);
		await recordLabel(repo, label);
		console.log(`Created label ${JSON.stringify(label.name)}.`);
		result({ label: labelData(label) });
		return;
	}
	const current = findLabel(await api.list(), cmd.name);
	if (!current)
		throw new TttError(
			"not_found",
			`No label ${JSON.stringify(cmd.name)} in ${repo.project}.`,
		);
	if (cmd.verb === "bind") {
		await recordLabel(repo, current, { bind: cmd.key });
		console.log(`Bound ${cmd.key} to ${JSON.stringify(current.name)}.`);
		result({ role: cmd.key, label: labelData(current) });
		return;
	}
	const label = await api.edit(current, cmd.changes);
	await recordLabel(repo, label, { renamedFrom: current.name });
	console.log(`Updated label ${JSON.stringify(label.name)}.`);
	result({ label: labelData(label), renamedFrom: current.name });
}

function labelData(label: {
	name: string;
	color: string;
	description: string;
}) {
	return {
		name: label.name,
		color: label.color,
		description: label.description,
	};
}

labelCommand(process.argv.slice(2)).catch(reportError);
