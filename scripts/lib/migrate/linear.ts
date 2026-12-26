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
 * A run writes its marker (lib/migration-marker.ts) before it reads
 * anything, then refuses while a command that writes holds a lease
 * (lib/command-lease.ts): from then on no such command starts, so none
 * reads the board's ids before the switch and writes after it.
 *
 *   <personal folder>/migration-linear.toon   mapping and progress
 *
 * The steps live beside this file: mapping.ts (the mapping file and
 * createOnce), target.ts (the Linear team), plan.ts (entries and the printed
 * plan), phases.ts (the creates), switch.ts (the config switch).
 */
import { rmSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import type { LinearClient } from "@linear/sdk";
import { bindOp, isRefusal } from "@weihung1017/work-store/rules";
import type { Config, LocalConfig } from "../../utils.js";
import { getSourceType } from "../../utils.js";
import { sourceCapabilities } from "../adapters/registry.js";
import { describeLease, leasesDir, liveLeases } from "../command-lease.js";
import { withProcessLock } from "../file-lock.js";
import { bindStore } from "../local/binding.js";
import {
	aliasIndex,
	boardStore,
	listIssues,
	readBoard,
} from "../local/store.js";
import type { LocalBoard, LocalIssue } from "../local/types.js";
import {
	asMigration,
	markerPath,
	readMarker,
	readMarkerSync,
	removeMarker,
	type SwitchPlan,
	writeMarker,
} from "../migration-marker.js";
import { getPaths } from "../paths.js";
import { ensurePersonalDir } from "../personal-paths.js";
import {
	type IssueEntry,
	lockPath,
	MigrateBusyError,
	MigrateError,
	type MigrationFile,
	mappingPath,
	migrationDir,
	readMapping,
	writeMapping,
} from "./mapping.js";
import {
	checkDestination,
	planFile,
	savePersonalPlan,
	verifiedPlan,
} from "./personal-plan.js";
import {
	createIssues,
	createLabels,
	createRelations,
	linkParentsAndComments,
	type MigrationRun,
} from "./phases.js";
import { extendMapping, printPlan } from "./plan.js";
import { applySwitch, planSwitch, SwitchRefusedError } from "./switch.js";
import { allowedEstimates, loadTarget, mapStates, mapUsers } from "./target.js";

export {
	MigrateBusyError,
	MigrateError,
	type MigrationFile,
	lockPath,
	mappingPath,
};

/** What a run reads once it may: the config, and a Linear connection. */
export interface MigrateSources {
	client: LinearClient;
	config: Config;
	localConfig: LocalConfig;
}

export interface MigrateRequest {
	/** Linear team key, name, or id */
	team?: string;
	dryRun: boolean;
	log: (line: string) => void;
	configPath: string;
	localPath: string;
	cyclePath: string;
	/**
	 * Read config.toon and local.toon and connect to Linear. Called only
	 * once the run's marker keeps writing commands out; a resume of a
	 * planned switch needs neither.
	 */
	open: () => Promise<MigrateSources>;
}

export type MigrateOptions = Omit<MigrateRequest, "open"> & MigrateSources;

/**
 * A real run holds `migration.lock` in the personal folder throughout: two runs that
 * both found no mapping would each create the whole board under their own
 * ids. Before it reads anything it writes its marker, then refuses while a
 * writing command runs; it removes the marker when it fails before its
 * switch is planned, or once the switch checks out. It runs as the
 * migration, whose writes the marker lets pass, and finishes the switch an
 * earlier run planned. A dry run only reads.
 */
export async function migrateToLinear(request: MigrateRequest): Promise<void> {
	if (request.dryRun) {
		const marker = await readMarker();
		if (marker) {
			request.log(
				`A migration to ${marker.to === "itsaplan" ? "It's a Plan" : "Linear"} is running or did not finish (${markerPath()}); if none runs, 'ttt migrate --to ${marker.to ?? "linear"}' finishes it.`,
			);
			return;
		}
		return runMigration(await openBoard(request));
	}
	ensurePersonalDir(migrationDir());
	return withProcessLock(
		lockPath(),
		(holder) =>
			new MigrateBusyError(
				`Another ttt migrate is running (${lockPath()}: ${holder}). Wait for it to finish; if no migrate runs on this machine, remove the file.`,
			),
		() => asMigration(() => runMarked(request)),
	);
}

/**
 * Interrupted (Ctrl+C, SIGTERM) before the plan is in the marker, nothing
 * of the switch was written: the marker goes, so writing commands run
 * again (R9C-F001). With a plan stored it stays, for the rerun to finish.
 */
async function withInterruptCleanup(run: () => Promise<void>): Promise<void> {
	const onSignal = (signal: NodeJS.Signals) => {
		if (!readMarkerSync()?.plan_id) rmSync(markerPath(), { force: true });
		process.exit(signal === "SIGINT" ? 130 : 143);
	};
	process.on("SIGINT", onSignal);
	process.on("SIGTERM", onSignal);
	try {
		await run();
	} finally {
		process.off("SIGINT", onSignal);
		process.off("SIGTERM", onSignal);
	}
}

async function runMarked(request: MigrateRequest): Promise<void> {
	return withInterruptCleanup(() => runMarkedRun(request));
}

async function runMarkedRun(request: MigrateRequest): Promise<void> {
	// The marker before anything is read: a writing command that starts
	// from here refuses, and one already running holds a lease, seen below.
	// One an earlier run left without a plan wrote nothing of the switch:
	// this run starts over under its own
	const earlier = await readMarker();
	// Another target's run owns the marker: never take its switch over
	if (earlier && earlier.to !== "linear") {
		throw new MigrateBusyError(
			`A migration to ${earlier.to} is running or did not finish (${markerPath()}); finish it with 'ttt migrate --to ${earlier.to}' first.`,
		);
	}
	const plan = verifiedPlan(earlier);
	if (!plan) {
		await writeMarker({
			to: "linear",
			marked_at: new Date().toISOString(),
			pid: process.pid,
			host: os.hostname(),
		});
	}
	const running = liveLeases(getPaths().baseDir);
	if (running.length > 0) {
		if (!plan) await removeMarker();
		throw new MigrateBusyError(
			`Commands that write are running: ${running.map(describeLease).join("; ")}. Rerun 'ttt migrate --to linear' once they finish (a lease whose command is gone is ignored; one from another machine stays in ${leasesDir(getPaths().baseDir)} until removed). ${
				plan
					? "The switch an earlier run began stays unfinished, so commands still refuse to write."
					: "Nothing was written."
			}`,
		);
	}
	if (plan) return resumeSwitch(request, plan);
	try {
		await runMigration(await openBoard(request));
	} catch (error) {
		// Its switch unplanned, or refused before its first write: nothing
		// of the switch was written, so writing commands may run again
		if (!(await readMarker())?.plan_id || error instanceof SwitchRefusedError) {
			await removeMarker();
		}
		throw error;
	}
}

/** The run's sources; the workspace must still be on the local board. */
async function openBoard(request: MigrateRequest): Promise<MigrateOptions> {
	const { open, ...rest } = request;
	const sources = await open();
	if (!sourceCapabilities(sources.config).localBoard) {
		throw new MigrateError(
			`This workspace's source is ${getSourceType(sources.config)}; migrate moves a local board. (A finished migration leaves ${mappingPath()}.)`,
		);
	}
	return { ...rest, ...sources };
}

/**
 * Finish the switch an earlier run planned, from the plan its marker holds:
 * no create, no Linear request, and nothing read from config.toon, which
 * the crash may have left either way.
 */
async function resumeSwitch(
	request: MigrateRequest,
	plan: SwitchPlan,
): Promise<void> {
	const mapping = await readMapping();
	if (!mapping) {
		throw new MigrateError(
			`${markerPath()} records a switch to Linear, but ${mappingPath()} is gone. Restore it from a backup to finish the migration.`,
			"not_found",
		);
	}
	request.log(
		`Finishing the switch to Linear team ${plan.team} that an earlier run planned at ${plan.planned_at}.`,
	);
	checkDestination(plan, mapping, request.team);
	await applySwitch(plan, request, false);
	await finishSwitch(mapping, request.log);
}

/**
 * The migrated records that are still live get bound to their Linear
 * issues (writer `sync`), with the store bound to the team and its key a
 * remote key, so sb sees them as the team's tickets. Done and canceled
 * records stay local-only: the store binds no ended record, and its sweep
 * archives them. A record bound already, or gone, is skipped, so a rerun
 * binds the rest.
 */
async function bindMigrated(
	mapping: MigrationFile,
	log: (line: string) => void,
): Promise<void> {
	const key = mapping.target.team_key;
	if (!key) return;
	const bs = boardStore();
	const records = await bs.records();
	const index = aliasIndex(records);
	const info = await bindStore(
		bs,
		{ binding: { source: "linear", targets: [key] }, remoteKeys: [key] },
		log,
	);
	for (const entry of mapping.issues) {
		if (!entry.created || !entry.identifier) continue;
		const uid = index.get(entry.local);
		const record = records.find((r) => r.uid === uid);
		if (!record || record.remote) continue;
		if (record.local.state === "done" || record.local.state === "dropped") {
			continue;
		}
		const remote = {
			source: "linear" as const,
			target: key,
			id: entry.identifier,
		};
		await bs.store.transact(record.uid, "sync", (r) => {
			const out = bindOp(r, remote, info, Date.now());
			if (isRefusal(out)) {
				log(`  ${entry.local} stays local-only: ${out.reason}`);
				return undefined;
			}
			return out;
		});
	}
}

/** The switch is done: the journal says so, then the marker goes. */
async function finishSwitch(
	mapping: MigrationFile,
	log: (line: string) => void,
): Promise<void> {
	await bindMigrated(mapping, log);
	mapping.finished_at = new Date().toISOString();
	await writeMapping(mapping);
	await removeMarker();
	await fs.rm(planFile(), { force: true });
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
			"conflict",
		);
	}

	// The plan into the marker before the switch's first write; the switch
	// then runs from the marker as it holds it, as a rerun would
	const plan = await planSwitch(
		options,
		target,
		states,
		users.map,
		mapping,
		board,
	);
	const marker = await readMarker();
	if (!marker) {
		throw new MigrateError(
			`${markerPath()} is gone; rerun to migrate.`,
			"conflict",
		);
	}
	checkDestination(plan, mapping);
	const plan_id = await savePersonalPlan(plan, config, options.localConfig);
	await writeMarker({ ...marker, plan_id });
	const stored = verifiedPlan(await readMarker());
	if (!stored) {
		throw new MigrateError(
			`${markerPath()} lost its plan; rerun to migrate.`,
			"conflict",
		);
	}
	await applySwitch(stored, options, true);
	await finishSwitch(mapping, options.log);
}
