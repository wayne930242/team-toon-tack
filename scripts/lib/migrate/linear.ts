/**
 * Move the local board into a Linear team.
 *
 * Every object created in Linear (label, issue, comment, relation) gets its
 * UUID from us, written to the mapping file before the create is sent.
 * Linear refuses a second create with the same id, so a rerun after any
 * failure, even a crash between Linear storing an issue and us recording it,
 * looks the id up instead of creating a duplicate. The config switches to
 * Linear only after every step succeeded.
 *
 *   .ttt/local/migration-linear.toon   mapping and progress
 *
 * The steps live beside this file: mapping.ts (the mapping file and
 * createOnce), target.ts (the Linear team), plan.ts (entries and the printed
 * plan), phases.ts (the creates), switch.ts (the config switch).
 */
import fs from "node:fs/promises";
import type { LinearClient } from "@linear/sdk";
import type { Config, LocalConfig } from "../../utils.js";
import { sourceCapabilities } from "../adapters/registry.js";
import { withProcessLock } from "../file-lock.js";
import { listIssues, localBoardDir, readBoard } from "../local/store.js";
import type { LocalBoard, LocalIssue } from "../local/types.js";
import {
	asMigration,
	type MigrationMarker,
	markerPath,
	readMarker,
	removeMarker,
} from "../migration-marker.js";
import {
	type IssueEntry,
	lockPath,
	MigrateBusyError,
	MigrateError,
	type MigrationFile,
	mappingPath,
	readMapping,
	writeMapping,
} from "./mapping.js";
import {
	createIssues,
	createLabels,
	createRelations,
	linkParentsAndComments,
	type MigrationRun,
} from "./phases.js";
import { extendMapping, printPlan } from "./plan.js";
import { switchToLinear } from "./switch.js";
import { allowedEstimates, loadTarget, mapStates, mapUsers } from "./target.js";

export {
	MigrateBusyError,
	MigrateError,
	type MigrationFile,
	lockPath,
	mappingPath,
};

export interface MigrateOptions {
	client: LinearClient;
	config: Config;
	localConfig: LocalConfig;
	/** Linear team key, name, or id */
	team?: string;
	dryRun: boolean;
	log: (line: string) => void;
	configPath: string;
	localPath: string;
	cyclePath: string;
}

/**
 * A real run holds `.ttt/local/migration.lock` throughout: two runs that
 * both found no mapping would each create the whole board under their own
 * ids. It runs as the migration, whose writes the switch's marker lets
 * pass, and resumes the switch an earlier run left unfinished. A dry run
 * only reads.
 */
export async function migrateToLinear(options: MigrateOptions): Promise<void> {
	if (options.dryRun) {
		if (await readMarker()) {
			options.log(
				`An earlier run stopped while switching to Linear (${markerPath()}); 'ttt migrate --to linear' finishes it.`,
			);
			return;
		}
		return runMigration(options);
	}
	await fs.mkdir(localBoardDir(), { recursive: true });
	return withProcessLock(
		lockPath(),
		(holder) =>
			new MigrateBusyError(
				`Another ttt migrate is running (${lockPath()}: ${holder}). Wait for it to finish; if no migrate runs on this machine, remove the file.`,
			),
		() =>
			asMigration(async () => {
				const marker = await readMarker();
				return marker ? resumeSwitch(options, marker) : runMigration(options);
			}),
	);
}

/**
 * Finish the switch an earlier run began: from its marker, with no plan and
 * no create (every issue it moves exists in Linear). When config.toon
 * already names Linear, only the marker is left to remove.
 */
async function resumeSwitch(
	options: MigrateOptions,
	marker: MigrationMarker,
): Promise<void> {
	const mapping = await readMapping();
	if (!mapping) {
		throw new MigrateError(
			`${markerPath()} records a switch to Linear, but ${mappingPath()} is gone. Restore it from a backup to finish the migration.`,
		);
	}
	options.log(
		`Finishing the switch to Linear team ${marker.team} that an earlier run began at ${marker.marked_at}.`,
	);
	if (sourceCapabilities(options.config).localBoard) {
		const board = await readBoard();
		const target = await loadTarget(
			options.client,
			options.team,
			mapping.target.team_id,
		);
		const states = mapStates(board.statuses, target);
		const users = mapUsers(options.config, target);
		await switchToLinear(
			options,
			target,
			states,
			users.map,
			mapping,
			board,
			marker,
		);
	}
	await finishSwitch(mapping);
}

/** The switch is done: the journal says so, then the marker goes. */
async function finishSwitch(mapping: MigrationFile): Promise<void> {
	mapping.finished_at = new Date().toISOString();
	await writeMapping(mapping);
	await removeMarker();
}

async function runMigration(options: MigrateOptions): Promise<void> {
	const { client, config, log } = options;
	const board: LocalBoard = await readBoard();
	const issues = await listIssues();
	const previous = await readMapping();
	if (previous?.finished_at) {
		throw new MigrateError(
			`This board was already migrated to Linear team ${previous.target.team_key ?? previous.target.team_id} at ${previous.finished_at} (${mappingPath()}).`,
		);
	}
	const target = await loadTarget(
		client,
		options.team,
		previous?.target.team_id,
	);
	const states = mapStates(board.statuses, target);
	const users = mapUsers(config, target);
	const labelNames = [...new Set(issues.flatMap((i) => i.labels))];

	const mapping: MigrationFile = previous ?? {
		target: {
			team_id: target.team.id,
			team_name: target.team.name,
			team_key: target.team.key,
		},
		started_at: new Date().toISOString(),
		labels: [],
		issues: [],
		relations: [],
	};
	extendMapping(mapping, issues, labelNames, target);

	// An estimate the team does not take would fail the create: leave it out
	const allowed = allowedEstimates(target.team.estimation);
	const run: MigrationRun = {
		client,
		log,
		board,
		issues,
		target,
		states,
		users,
		labelNames,
		mapping,
		entryOf: (local) =>
			mapping.issues.find((e) => e.local === local) as IssueEntry,
		stale: (issue: LocalIssue, entry: IssueEntry | undefined) =>
			Boolean(
				entry?.created &&
					(!entry.updated_at || issue.updated_at > entry.updated_at),
			),
		estimateOf: (issue) =>
			issue.estimate !== undefined &&
			allowed &&
			!allowed.includes(issue.estimate)
				? undefined
				: issue.estimate,
		save: () => writeMapping(mapping),
	};

	const pending = await printPlan(run, users, options.dryRun);
	if (options.dryRun) {
		log("\nDry run: nothing was written to Linear or to .ttt.");
		return;
	}

	await run.save();
	await createLabels(run);
	await createIssues(run);
	await linkParentsAndComments(run);
	await createRelations(run, pending);

	// Issues added or edited on the board while this ran: Linear lacks them
	const now = await listIssues();
	const late = now.filter((i) => {
		const entry = mapping.issues.find((e) => e.local === i.identifier);
		return !entry?.created || run.stale(i, entry);
	});
	if (late.length > 0) {
		throw new MigrateError(
			`${late.map((i) => i.identifier).join(", ")} appeared or changed on the board during the run; rerun to carry them over.`,
		);
	}

	await switchToLinear(options, target, states, users.map, mapping, board);
	await finishSwitch(mapping);
}
