#!/usr/bin/env bun
import { resolveLabelIds } from "./create.js";
import { createAdapter } from "./lib/adapters/index.js";
import type {
	SourceRelationType,
	TaskSourceAdapter,
	UpdateIssueFields,
} from "./lib/adapters/types.js";
import { recordSourceRead } from "./lib/cycle-cache.js";
import { ticketData } from "./lib/machine/data.js";
import {
	fail,
	reportError,
	result,
	writeErrorCode,
} from "./lib/machine/index.js";
import { checkbox, input, select } from "./lib/machine/prompt.js";
import { refuseWithout } from "./lib/source-writes.js";
import { parseCommandArgs } from "./lib/strict-args.js";
import { resolveTicketInput } from "./lib/ticket-input.js";
import {
	findTaskByIssueId,
	getSourceName,
	getSourceType,
	getTaskSourceId,
	getTeamId,
	loadConfig,
	loadCycleData,
	loadLocalConfig,
	sourceIssueToTask,
	type Task,
} from "./utils.js";

interface EditArgs {
	issueId?: string;
	title?: string;
	description?: string;
	priority?: number;
	label?: string;
	estimate?: number;
	relations: { type: SourceRelationType; issueId: string }[];
	/** An unknown label refuses the edit instead of being skipped */
	strictLabels?: boolean;
	interactive: boolean;
}

const RELATION_FLAGS: Record<string, SourceRelationType> = {
	"--blocks": "blocks",
	"--blocked-by": "blocked_by",
	"--related": "related",
};

function parseEstimate(value: string | undefined): number {
	const n = Number(value);
	if (value === undefined || value === "" || !Number.isInteger(n) || n < 0) {
		fail("usage", "Estimate must be a whole number of points (0 or more).");
	}
	return n;
}

function parseArgs(args: string[]): EditArgs {
	const parsed = parseCommandArgs("edit", args, {
		switches: ["--no-interactive", "--strict-labels"],
		values: [
			["--title", "-t"],
			["--description", "-d"],
			["--priority", "-p"],
			["--label", "-l"],
			"--estimate",
			"--blocks",
			"--blocked-by",
			"--related",
		],
		maxPositionals: 1,
	});
	const result: EditArgs = {
		interactive: true,
		relations: [],
		issueId: parsed.positionals[0],
	};

	// Any field given, or --no-interactive, means no questions
	for (const { name, value } of parsed.options) {
		result.interactive = false;
		switch (name) {
			case "--title":
				result.title = value;
				break;
			case "--description":
				result.description = value;
				break;
			case "--priority": {
				const p = Number.parseInt(value ?? "", 10);
				if (Number.isNaN(p) || p < 0 || p > 4) {
					fail("usage", "Priority must be 0-4.");
				}
				result.priority = p;
				break;
			}
			case "--label":
				result.label = value;
				break;
			case "--strict-labels":
				result.strictLabels = true;
				break;
			case "--estimate":
				result.estimate = parseEstimate(value);
				break;
			case "--blocks":
			case "--blocked-by":
			case "--related": {
				const ids = (value ?? "")
					.split(",")
					.map((id) => id.trim())
					.filter(Boolean);
				if (ids.length === 0) {
					fail("usage", `${name} needs one or more issue IDs.`);
				}
				for (const issueId of ids) {
					result.relations.push({ type: RELATION_FLAGS[name], issueId });
				}
				break;
			}
		}
	}

	return result;
}

async function addRelations(
	adapter: TaskSourceAdapter,
	taskId: string,
	sourceId: string,
	relations: EditArgs["relations"],
): Promise<void> {
	if (relations.length === 0) return;
	if (!adapter.addRelation) {
		fail(
			"refused",
			`Relations are not supported by this source (${adapter.type}).`,
		);
	}
	for (const relation of relations) {
		const other = await adapter.searchIssue(relation.issueId);
		if (!other) {
			fail("not_found", `Issue ${relation.issueId} not found.`, {
				id: relation.issueId,
			});
		}
		const related = await adapter.addRelation(
			sourceId,
			relation.type,
			other.sourceId,
		);
		if (!related.success) {
			fail(
				writeErrorCode(related),
				`Failed to relate ${taskId} to ${other.id}: ${related.error}`,
			);
		}
		console.log(`   ${taskId} ${relation.type.replace("_", " ")} ${other.id}`);
	}
}

async function edit() {
	const args = process.argv.slice(2);

	if (args.includes("--help") || args.includes("-h")) {
		console.log(`Usage: ttt edit [issue-id] [options]

Edit an existing issue's fields.

Arguments:
  issue-id                  Issue ID (e.g., MP-123). If omitted, uses current task.

Options:
  -t, --title <text>        New title
  -d, --description <text>  New description
  -p, --priority <0-4>      New priority
  -l, --label <names>       Set labels (comma-separated, replaces existing)
  --strict-labels           Refuse the edit when a label of -l is neither in config
                            nor at the source, instead of skipping that label
  --estimate <points>       Set the source's estimate points (Linear, local)
  --blocks <ids>            Add "blocks" relations to these issues (comma-separated)
  --blocked-by <ids>        Add "blocked by" relations
  --related <ids>           Add "related" relations
  --no-interactive          Skip interactive prompts

Examples:
  ttt edit MP-123 -t "New title"          # Update title
  ttt edit MP-123 -p 2                    # Set priority to high
  ttt edit MP-123 --blocked-by MP-120     # MP-120 must land first
  ttt edit -t "Updated" -p 3              # Edit current task
  ttt edit MP-123                         # Interactive edit`);
		process.exit(0);
	}

	const parsed = parseArgs(args);
	const config = await loadConfig();
	if (parsed.priority !== undefined) {
		refuseWithout(config, "priorities", "ttt edit --priority");
	}
	if (parsed.issueId !== undefined) {
		parsed.issueId = resolveTicketInput(config, parsed.issueId);
	}
	for (const relation of parsed.relations) {
		relation.issueId = resolveTicketInput(config, relation.issueId);
	}
	const cycleData = await loadCycleData();

	let task: Task | undefined;
	if (!parsed.issueId) {
		task = cycleData?.tasks.find((t) => t.localStatus === "in-progress");
		if (!task) {
			fail("not_found", "No in-progress task. Specify issue ID.");
		}
	} else {
		task = cycleData
			? findTaskByIssueId(cycleData.tasks, parsed.issueId)
			: undefined;
		if (!task) {
			const adapter = createAdapter(config);
			const issue = await adapter.searchIssue(parsed.issueId);
			if (!issue) {
				fail("not_found", `Issue ${parsed.issueId} not found.`, {
					id: parsed.issueId,
				});
			}
			const sourceType = getSourceType(config);
			task = sourceIssueToTask(issue, sourceType);
		}
	}

	const fields: UpdateIssueFields = {};
	let hasChanges = false;

	if (parsed.title !== undefined) {
		fields.title = parsed.title;
		hasChanges = true;
	}
	if (parsed.description !== undefined) {
		fields.description = parsed.description;
		hasChanges = true;
	}
	if (parsed.priority !== undefined) {
		fields.priority = parsed.priority;
		hasChanges = true;
	}
	if (parsed.label !== undefined && parsed.strictLabels) {
		fields.labelIds =
			(await resolveLabelIds(
				config,
				parsed.label,
				async () =>
					createAdapter(config).getLabels(
						getTeamId(config, (await loadLocalConfig()).team),
					),
				"Nothing changed.",
			)) ?? [];
		hasChanges = true;
	} else if (parsed.label !== undefined) {
		const names = parsed.label.split(",").map((n) => n.trim());
		const ids: string[] = [];
		if (config.labels) {
			for (const name of names) {
				const lower = name.toLowerCase();
				const entry = Object.entries(config.labels).find(
					([key, l]) =>
						key.toLowerCase() === lower || l.name.toLowerCase() === lower,
				);
				if (entry) {
					ids.push(entry[1].id);
				} else {
					console.error(
						`Warning: label "${name}" not found in config, skipping.`,
					);
				}
			}
		}
		fields.labelIds = ids;
		hasChanges = true;
	}

	if (parsed.estimate !== undefined) {
		fields.estimate = parsed.estimate;
		hasChanges = true;
	}

	if (parsed.interactive && !hasChanges) {
		const fieldChoices = [
			{ name: "Title", value: "title" },
			{ name: "Description", value: "description" },
			{ name: "Priority", value: "priority" },
			{ name: "Labels", value: "labels" },
		];
		const selected = await checkbox({
			message: `Edit ${task.id} — select fields to change:`,
			choices: fieldChoices,
		});

		for (const field of selected) {
			switch (field) {
				case "title": {
					const newTitle = await input({
						message: "New title:",
						default: task.title,
					});
					if (newTitle && newTitle !== task.title) {
						fields.title = newTitle;
						hasChanges = true;
					}
					break;
				}
				case "description": {
					const newDesc = await input({
						message: "New description (empty to clear):",
						default: task.description ?? "",
					});
					// Allow empty string through to clear the description on Linear.
					fields.description = newDesc;
					hasChanges = true;
					break;
				}
				case "priority": {
					fields.priority = await select({
						message: "New priority:",
						choices: [
							{ name: "None (0)", value: 0 },
							{ name: "Urgent (1)", value: 1 },
							{ name: "High (2)", value: 2 },
							{ name: "Medium (3)", value: 3 },
							{ name: "Low (4)", value: 4 },
						],
					});
					hasChanges = true;
					break;
				}
				case "labels": {
					if (config.labels) {
						const labelChoices = Object.entries(config.labels).map(([, l]) => ({
							name: l.name,
							value: l.id,
							checked: task?.labels.includes(l.name) ?? false,
						}));
						fields.labelIds = await checkbox({
							message: "Select labels:",
							choices: labelChoices,
						});
						hasChanges = true;
					} else {
						console.log("No labels configured. Run ttt sync first.");
					}
					break;
				}
			}
		}
	}

	if (!hasChanges && parsed.relations.length === 0) {
		console.log("No changes specified.");
		result({ id: task.id, changed: [], relations: [] });
		process.exit(0);
	}

	const sourceId = getTaskSourceId(task);
	if (!sourceId) {
		fail("not_found", `No source ID for ${task.id}.`, { id: task.id });
	}

	console.log(`Updating ${task.id}...`);
	const adapter = createAdapter(config);
	if (fields.estimate !== undefined && !adapter.supportsEstimate) {
		fail("refused", `${getSourceName(config)} has no estimate field.`);
	}
	// Refused before the fields are written, so no edit half-lands
	if (parsed.relations.length > 0 && !adapter.addRelation) {
		fail(
			"refused",
			`Relations are not supported by this source (${adapter.type}). Nothing changed.`,
		);
	}
	if (hasChanges) {
		const updated = await adapter.updateIssue(sourceId, fields);
		if (!updated.success) {
			fail(writeErrorCode(updated), `Failed: ${updated.error}`, {
				id: task.id,
			});
		}
	}
	await addRelations(adapter, task.id, sourceId, parsed.relations);

	console.log(`\n✅ ${task.id} updated.`);

	let refreshedTicket: Task | undefined;
	if (cycleData) {
		const refreshed = await adapter.getIssue(sourceId);
		if (refreshed) {
			const sourceType = getSourceType(config);
			const updatedTask = sourceIssueToTask(
				refreshed,
				sourceType,
				task.localStatus,
			);
			await recordSourceRead(updatedTask);
			refreshedTicket = updatedTask;
			console.log(`   Local cache updated.`);
		} else {
			console.error(
				"Warning: remote update succeeded but failed to refresh local cache. Run `ttt sync` to reconcile.",
			);
		}
	}
	result({
		id: task.id,
		// As it was before this edit: it shows whether the right ticket was named
		title: task.title,
		changed: Object.keys(fields),
		fields,
		relations: parsed.relations,
		cached: refreshedTicket !== undefined,
		...(refreshedTicket ? { ticket: ticketData(refreshedTicket) } : {}),
	});
}

edit().catch(reportError);
