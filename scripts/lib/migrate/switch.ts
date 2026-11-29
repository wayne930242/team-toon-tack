/**
 * The last step of a migration: config.toon, local.toon, cycle.toon, and the
 * work orders switch to the Linear team and its ids. The marker
 * (.ttt/migration.toon, see lib/migration-marker.ts) is written before the
 * first of these writes, so until config.toon names Linear no other command
 * writes tickets, work orders, or the board, and a rerun finishes the switch
 * from the marker's moves.
 */
import { encode } from "@toon-format/toon";
import { type Config, type StatusTransitions, withRetry } from "../../utils.js";
import { writeFileAtomic } from "../atomic-file.js";
import { buildConfig, buildLocalConfig } from "../config-builder.js";
import {
	TicketIdTakenError,
	type TicketWrite,
	writeTickets,
} from "../cycle-cache.js";
import type { LocalBoard } from "../local/types.js";
import {
	type MigrationMarker,
	removeMarker,
	writeMarker,
} from "../migration-marker.js";
import { renameTickets, stampFor } from "../order/store.js";
import type { MigrateOptions } from "./linear.js";
import type { MigrationFile } from "./mapping.js";
import type { LinearTarget } from "./target.js";

export async function switchToLinear(
	options: MigrateOptions,
	target: LinearTarget,
	states: Map<string, { id: string; name: string }>,
	userMap: Map<string, string>,
	mapping: MigrationFile,
	board: LocalBoard,
	/** The marker of an earlier run's switch, when this run resumes it */
	resumed?: MigrationMarker,
): Promise<void> {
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

	// The marker before any write of the switch: from here until config.toon
	// names Linear, other commands refuse to write, and a rerun resumes here
	const marker: MigrationMarker = resumed ?? {
		to: "linear",
		team: target.team.key,
		started_at: mapping.started_at,
		marked_at: new Date().toISOString(),
		tickets: mapping.issues.flatMap((e) =>
			e.identifier
				? [{ local: e.local, id: e.id, identifier: e.identifier }]
				: [],
		),
	};
	if (!resumed) await writeMarker(marker);
	const moveOf = (local: string | undefined) =>
		marker.tickets.find((m) => m.local === local);

	// cycle.toon first: same tasks under their Linear ids; estimates and
	// branches stay. A task already moved (a rerun after a crash) is left
	// alone. It goes through the one cycle.toon write, under its lock, so a
	// command running meanwhile keeps its change, and a ticket that would
	// take an id another ticket there holds refuses the write. A refusal
	// stops the switch before any work order or config file changes (A-F017).
	// No cycle.toon: nothing to move.
	await moveCycleTickets(Boolean(resumed), () =>
		writeTickets("migrate", (cycle) => {
			if (!cycle) return null;
			const tickets: TicketWrite<"migrate">[] = [];
			for (const task of cycle.tasks) {
				if (task.sourceType === "linear") continue;
				const move = moveOf(task.id);
				if (!move) continue;
				tickets.push({
					id: task.id,
					fields: {
						id: move.identifier,
						linearId: move.id,
						sourceId: move.id,
						sourceType: "linear",
						status: states.get(task.status)?.name ?? task.status,
						parentIssueId: task.parentIssueId
							? (moveOf(task.parentIssueId)?.identifier ?? task.parentIssueId)
							: undefined,
						relations: undefined,
						url: undefined,
					},
				});
			}
			return {
				cycle: {
					cycleId: cycle.cycleId,
					cycleName: `Migrated from local board ${board.team.key}`,
				},
				tickets,
			};
		}),
	);

	// Work orders next: once config.toon names Linear, `ttt order` looks
	// each ticket up there, where a local id may name another team's issue.
	// A rerun skips an order this migration already renamed
	const ids = new Map(marker.tickets.map((m) => [m.local, m.identifier]));
	const renamed = await renameTickets(
		ids,
		`ttt migrate moved the tickets to Linear (${marker.started_at})`,
		stampFor(localConfig),
	);
	if (renamed.length > 0) {
		options.log(`Work orders now naming the Linear ids: ${renamed.join(", ")}`);
	}

	// config.toon last: until it names Linear, a rerun can finish the switch
	await writeFileAtomic(options.localPath, encode(stripUndefined(nextLocal)));
	await writeFileAtomic(
		options.configPath,
		encode(stripUndefined(linearConfig)),
	);
	if (currentKeys.length === 0) {
		options.log(
			"No Linear user matched current_user: local.toon now tracks all users. Set it with 'ttt init' or by hand.",
		);
	}
}

/**
 * Run the cycle.toon move; a ticket that would take a taken id names what
 * to do. Nothing else of the switch has been written then, so the marker
 * this run wrote goes too (one an earlier run left stays: its work orders
 * may already hold the Linear ids), and the Linear issues created so far
 * stay on record in the mapping, so a rerun creates none of them again.
 */
async function moveCycleTickets(
	resumed: boolean,
	move: () => Promise<unknown>,
): Promise<void> {
	try {
		await move();
	} catch (error) {
		if (!(error instanceof TicketIdTakenError)) throw error;
		if (resumed) {
			throw new Error(
				`${error.message} The switch an earlier run began stays unfinished, so commands still refuse to write. Remove or rename that other ticket in cycle.toon, then rerun 'ttt migrate --to linear'.`,
			);
		}
		await removeMarker();
		throw new Error(
			`${error.message} The work orders, cycle.toon, and config.toon are unchanged, and the source is still the local board. Remove or rename that other ticket in cycle.toon, then rerun 'ttt migrate --to linear': the Linear issues created so far are reused.`,
		);
	}
}

function stripUndefined<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}
