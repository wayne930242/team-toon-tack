#!/usr/bin/env bun
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { WorkRecord } from "@weihung1017/work-store";
import {
	createAdapter,
	sourceCapabilities,
	sourceOf,
} from "./lib/adapters/index.js";
import type {
	CreateIssueOptions,
	SourceIssue,
	SourceLabel,
	TaskSourceAdapter,
} from "./lib/adapters/types.js";
import { issueFacts, recordCreated } from "./lib/bound/commands.js";
import { recordSourceRead } from "./lib/cycle-cache.js";
import { boardStore } from "./lib/local/store.js";
import { ticketData } from "./lib/machine/data.js";
import {
	classify,
	fail,
	reportError,
	result,
	TttError,
	writeErrorCode,
} from "./lib/machine/index.js";
import { input, select } from "./lib/machine/prompt.js";
import { refuseWithout } from "./lib/source-writes.js";
import { parseCommandArgs } from "./lib/strict-args.js";
import {
	type Config,
	getSourceName,
	getSourceType,
	getTeamId,
	loadConfig,
	loadCycleData,
	loadLocalConfig,
	sourceIssueToTask,
} from "./utils.js";

interface CreateArgs {
	title?: string;
	description?: string;
	assignee?: string;
	priority?: number;
	label?: string;
	status?: string;
	parent?: string;
	estimate?: number;
	/** A work-store record to bind the new ticket to (a promotion) */
	item?: string;
	interactive: boolean;
}

function parseArgs(args: string[]): CreateArgs {
	const parsed = parseCommandArgs("create", args, {
		switches: ["--no-interactive"],
		values: [
			["--title", "-t"],
			["--description", "-d"],
			["--assignee", "-a"],
			["--priority", "-p"],
			["--label", "-l"],
			["--status", "-s"],
			"--parent",
			"--estimate",
			"--item",
		],
		maxPositionals: 0,
	});
	const title = parsed.value("--title");
	const item = parsed.value("--item");
	const result: CreateArgs = {
		// A title, an item to bind, or --no-interactive, means no questions
		interactive:
			title === undefined &&
			item === undefined &&
			!parsed.has("--no-interactive"),
		item,
		title,
		description: parsed.value("--description"),
		assignee: parsed.value("--assignee"),
		label: parsed.value("--label"),
		status: parsed.value("--status"),
		parent: parsed.value("--parent"),
	};
	const priority = parsed.value("--priority");
	if (priority !== undefined) {
		const p = Number.parseInt(priority, 10);
		if (Number.isNaN(p) || p < 0 || p > 4) {
			throw new TttError("usage", "Priority must be 0-4.");
		}
		result.priority = p;
	}
	const estimate = parsed.value("--estimate");
	if (estimate !== undefined) {
		const n = Number(estimate);
		if (!estimate || !Number.isInteger(n) || n < 0) {
			throw new TttError(
				"usage",
				"Estimate must be a whole number of points (0 or more).",
			);
		}
		result.estimate = n;
	}

	return result;
}

function resolveAssigneeId(
	config: Config,
	assigneeKey?: string,
): string | undefined {
	if (!assigneeKey) return undefined;
	const user = config.users[assigneeKey];
	if (!user) {
		throw new TttError(
			"not_found",
			`User "${assigneeKey}" not found in config. Available: ${Object.keys(config.users).join(", ")}`,
			{
				user: assigneeKey,
				available: Object.keys(config.users),
			},
		);
	}
	return user.id;
}

async function resolveStatusId(
	config: Config,
	adapter: TaskSourceAdapter,
	teamId: string,
	statusName?: string,
): Promise<string | undefined> {
	if (!statusName) return undefined;

	// Resolve `status_transitions` aliases (e.g. "todo" → "Todo", "in_progress" → "In Progress")
	const transitions = config.status_transitions;
	let targetName = statusName;
	if (transitions) {
		const aliasKey = statusName.toLowerCase().replace(/[\s-]+/g, "_");
		const aliased =
			aliasKey === "todo"
				? Array.isArray(transitions.todo)
					? transitions.todo[0]
					: transitions.todo
				: aliasKey === "in_progress"
					? transitions.in_progress
					: aliasKey === "done"
						? transitions.done
						: aliasKey === "testing"
							? transitions.testing
							: aliasKey === "blocked"
								? transitions.blocked
								: undefined;
		if (aliased) targetName = aliased;
	}

	const statuses = await adapter.getStatuses(teamId);
	const target = statuses.find(
		(s) => s.name.toLowerCase() === targetName.toLowerCase(),
	);
	if (!target) {
		throw new TttError(
			"not_found",
			`Status "${statusName}" not found. Available: ${statuses
				.map((s) => s.name)
				.join(", ")}`,
			{ status: statusName, available: statuses.map((s) => s.name) },
		);
	}
	return target.id;
}

/**
 * Resolve `-l` names to label ids. Config is checked first (key or display
 * name); anything it does not know is looked up live in the source, so a
 * label added after `ttt init` still works. A name found nowhere, or a
 * lookup that fails, throws: the create never drops a label. `outcome` ends
 * the message: what the caller left undone.
 */
export async function resolveLabelIds(
	config: Config,
	labelArg: string | undefined,
	fetchSourceLabels: () => Promise<SourceLabel[]>,
	outcome = "Nothing created.",
): Promise<string[] | undefined> {
	if (!labelArg) return undefined;
	const names = labelArg
		.split(",")
		.map((n) => n.trim())
		.filter(Boolean);
	const ids: string[] = [];
	const unresolved: string[] = [];

	for (const name of names) {
		const lower = name.toLowerCase();
		// Match by config key (e.g. "backend_v3") OR display name (e.g. "Backend-v3")
		const entry = Object.entries(config.labels ?? {}).find(
			([key, l]) =>
				key.toLowerCase() === lower || l.name.toLowerCase() === lower,
		);
		if (entry) {
			ids.push(entry[1].id);
		} else {
			unresolved.push(name);
		}
	}

	if (unresolved.length > 0) {
		// Every label named is resolved before the create: none is dropped
		let sourceLabels: SourceLabel[];
		try {
			sourceLabels = await fetchSourceLabels();
		} catch (error) {
			const { code, message } = classify(error);
			throw new TttError(
				code,
				`label ${unresolved.map((n) => `"${n}"`).join(", ")} is not in config, and the source's labels could not be read: ${message}. ${outcome}`,
				{ labels: unresolved },
			);
		}
		const missing: string[] = [];
		for (const name of unresolved) {
			const found = sourceLabels.find(
				(l) => l.name.toLowerCase() === name.toLowerCase(),
			);
			if (found) ids.push(found.id);
			else missing.push(name);
		}
		if (missing.length > 0) {
			throw new TttError(
				"not_found",
				`label ${missing.map((n) => `"${n}"`).join(", ")} is not in config or in the source. Available: ${sourceLabels.map((l) => l.name).join(", ") || "none"}. ${outcome}`,
				{ labels: missing, available: sourceLabels.map((l) => l.name) },
			);
		}
	}

	return ids.length > 0 ? ids : undefined;
}

async function resolveParentSourceId(
	adapter: TaskSourceAdapter,
	parentIdentifier?: string,
): Promise<string | undefined> {
	if (!parentIdentifier) return undefined;
	const parent = await adapter.searchIssue(parentIdentifier);
	if (!parent) {
		throw new TttError(
			"not_found",
			`Parent issue "${parentIdentifier}" not found.`,
			{
				id: parentIdentifier,
			},
		);
	}
	return parent.sourceId;
}

export async function create(args = process.argv.slice(2)) {
	if (args.includes("--help") || args.includes("-h")) {
		console.log(`Usage: ttt create [options]

Create a new issue in Linear, Trello, GitHub, GitLab, or the local board and add it
to local cycle data.

Options:
  -t, --title <text>       Issue title (required)
  -d, --description <text> Description
  -a, --assignee <key>     Assignee user key from config (GitHub, GitLab: the login)
  -p, --priority <0-4>     Priority (0=none, 1=urgent, 2=high, 3=medium, 4=low)
  -l, --label <names>      Label names (comma-separated)
  -s, --status <name>      Initial status name
  --parent <id>            Parent issue identifier (e.g., MP-100)
  --estimate <points>      Estimate points (Linear, local board)
  --item <id>              Bind the new ticket to this work-store record
                           (local:<alias>, its alias or uid): the record
                           keeps its uid and its waiters, and its title and
                           body are the defaults. Not on a local board
  --no-interactive         Skip interactive prompts

Examples:
  ttt create                              # Interactive mode
  ttt create -t "Fix login bug" -p 2      # Quick create with flags
  ttt create -t "Subtask" --parent MP-100 # Create as child issue
  ttt create --item L-3                   # Promote a work-store record`);
		process.exit(0);
	}

	const prepared = await prepareCreate(args).catch((error: unknown) => {
		const { code, message, details } = classify(error);
		throw new TttError(code, `Issue not created: ${message}`, details);
	});
	return submitCreate(prepared);
}

/** Nothing in this phase submits an issue. */
async function prepareCreate(args: string[]) {
	const parsed = parseArgs(args);
	const config = await loadConfig();
	const item = parsed.item ? await itemToBind(config, parsed.item) : undefined;
	if (item) {
		parsed.title ??= item.local.title;
		parsed.description ??= item.local.body;
	}
	if (parsed.priority !== undefined) {
		refuseWithout(config, "priorities", "ttt create --priority");
	}
	const localConfig = await loadLocalConfig();
	const teamId = getTeamId(config, localConfig.team);
	const sourceType = getSourceType(config);

	let title = parsed.title;
	let description = parsed.description;
	let assigneeKey = parsed.assignee;
	let priority = parsed.priority;
	const labelArg = parsed.label;
	const statusName = parsed.status;
	const parentId = parsed.parent;
	const capabilities = sourceCapabilities(config);
	if (!capabilities.parents && parentId) {
		throw new TttError(
			"refused",
			sourceOf(config).missingCapability?.("parents", config) ??
				`Parent issues are not supported for ${getSourceName(config)} cards.`,
		);
	}

	if (!title) {
		if (!parsed.interactive) {
			throw new TttError(
				"usage",
				"Title is required when --no-interactive is set.",
			);
		}
		title = await input({ message: "Issue title:" });
		if (!title.trim()) {
			throw new TttError("usage", "Title is required.");
		}
	}

	if (parsed.interactive) {
		if (description === undefined) {
			const desc = await input({
				message: "Description (optional):",
				default: "",
			});
			description = desc || undefined;
		}

		if (assigneeKey === undefined) {
			const userChoices = [
				{ name: "(none)", value: "" },
				...Object.entries(config.users).map(([key, u]) => ({
					name: `${u.displayName} (${key})`,
					value: key,
				})),
			];
			const picked = await select({
				message: "Assignee:",
				choices: userChoices,
			});
			assigneeKey = picked || undefined;
		}

		if (priority === undefined && capabilities.priorities) {
			priority = await select({
				message: "Priority:",
				choices: [
					{ name: "None (0)", value: 0 },
					{ name: "Urgent (1)", value: 1 },
					{ name: "High (2)", value: 2 },
					{ name: "Medium (3)", value: 3 },
					{ name: "Low (4)", value: 4 },
				],
			});
		}
	}

	console.log("Creating issue...");

	const adapter = createAdapter(config);
	if (parsed.estimate !== undefined && !adapter.supportsEstimate) {
		throw new TttError(
			"refused",
			`${getSourceName(config)} has no estimate field.`,
		);
	}
	const cycleData = capabilities.createNeedsCycleData
		? await loadCycleData()
		: null;
	if (capabilities.createNeedsCycleData && !cycleData) {
		throw new TttError(
			"not_found",
			"No cycle data found. Run ttt sync before creating a card.",
		);
	}

	const assigneeId = resolveAssigneeId(config, assigneeKey);
	const statusId = await resolveStatusId(
		config,
		adapter,
		teamId,
		capabilities.createNeedsCycleData && !statusName ? "todo" : statusName,
	);
	const labelIds = await resolveLabelIds(config, labelArg, () =>
		adapter.getLabels(teamId),
	);
	const parentSourceId = await resolveParentSourceId(adapter, parentId);

	const currentCycle = await adapter.getCurrentCycle(teamId);

	const options: CreateIssueOptions = {
		teamId,
		title,
		description,
		assigneeId,
		priority,
		labelIds,
		statusId,
		parentIssueId: parentSourceId,
		cycleId: currentCycle?.id,
		estimate: parsed.estimate,
	};

	return {
		adapter,
		options,
		capabilities,
		cycleData,
		sourceType,
		config,
		localConfig,
		item,
	};
}

/**
 * The record `--item` names, refused before anything is created when it
 * cannot take a binding: a local board (its records are its tickets), no
 * binding in the store yet, a record that is missing, offered to sessions,
 * already bound, or ended.
 */
async function itemToBind(config: Config, ref: string): Promise<WorkRecord> {
	if (sourceCapabilities(config).localBoard) {
		throw new TttError(
			"refused",
			"--item binds a work-store record to a new ticket of a remote source; on the local board the records are the tickets.",
		);
	}
	const bs = boardStore(undefined, { beside: true });
	const info = await bs.info();
	if (!info?.binding) {
		throw new TttError(
			"refused",
			"The work store has no binding to this workspace's source yet: run 'ttt sync' first.",
		);
	}
	const record = await bs.find(ref);
	if (!record) {
		throw new TttError("not_found", `No work-store record ${ref}.`, {
			item: ref,
		});
	}
	if (record.remote) {
		throw new TttError(
			"refused",
			`${record.alias} is already bound to ${record.remote.source} ${record.remote.id}.`,
			{ item: ref, bound: record.remote.id },
		);
	}
	if (record.local.state === "done" || record.local.state === "dropped") {
		throw new TttError(
			"refused",
			`${record.alias} is ${record.local.state === "done" ? "done" : "canceled"}; an ended record is not bound to a ticket.`,
			{ item: ref },
		);
	}
	return record;
}

/** The new ticket's work-store record; a failure is reported, the ticket stands. */
async function recordInStore(
	prepared: Awaited<ReturnType<typeof prepareCreate>>,
	issue: SourceIssue,
): Promise<void> {
	const { config, localConfig, item } = prepared;
	try {
		await recordCreated(
			config,
			localConfig,
			issueFacts(issue, config, localConfig),
			item,
		);
	} catch (error) {
		console.error(
			`⚠ work store: ${issue.id} not recorded (${error instanceof Error ? error.message : String(error)}).`,
		);
	}
}

async function submitCreate(
	prepared: Awaited<ReturnType<typeof prepareCreate>>,
) {
	const { adapter, options, capabilities, sourceType } = prepared;
	let { cycleData } = prepared;
	const created = await adapter.createIssue(options);
	if (!created.success || !created.issue) {
		const code = writeErrorCode(created);
		const message = created.error ?? "The source returned no issue.";
		const refused =
			!created.success &&
			!created.created &&
			code !== "network" &&
			code !== "internal";
		fail(code, refused ? `Issue not created: ${message}` : message);
	}

	const issue = created.issue;
	console.log(`\n✅ Created ${issue.id}: ${issue.title}`);
	if (issue.url) console.log(`   ${issue.url}`);

	try {
		if (!capabilities.createNeedsCycleData) cycleData = await loadCycleData();
		const task = sourceIssueToTask(issue, sourceType);
		if (cycleData) {
			await recordSourceRead(task);
			console.log(`   Added to local cycle data.`);
		}
		await recordInStore(prepared, issue);
		result({ ticket: ticketData(task), cached: cycleData !== null });
	} catch (error) {
		const { code, message } = classify(error);
		throw new TttError(
			code,
			`Created ${issue.id}, but the local cache was not updated (${message}). Do not recreate it; run: ttt sync ${issue.id}`,
			{ created: true, id: issue.id, sourceId: issue.sourceId, cached: false },
		);
	}
}

const entryPath = process.argv[1];
if (
	entryPath &&
	import.meta.url === pathToFileURL(path.resolve(entryPath)).href
) {
	create().catch(reportError);
}
