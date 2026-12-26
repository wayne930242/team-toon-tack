/**
 * The last step of a migration: cycle.toon, the work orders, local.toon, and
 * config.toon switch to the Linear team and its ids.
 *
 * `planSwitch` computes every write from the config as it is before the
 * switch, and the run records the plan in its marker (.ttt/migration.toon,
 * see lib/migration-marker.ts) before the first write. `applySwitch` runs
 * the plan as the marker holds it, a rerun's the same way: each step skips
 * what an earlier run did, then is checked, so a crash anywhere leaves a
 * switch a rerun finishes, whatever config.toon names meanwhile (A-F019,
 * A-F020).
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { encode } from "@toon-format/toon";
import {
	type Config,
	type LocalConfig,
	type StatusTransitions,
	withRetry,
} from "../../utils.js";
import { writeFileAtomic } from "../atomic-file.js";
import { buildConfig, buildLocalConfig } from "../config-builder.js";
import {
	loadCycleData,
	TicketIdTakenError,
	type TicketWrite,
	writeTickets,
} from "../cycle-cache.js";
import type { LocalBoard } from "../local/types.js";
import type { SwitchPlan } from "../migration-marker.js";
import {
	ordersAwaitingRename,
	renameTickets,
	resolveActor,
} from "../order/store.js";
import { getPaths } from "../paths.js";
import {
	privateConfig,
	privateLocal,
	projectSettings,
	readProject,
	verifyPublishable,
} from "../project-settings.js";
import type { MigrateOptions } from "./linear.js";
import { MigrateError, type MigrationFile } from "./mapping.js";
import type { LinearTarget } from "./target.js";

/** What planSwitch reads: the config as it is before the switch. */
export type SwitchInput = Pick<
	MigrateOptions,
	"client" | "config" | "localConfig"
>;

/** Every write of the switch, from the config before it. Writes nothing. */
export async function planSwitch(
	options: SwitchInput,
	target: LinearTarget,
	states: Map<string, { id: string; name: string }>,
	userMap: Map<string, string>,
	mapping: MigrationFile,
	board: LocalBoard,
): Promise<SwitchPlan> {
	const { config, localConfig } = options;
	const labels = await withRetry(() =>
		options.client.issueLabels({
			filter: {
				or: [
					{ team: { id: { eq: target.team.id } } },
					{ team: { null: true } },
				],
			},
			first: 250,
		}),
	);
	const local = config.status_transitions;
	const mapName = (name: string | undefined) =>
		name ? (states.get(name)?.name ?? name) : undefined;
	const transitions: StatusTransitions = {
		todo: Array.isArray(local?.todo)
			? local.todo.map((n) => mapName(n) as string)
			: (mapName(local?.todo) ?? "Todo"),
		in_progress: mapName(local?.in_progress) ?? "In Progress",
		done: mapName(local?.done) ?? "Done",
	};
	if (local?.testing) transitions.testing = mapName(local.testing);
	if (local?.blocked) transitions.blocked = mapName(local.blocked);

	const linearConfig: Config = {
		source: { type: "linear" },
		...buildConfig(
			[target.team],
			target.users,
			labels.nodes.map((l) => ({ id: l.id, name: l.name, color: l.color })),
			target.states,
			transitions,
		),
	};
	const teamKey = Object.keys(linearConfig.teams)[0];
	// current_user names board users; the Linear users they matched replace
	// them, read from the board's config: the one config.toon holds now
	const currentKeys = (
		Array.isArray(localConfig.current_user)
			? localConfig.current_user
			: [localConfig.current_user]
	)
		.map((key) => config.users[key]?.id)
		.map((id) => (id ? userMap.get(id) : undefined))
		.map(
			(linearId) =>
				Object.entries(linearConfig.users).find(
					([, u]) => u.id === linearId,
				)?.[0],
		)
		.filter((key): key is string => Boolean(key));
	const nextLocal = buildLocalConfig(
		currentKeys.length === 1 ? currentKeys[0] : currentKeys,
		teamKey,
		undefined,
		undefined,
		localConfig.completion_mode,
		localConfig.labels,
		localConfig.exclude_labels,
		"remote",
		localConfig.linear_api_key_env,
	);

	return stripUndefined({
		team: target.team.key,
		started_at: mapping.started_at,
		planned_at: new Date().toISOString(),
		tickets: mapping.issues.flatMap((e) =>
			e.identifier
				? [{ local: e.local, id: e.id, identifier: e.identifier }]
				: [],
		),
		statuses: [...states].map(([name, state]) => ({
			local: name,
			linear: state.name,
		})),
		cycle_name: `Migrated from local board ${board.team.key}`,
		by: resolveActor(localConfig),
		config: linearConfig,
		local: nextLocal,
		no_current_user: currentKeys.length === 0 ? true : undefined,
	});
}

/**
 * Run the switch `plan` describes: cycle.toon, the work orders, local.toon,
 * then config.toon. Each step leaves alone what an earlier run of the plan
 * did, then is checked; a step that does not check out throws, and the
 * marker stays. `fresh`: nothing of the switch was written before this run,
 * so a cycle.toon refusal leaves the workspace as it was.
 */
export async function applySwitch(
	plan: SwitchPlan,
	paths: Pick<MigrateOptions, "configPath" | "localPath" | "log">,
	fresh: boolean,
): Promise<void> {
	const moveOf = (local: string | undefined) =>
		plan.tickets.find((m) => m.local === local);
	const linearName = new Map(plan.statuses.map((s) => [s.local, s.linear]));

	// cycle.toon first: same tasks under their Linear ids; estimates and
	// branches stay. A task already moved is left alone. It goes through the
	// one cycle.toon write, under its lock, and a ticket that would take an
	// id another ticket there holds refuses the write, before any work order
	// or config file changes (A-F017). No cycle.toon: nothing to move.
	const unmoved = <T extends { id: string; sourceType?: string }>(tasks: T[]) =>
		tasks.filter((t) => t.sourceType !== "linear" && moveOf(t.id));
	await moveCycleTickets(fresh, () =>
		writeTickets("migrate", (cycle) => {
			if (!cycle) return null;
			const waiting = unmoved(cycle.tasks);
			// Moved already (a rerun): left as it is
			if (waiting.length === 0 && cycle.cycleName === plan.cycle_name) {
				return null;
			}
			const tickets: TicketWrite<"migrate">[] = waiting.map((task) => {
				const move = moveOf(task.id) as NonNullable<ReturnType<typeof moveOf>>;
				return {
					id: task.id,
					fields: {
						id: move.identifier,
						linearId: move.id,
						sourceId: move.id,
						sourceType: "linear",
						status: linearName.get(task.status) ?? task.status,
						parentIssueId: task.parentIssueId
							? (moveOf(task.parentIssueId)?.identifier ?? task.parentIssueId)
							: undefined,
						relations: undefined,
						url: undefined,
					},
				};
			});
			return {
				cycle: { cycleId: cycle.cycleId, cycleName: plan.cycle_name },
				tickets,
			};
		}),
	);
	const left = unmoved((await loadCycleData())?.tasks ?? []);
	if (left.length > 0) {
		throw new MigrateError(
			`cycle.toon still holds ${left.map((t) => t.id).join(", ")} under the board's ids after the switch moved them; rerun to finish it.`,
			"conflict",
		);
	}

	// Work orders next: once config.toon names Linear, `ttt order` looks
	// each ticket up there, where a local id may name another team's issue.
	// An order this switch already renamed carries its note and is skipped
	const ids = new Map(plan.tickets.map((m) => [m.local, m.identifier]));
	const note = `ttt migrate moved the tickets to Linear (${plan.started_at})`;
	const renamed = await renameTickets(ids, note, {
		by: plan.by,
		at: new Date().toISOString(),
	});
	if (renamed.length > 0) {
		paths.log(`Work orders now naming the Linear ids: ${renamed.join(", ")}`);
	}
	const waiting = await ordersAwaitingRename(ids, note);
	if (waiting.length > 0) {
		throw new MigrateError(
			`Work orders ${waiting.join(", ")} still name the board's ids after the switch renamed them; rerun to finish it.`,
			"conflict",
		);
	}

	// config.toon last: until it names Linear, a rerun can finish the switch
	await writeSwitchedSettings(plan.config, plan.local, paths);
	if (plan.no_current_user) {
		paths.log(
			"No Linear user matched current_user: local.toon now tracks all users. Set it with 'ttt init' or by hand.",
		);
	}
}

/**
 * The switch's last step: local.toon, config.toon and, in a shared
 * project, project.toon name the new source. Each file is written only
 * when it does not hold its content yet, so a rerun finishes a crashed one.
 */
export async function writeSwitchedSettings(
	nextConfig: Config,
	nextLocal: LocalConfig,
	paths: Pick<MigrateOptions, "configPath" | "localPath">,
): Promise<void> {
	const workspace = getPaths();
	if (paths.configPath === path.join(workspace.personal, "config.toon")) {
		const project = readProject(workspace.projectPath);
		const { labels, ...config } = nextConfig;
		await writePlanned(path.join(workspace.baseDir, "cache.toon"), { labels });
		if (project) {
			const next = projectSettings(nextConfig, nextLocal);
			verifyPublishable(next, nextConfig, nextLocal);
			// Finishing a migration moves the project; it must not authorize credentials for the new destination.
			const { project_target: _, ...local } = privateLocal(nextLocal, next);
			await writePlanned(paths.localPath, local);
			await writePlanned(paths.configPath, privateConfig(config, next));
			await writePlanned(workspace.projectPath, next);
		} else {
			await writePlanned(paths.localPath, {
				...nextLocal,
				share_project: false,
			});
			await writePlanned(paths.configPath, config);
		}
	} else {
		await writePlanned(paths.localPath, nextLocal);
		await writePlanned(paths.configPath, nextConfig);
	}
}

/** Write `value` to `file` unless it holds it already; then check it does. */
async function writePlanned(file: string, value: unknown): Promise<void> {
	const content = encode(value);
	const current = await readFile(file, "utf8").catch(() => undefined);
	if (current === content) return;
	await writeFileAtomic(file, content, {
		privateFile: ["config.toon", "local.toon"].includes(path.basename(file)),
	});
	if ((await readFile(file, "utf8")) !== content) {
		throw new MigrateError(
			`${file} does not hold what the switch wrote; rerun to finish it.`,
			"conflict",
		);
	}
}

/**
 * Run the cycle.toon move; a ticket that would take a taken id names what
 * to do. On a fresh switch nothing else of it has been written then, so the
 * caller removes the marker, and the Linear issues created so far stay on
 * record in the mapping, so a rerun creates none of them again.
 */
async function moveCycleTickets(
	fresh: boolean,
	move: () => Promise<unknown>,
): Promise<void> {
	try {
		await move();
	} catch (error) {
		if (!(error instanceof TicketIdTakenError)) throw error;
		if (!fresh) {
			throw new MigrateError(
				`${error.message} The switch an earlier run began stays unfinished, so commands still refuse to write. Remove or rename that other ticket in cycle.toon, then rerun 'ttt migrate --to linear'.`,
			);
		}
		throw new SwitchRefusedError(
			`${error.message} The work orders, cycle.toon, and config.toon are unchanged, and the source is still the local board. Remove or rename that other ticket in cycle.toon, then rerun 'ttt migrate --to linear': the Linear issues created so far are reused.`,
		);
	}
}

/** A fresh switch refused before its first write: nothing of it was written. */
export class SwitchRefusedError extends MigrateError {}

function stripUndefined<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}
