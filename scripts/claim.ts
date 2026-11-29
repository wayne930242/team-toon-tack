import { checkbox } from "@inquirer/prompts";
import {
	createAdapter,
	sourceCapabilities,
	sourceOf,
} from "./lib/adapters/index.js";
import { displayTaskFull, PRIORITY_LABELS } from "./lib/display.js";
import { getStatusTransitions } from "./lib/linear.js";
import { applyLocalStatus } from "./lib/local-status.js";
import {
	addClaimedTickets,
	type ClaimTarget,
	checkClaimTarget,
	stampFor,
	withdrawClaimedTickets,
} from "./lib/order/store.js";
import { sourceIssueToTask } from "./lib/remote-task.js";
import {
	type Outcome,
	resolveSourceTarget,
	type SourceTarget,
	writeSourceStatus,
} from "./lib/source-status.js";
import { mapRemoteToLocalStatus } from "./lib/status-helpers.js";
import {
	appActorUserEmails,
	type Config,
	type CycleData,
	findTaskByIssueId,
	getPrioritySortIndex,
	getSourceName,
	getSourceType,
	getUserEmails,
	type LocalConfig,
	loadConfig,
	loadCycleData,
	loadLocalConfig,
	putTasks,
	type Task,
	updateCycleData,
} from "./utils.js";

const NEXT_ALIASES = ["next", "下一個", "下一個工作"];
const NO_PENDING_MESSAGE = "✅ 沒有待處理的任務，所有工作已完成或進行中";

const HELP = `Usage: ttt claim [issue-id...] [options]

Claim ticket(s): move them to in-progress locally and on the remote source.
In remote mode claim reads each ticket at the source first and refuses one
another agent already moved on (in progress, in review, done); this narrows,
but cannot close, the window in which two machines both claim it. Then the
source moves first: a ticket it refuses stays as it was, and claim exits 1.
Alias: ttt work-on

Arguments:
  issue-id    One or more issue IDs (e.g., MP-624 MP-625)
              'next' claims the highest priority pending task
              'next <n>' claims the top <n> pending tasks
              (assigned to you; on a local board with none assigned to
              you, unassigned tasks in a Todo status, left unassigned)
              If omitted, shows interactive multi-select
              An ID missing from local data (e.g. a Backlog ticket outside
              the cycle) is fetched from the source, stored locally, and
              claimed like any other. One already in progress there is
              refused, unless the source assigns it to you: then it is
              stored as your own claim

Options:
  --dry-run            Pick tickets without changing status (preview only)
  --order <id|auto>    Also record the claimed tickets in a work order
                       (see 'ttt order --help'). 'auto' is the project's open
                       order; when the last one was sealed, a new order
                       <project>/<YYYY-MM-DD>-<next letter> is opened
  --project <name>     Project for '--order auto'
                       (default: the directory that holds .ttt)

Examples:
  ttt claim                     # Interactive multi-select
  ttt claim MP-624              # Claim one ticket
  ttt claim MP-624 MP-625       # Claim several tickets at once
  ttt claim next                # Claim highest priority pending task
  ttt claim next 3              # Claim top 3 pending tasks
  ttt claim --dry-run           # Preview without changes
  ttt claim MP-624 --order auto --project app   # Claim into the open work order`;

/** What `claim` decided to do with one requested ticket. */
interface ClaimOutcome {
	task: Task;
	action: "claim" | "already-in-progress" | "skip";
}

function pickTasks(
	outcomes: ClaimOutcome[],
	match: (action: ClaimOutcome["action"]) => boolean,
): Task[] {
	return outcomes.filter((o) => match(o.action)).map((o) => o.task);
}

/**
 * Pending tasks assigned to the current user, highest priority first. On a
 * local board, where no one hands tickets out, a user with none assigned
 * gets the unassigned ones in a Todo status instead.
 */
function getPendingTasks(
	data: CycleData,
	config: Config,
	localConfig: LocalConfig,
): Task[] {
	const userKeys = Array.isArray(localConfig.current_user)
		? localConfig.current_user
		: localConfig.current_user
			? [localConfig.current_user]
			: [];
	const currentUserEmails =
		userKeys.length === 0
			? appActorUserEmails(config).map((e) => e.toLowerCase())
			: userKeys
					.map((key) => {
						const user = config.users[key];
						return user && sourceOf(config).ownerIdentity(user)?.toLowerCase();
					})
					.filter((email): email is string => !!email);

	const byPriority = (tasks: Task[]) =>
		tasks.sort((a, b) => {
			const pa = getPrioritySortIndex(a.priority, config.priority_order);
			const pb = getPrioritySortIndex(b.priority, config.priority_order);
			return pa - pb;
		});
	const pending = data.tasks.filter((t) => t.localStatus === "pending");
	if (currentUserEmails.length === 0) return byPriority(pending); // No filter = all users
	const mine = pending.filter(
		(t) => t.assignee && currentUserEmails.includes(t.assignee.toLowerCase()),
	);
	if (mine.length > 0 || !sourceCapabilities(config).handsOutUnassigned) {
		return byPriority(mine);
	}
	const todo = getStatusTransitions(config).todo;
	const todoNames = Array.isArray(todo) ? todo : [todo];
	return byPriority(
		pending.filter((t) => !t.assignee && todoNames.includes(t.status)),
	);
}

async function selectInteractively(pendingTasks: Task[]): Promise<string[]> {
	if (pendingTasks.length === 0) {
		console.log(NO_PENDING_MESSAGE);
		process.exit(0);
	}

	const selected = await checkbox({
		message: "選擇要領的票 (空白鍵多選, Enter 確認):",
		choices: pendingTasks.map((task) => ({
			name: `${PRIORITY_LABELS[task.priority] || "⚪"} ${task.id}: ${task.title}`,
			value: task.id,
			description: task.labels.join(", "),
		})),
	});

	if (selected.length === 0) {
		console.log("已取消");
		process.exit(0);
	}
	return selected;
}

function selectNext(
	countArg: string | undefined,
	pendingTasks: Task[],
): string[] {
	const count = countArg ? Number.parseInt(countArg, 10) : 1;
	if (!Number.isInteger(count) || count < 1) {
		console.error(`Invalid count: ${countArg}`);
		process.exit(1);
	}
	if (pendingTasks.length === 0) {
		console.log(NO_PENDING_MESSAGE);
		process.exit(0);
	}
	const ids = pendingTasks.slice(0, count).map((t) => t.id);
	console.log(`Auto-selected: ${ids.join(", ")}`);
	return ids;
}

/**
 * Fetch a ticket that local data does not hold. Returns null when the source
 * is unreachable or has no such ticket; the caller aborts the batch.
 */
async function fetchRemoteTask(
	issueId: string,
	config: Config,
	localConfig: LocalConfig,
): Promise<Task | null> {
	try {
		const adapter = createAdapter(config);
		const issue = await adapter.searchIssue(issueId);
		if (!issue) return null;
		const task = sourceIssueToTask(issue, getSourceType(config));
		applyLocalStatus(
			task,
			"pull",
			mapRemoteToLocalStatus(
				task.status,
				getStatusTransitions(config),
				localConfig,
			),
		);
		// Closed states are named per team ("Canceled", "Duplicate", ...), so
		// the configured done name alone misses them; the state type does not.
		const teamId = config.teams[localConfig.team]?.id;
		if (task.localStatus === "pending" && teamId) {
			const statuses = await adapter.getStatuses(teamId);
			const type = statuses.find((s) => s.name === task.status)?.type;
			if (type === "completed" || type === "canceled") {
				applyLocalStatus(task, "pull", "completed");
			}
		}
		return task;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.error(`Could not look up ${issueId} remotely: ${message}`);
		return null;
	}
}

/**
 * Resolve the requested tickets, exiting if any ID is unknown both locally
 * and at the source. `fetched` holds the tickets that came from the source so
 * the caller can store them once it knows they will be claimed.
 */
async function resolveTasks(
	data: CycleData,
	issueIds: string[],
	config: Config,
	localConfig: LocalConfig,
): Promise<{ tasks: Task[]; fetched: Set<Task> }> {
	const tasks: Task[] = [];
	const fetched = new Set<Task>();
	const missing: string[] = [];

	// Two spellings of one ticket (123 and MP-123) name it once
	const add = (task: Task) => {
		if (!tasks.some((t) => t.id === task.id)) tasks.push(task);
	};
	for (const issueId of issueIds) {
		const local = findTaskByIssueId(data.tasks, issueId);
		if (local) {
			add(local);
			continue;
		}
		const remote = await fetchRemoteTask(issueId, config, localConfig);
		if (remote) {
			if (!tasks.some((t) => t.id === remote.id)) fetched.add(remote);
			add(remote);
		} else {
			missing.push(issueId);
		}
	}

	if (missing.length > 0) {
		console.error(
			`Issue ${missing.join(", ")} not found in local data or at the source (use the full ID, e.g. MP-123). No ticket claimed.`,
		);
		process.exit(1);
	}
	return { tasks, fetched };
}

function decide(task: Task): ClaimOutcome {
	switch (task.localStatus) {
		case "pending":
			return { task, action: "claim" };
		case "in-progress":
			console.log(`⚠️ 此任務 ${task.id} 已在進行中`);
			return { task, action: "already-in-progress" };
		case "completed":
			console.log(`⚠️ 此任務 ${task.id} 已完成`);
			return { task, action: "skip" };
		case "in-review":
			console.log(`⚠️ 此任務 ${task.id} 正在審核中`);
			return { task, action: "skip" };
		case "blocked":
			console.log(`⚠️ 此任務 ${task.id} 已被阻擋`);
			return { task, action: "skip" };
	}
}

/**
 * Push one ticket to the in-progress status at the source. One refused
 * ticket does not stop the batch; it stays as it was. Returns whether the
 * source took it.
 */
async function pushRemoteStatus(
	remote: SourceTarget,
	task: Task,
	statusName: string,
	sourceName: string,
): Promise<boolean> {
	const sourceId = task.sourceId ?? task.linearId;
	const moved: Outcome<void> = sourceId
		? await writeSourceStatus(remote, sourceId)
		: { ok: false, reason: "no source id" };
	if (!moved.ok) {
		console.error(`❌ ${sourceName}: ${task.id} 未更新 (${moved.reason})`);
		return false;
	}
	task.status = statusName;
	console.log(`${sourceName}: ${task.id} → ${statusName}`);
	return true;
}

/**
 * Read the ticket at the source before claiming it: one another agent
 * already moved on (in progress, in review, done, canceled) is refused,
 * whatever this machine's cycle.toon says. This narrows the window in which
 * two machines both claim a ticket; it cannot close it, since the source
 * offers no compare-and-set on status.
 */
async function stillFree(
	remote: SourceTarget,
	task: Task,
	config: Config,
	localConfig: LocalConfig,
	sourceName: string,
): Promise<boolean> {
	let status: string | undefined;
	try {
		status = (await remote.adapter.searchIssue(task.id))?.status;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.error(
			`❌ ${sourceName}: ${task.id} 未更新 (cannot read it: ${message})`,
		);
		return false;
	}
	if (status === undefined) {
		console.error(
			`❌ ${sourceName}: ${task.id} 未更新 (not found at the source)`,
		);
		return false;
	}
	const type = remote.statuses.find((s) => s.name === status)?.type;
	const moved =
		mapRemoteToLocalStatus(
			status,
			getStatusTransitions(config),
			localConfig,
		) !== "pending" ||
		type === "started" ||
		type === "completed" ||
		type === "canceled";
	if (moved) {
		console.error(
			`❌ ${sourceName}: ${task.id} is already ${status} at the source; not claimed. 'ttt sync ${task.id}' refreshes this machine's copy. (claim checks the source first: that narrows, but cannot close, the window in which two machines both claim a ticket.)`,
		);
		return false;
	}
	task.status = status;
	return true;
}

/**
 * Claim the tickets: at the source first in remote mode, then in
 * cycle.toon. A ticket the source refused is left as it was. Returns the
 * tickets claimed.
 */
async function applyClaims(
	toClaim: Task[],
	config: Config,
	localConfig: LocalConfig,
): Promise<Task[]> {
	const statusSource = localConfig.status_source || "remote";
	const sourceName = getSourceName(config);
	const transitions = getStatusTransitions(config);
	let remote: SourceTarget | null = null;
	if (statusSource === "remote") {
		const target = await resolveSourceTarget(
			config,
			localConfig,
			transitions.in_progress,
		);
		if (!target.ok) {
			console.error(
				`❌ ${sourceName}: cannot claim (${target.reason}). No ticket claimed.`,
			);
			return [];
		}
		remote = target.value;
	}

	const claimed: Task[] = [];
	for (const task of toClaim) {
		if (
			remote &&
			!(await stillFree(remote, task, config, localConfig, sourceName))
		) {
			continue;
		}
		if (
			remote &&
			!(await pushRemoteStatus(
				remote,
				task,
				transitions.in_progress,
				sourceName,
			))
		) {
			continue;
		}
		applyLocalStatus(task, "claim");
		claimed.push(task);
		console.log(`Local: ${task.id} → in-progress`);
	}

	if (claimed.length > 0) {
		await updateCycleData((current) => current && putTasks(current, claimed));
	}

	if (statusSource === "local") {
		console.log(
			`(${sourceName} status not updated - use 'sync --update' to push)`,
		);
	}
	return claimed;
}

async function resolveIssueIds(
	positional: string[],
	pendingTasks: Task[],
): Promise<string[]> {
	if (positional.length === 0) return selectInteractively(pendingTasks);
	if (NEXT_ALIASES.includes(positional[0])) {
		return selectNext(positional[1], pendingTasks);
	}
	return [...new Set(positional)];
}

interface ClaimArgs {
	positional: string[];
	dryRun: boolean;
	/** Work order to record the claimed tickets in */
	target?: ClaimTarget;
}

function parseClaimArgs(args: string[]): ClaimArgs {
	const positional: string[] = [];
	let dryRun = false;
	let order: string | undefined;
	let project: string | undefined;

	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--dry-run") {
			dryRun = true;
		} else if (arg === "--order" || arg === "--project") {
			const value = args[++i];
			if (!value || value.startsWith("-")) {
				throw new Error(`${arg} requires a value.`);
			}
			if (arg === "--order") order = value;
			else project = value;
		} else {
			positional.push(arg);
		}
	}

	if (project && !order) {
		throw new Error("--project is only used with --order.");
	}
	return {
		positional,
		dryRun,
		target: order ? { order, project } : undefined,
	};
}

async function claim() {
	const args = process.argv.slice(2);

	if (args.includes("--help") || args.includes("-h")) {
		console.log(HELP);
		process.exit(0);
	}

	const { positional, dryRun, target } = parseClaimArgs(args);

	const config = await loadConfig();
	const data = await loadCycleData();

	if (!data) {
		console.error("No cycle data found. Run /sync-linear first.");
		process.exit(1);
	}

	const localConfig = await loadLocalConfig();
	const pendingTasks = getPendingTasks(data, config, localConfig);

	const issueIds = await resolveIssueIds(positional, pendingTasks);

	// Availability Check — resolve the whole batch before mutating anything
	const resolved = await resolveTasks(data, issueIds, config, localConfig);
	const outcomes = resolved.tasks.map(decide);
	const toClaim = pickTasks(outcomes, (a) => a === "claim");
	const toDisplay = pickTasks(outcomes, (a) => a !== "skip");

	if (toDisplay.length === 0) {
		process.exit(0);
	}

	// A ticket this machine never had that is already in progress at the
	// source is someone else's claim (as stillFree refuses it), unless the
	// source assigns it to the current user: then it is this user's own
	// claim, stored as a re-claim. Refuse before any ticket changes.
	const fetchedInProgress = outcomes.filter(
		(o) => resolved.fetched.has(o.task) && o.action === "already-in-progress",
	);
	if (fetchedInProgress.length > 0) {
		const mine = new Set((await getUserEmails()).map((e) => e.toLowerCase()));
		const taken = fetchedInProgress.filter(
			({ task }) => !task.assignee || !mine.has(task.assignee.toLowerCase()),
		);
		if (taken.length > 0) {
			const sourceName = getSourceName(config);
			for (const { task } of taken) {
				console.error(
					`❌ ${sourceName}: ${task.id} is already ${task.status} at the source${task.assignee ? ` (assigned to ${task.assignee})` : ""} and not in this machine's cycle.toon; not claimed. 'ttt sync ${task.id}' refreshes this machine's copy. (claim checks the source first: that narrows, but cannot close, the window in which two machines both claim a ticket.)`,
				);
			}
			console.error("No ticket claimed.");
			process.exit(1);
		}
	}

	// Refuse before any ticket changes when the order cannot take them.
	const orderTicketIds = toDisplay.map((t) => t.id);
	const targetOrderId = target
		? await checkClaimTarget(target, orderTicketIds)
		: undefined;

	let refused: Task[] = [];
	// Fetched tickets are stored when they are claimed (applyClaims) or
	// already in progress, so a later `ttt done` finds them; a dry run, a
	// skipped ticket, or one the source refused leaves local data untouched.
	if (!dryRun) {
		const toStore = outcomes
			.filter(
				(o) =>
					resolved.fetched.has(o.task) && o.action === "already-in-progress",
			)
			.map((o) => o.task);
		// The order takes the tickets before the source moves: a seal that
		// lands meanwhile refuses this claim before anything is claimed, or
		// is itself refused because the tickets are in progress in the order
		const stamp = stampFor(localConfig);
		const joined = target
			? await addClaimedTickets(target, orderTicketIds, stamp)
			: undefined;
		if (joined) {
			const { order, added, created } = joined;
			console.log(
				`Order ${order.id}${created ? " (new)" : ""}: ${added.length > 0 ? `+ ${added.join(", ")}` : "no new tickets"} (${order.tickets.length} in the order)`,
			);
		}

		if (toStore.length > 0) {
			await updateCycleData((current) => current && putTasks(current, toStore));
		}
		const claimed =
			toClaim.length > 0 ? await applyClaims(toClaim, config, localConfig) : [];
		refused = toClaim.filter((t) => !claimed.includes(t));

		if (joined && refused.length > 0) {
			const priors = new Map(
				[...joined.priors].filter(([id]) => refused.some((t) => t.id === id)),
			);
			const withdrawn = await withdrawClaimedTickets(
				joined.order.id,
				priors,
				stamp,
			);
			if (withdrawn.length > 0) {
				console.error(
					`Order ${joined.order.id}: withdrew ${withdrawn.join(", ")} (not claimed)`,
				);
			}
		}
	} else if (target) {
		console.log(
			`Order ${targetOrderId ?? "(a new order)"} would take ${orderTicketIds.join(", ")}`,
		);
	}

	// Display task info
	const icon = dryRun ? "🔍" : "👷";
	for (const task of toDisplay.filter((t) => !refused.includes(t))) {
		displayTaskFull(task, icon);
	}

	if (dryRun) {
		console.log("(dry-run: no changes made)");
	} else if (refused.length > 0) {
		console.error(
			`Not claimed: ${refused.map((t) => t.id).join(", ")} (the source did not take the change; they are unchanged).`,
		);
		process.exitCode = 1;
	} else {
		console.log("Next: bun type-check && bun lint");
	}
}

claim().catch((error) => {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
});
