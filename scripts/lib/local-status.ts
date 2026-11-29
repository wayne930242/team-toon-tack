/**
 * The local status of a ticket in cycle.toon (`localStatus`), as one
 * registered flow: every change is an event looked up in TRANSITIONS and
 * applied by `applyLocalStatus`. Nothing else writes `localStatus`
 * (local-status.test.ts checks it), and docs/state-models/ticket/flow.mmd is
 * rendered from the table.
 *
 * Events:
 * - claim: `ttt claim` takes a pending ticket.
 * - review: `ttt order review` in local mode (the source is not written).
 * - rework: `ttt order rework` or `return` in local mode.
 * - complete: `ttt done`, or `ttt order close` in local mode.
 * - set: `ttt status --set <status>` names the status.
 * - advance, back: `ttt status --set +1` / `-1` step along STEPS.
 * - pull: a read of the source decides the status (sync, a source write
 *   recorded back, a ticket fetched into the cache). `resolvePull` is the
 *   rule for a ticket the cache already holds.
 */
import type { LocalConfig, StatusTransitions, Task } from "../utils.js";
import { mapRemoteToLocalStatus } from "./status-helpers.js";

export type LocalStatus = Task["localStatus"];

export const LOCAL_STATUSES: readonly LocalStatus[] = [
	"pending",
	"in-progress",
	"in-review",
	"completed",
	"blocked",
];

export const LOCAL_STATUS_EVENTS = [
	"claim",
	"review",
	"rework",
	"complete",
	"set",
	"advance",
	"back",
	"pull",
] as const;
export type LocalStatusEvent = (typeof LOCAL_STATUS_EVENTS)[number];

/** `to: "*"` takes the status the caller names (set, pull). */
export interface LocalStatusTransition {
	from: LocalStatus;
	event: LocalStatusEvent;
	to: LocalStatus | "*";
}

const ANY = LOCAL_STATUSES;
const each = (
	from: readonly LocalStatus[],
	event: LocalStatusEvent,
	to: LocalStatus | "*",
): LocalStatusTransition[] => from.map((f) => ({ from: f, event, to }));

/** One step forward (`advance`) and back (`back`) per status. */
export const STEPS: Record<
	LocalStatus,
	{ advance: LocalStatus; back: LocalStatus }
> = {
	pending: { advance: "in-progress", back: "pending" },
	"in-progress": { advance: "completed", back: "pending" },
	// The step list of `status --set` never held in-review: a step from it
	// lands on the list's first status
	"in-review": { advance: "pending", back: "pending" },
	completed: { advance: "blocked", back: "in-progress" },
	blocked: { advance: "blocked", back: "completed" },
};

export const TRANSITIONS: readonly LocalStatusTransition[] = [
	{ from: "pending", event: "claim", to: "in-progress" },
	// Local mode records what the order did; it reads no status first
	...each(ANY, "review", "in-review"),
	...each(ANY, "rework", "in-progress"),
	...each(ANY, "complete", "completed"),
	...each(ANY, "set", "*"),
	...ANY.map((from) => ({
		from,
		event: "advance" as const,
		to: STEPS[from].advance,
	})),
	...ANY.map((from) => ({
		from,
		event: "back" as const,
		to: STEPS[from].back,
	})),
	...each(ANY, "pull", "*"),
];

export class LocalStatusError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "LocalStatusError";
	}
}

/** The transition `event` takes from `from`, if it is registered. */
export function findTransition(
	from: LocalStatus,
	event: LocalStatusEvent,
): LocalStatusTransition | undefined {
	return TRANSITIONS.find((t) => t.from === from && t.event === event);
}

/**
 * Apply `event` to the ticket's local status. `to` names the status for
 * `set` and `pull`. An unregistered pair throws and changes nothing.
 * Returns the new status.
 */
export function applyLocalStatus(
	task: Pick<Task, "id" | "localStatus">,
	event: LocalStatusEvent,
	to?: LocalStatus,
): LocalStatus {
	const transition = findTransition(task.localStatus, event);
	if (!transition) {
		throw new LocalStatusError(
			`${task.id}: ${event} is not allowed from ${task.localStatus}.`,
		);
	}
	const next = transition.to === "*" ? to : transition.to;
	if (!next || !LOCAL_STATUSES.includes(next)) {
		throw new LocalStatusError(
			`${task.id}: ${event} needs a local status, got ${String(to)}.`,
		);
	}
	task.localStatus = next;
	return next;
}

/** `steps` steps of `advance` (positive) or `back` (negative) from `from`. */
export function stepLocalStatus(from: LocalStatus, steps: number): LocalStatus {
	let status = from;
	for (let i = 0; i < Math.abs(steps); i++) {
		status = STEPS[status][steps > 0 ? "advance" : "back"];
	}
	return status;
}

/** Apply `steps` advance (positive) or back (negative) events. */
export function applySteps(
	task: Pick<Task, "id" | "localStatus">,
	steps: number,
): LocalStatus {
	for (let i = 0; i < Math.abs(steps); i++) {
		applyLocalStatus(task, steps > 0 ? "advance" : "back");
	}
	return task.localStatus;
}

/**
 * The pull rule for a ticket the cache holds: keep optimistic local
 * progress for active tasks, but let explicit remote review, completed, or
 * blocked states override stale local state.
 */
export function resolvePull(
	existingLocalStatus: LocalStatus | undefined,
	remoteStatus: string,
	transitions: StatusTransitions,
	localConfig?: LocalConfig,
): LocalStatus {
	const remoteLocalStatus = mapRemoteToLocalStatus(
		remoteStatus,
		transitions,
		localConfig,
	);

	if (!existingLocalStatus) {
		return remoteLocalStatus;
	}

	if (
		remoteLocalStatus === "in-review" ||
		remoteLocalStatus === "completed" ||
		remoteLocalStatus === "blocked"
	) {
		return remoteLocalStatus;
	}

	// Remote already advanced past a stale local "pending" cache (e.g. another
	// checkout/session started the task first) — adopt it, otherwise the task
	// stays selectable by `work-on next` even though it's already claimed.
	if (
		remoteLocalStatus === "in-progress" &&
		existingLocalStatus === "pending"
	) {
		return remoteLocalStatus;
	}

	// "in-review" is never set by a local command (only by a prior sync), so
	// it can't be an unconfirmed optimistic write. If remote has since moved
	// off it (e.g. sent back to in-progress after failing review), that's an
	// explicit remote change — adopt it instead of leaving the task stuck
	// showing "in-review" forever.
	if (existingLocalStatus === "in-review") {
		return remoteLocalStatus;
	}

	return existingLocalStatus;
}

/**
 * A fresh copy of a ticket read from the source takes the cache's local
 * status, so it reads like the cached one. Not a transition: the cached
 * ticket's status does not change.
 */
export function carryLocalStatus(
	task: Pick<Task, "localStatus">,
	cached: Pick<Task, "localStatus">,
): void {
	task.localStatus = cached.localStatus;
}

/** The table as a Mermaid state chart (docs/state-models/ticket/flow.mmd). */
export function renderLocalStatusChart(): string {
	const lines = [
		"%% Rendered from TRANSITIONS in scripts/lib/local-status.ts; local-status.test.ts checks it.",
		"stateDiagram-v2",
		"  direction LR",
	];
	const id = (s: LocalStatus) => s.replace("-", "_");
	for (const status of LOCAL_STATUSES) {
		lines.push(`  state "${status}" as ${id(status)}`);
	}
	lines.push("  [*] --> pending: pull (new ticket)");
	const edges = new Map<string, string[]>();
	for (const t of TRANSITIONS) {
		if (t.to === "*") continue;
		const key = `${id(t.from)} --> ${id(t.to)}`;
		edges.set(key, [...(edges.get(key) ?? []), t.event]);
	}
	for (const [edge, events] of edges) {
		lines.push(`  ${edge}: ${events.join(", ")}`);
	}
	const anyEvents = [
		...new Set(TRANSITIONS.filter((t) => t.to === "*").map((t) => t.event)),
	];
	lines.push("  note right of pending");
	lines.push(`    ${anyEvents.join(", ")}: any status to the one named`);
	lines.push("  end note");
	return `${lines.join("\n")}\n`;
}
