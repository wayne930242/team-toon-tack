import {
	HELP,
	NEXT_ALIASES,
	parseClaimArgs,
	resolveIssueIds,
} from "./claim/args.js";
import {
	decide,
	getPendingTasks,
	pickTasks,
	resolveTasks,
} from "./claim/resolve.js";
import {
	applyClaims,
	connectSource,
	contested,
	failedCodes,
	readAtSource,
	storeClaims,
} from "./claim/source.js";
import { createAdapter } from "./lib/adapters/index.js";
import { type StandaloneSource, sourceOf } from "./lib/adapters/registry.js";
import { displayTaskFull } from "./lib/display.js";
import { ticketData } from "./lib/machine/data.js";
import {
	batchCode,
	exitAs,
	fail,
	markFailed,
	reportError,
	result,
} from "./lib/machine/index.js";
import {
	addClaimedTickets,
	checkClaimTarget,
	stampFor,
	withdrawClaimedTickets,
} from "./lib/order/store.js";
import { refuseWithout } from "./lib/source-writes.js";
import { resolveTicketInput, resolveTicketInputs } from "./lib/ticket-input.js";
import {
	assigneesOf,
	type Config,
	getSourceName,
	getUserIdentities,
	loadConfig,
	loadCycleData,
	loadLocalConfig,
	type Task,
} from "./utils.js";

/** A standalone repository has no local cycle or work order to claim into. */
async function claimStandalone(
	config: Config,
	standalone: StandaloneSource,
	{ positional, dryRun, target }: ReturnType<typeof parseClaimArgs>,
): Promise<void> {
	const name = getSourceName(config);
	if (target)
		fail("refused", `${name} standalone claim does not support --order.`);
	if (positional.length !== 1 || NEXT_ALIASES.includes(positional[0])) {
		fail(
			"usage",
			`${name} standalone claim needs exactly one explicit issue ID.`,
		);
	}
	const local = await loadLocalConfig();
	if (local.status_source !== undefined && local.status_source !== "remote") {
		fail("refused", `${name} standalone claim requires remote status_source.`);
	}
	const ticket = resolveTicketInput(config, positional[0]);
	const { login, id } = standalone.identityOf(config, local);
	const adapter = createAdapter(config);
	if (!adapter.claimIssue || !adapter.authenticateActor) {
		fail("internal", `${name} claim provider is unavailable.`);
	}
	if (dryRun) {
		await adapter.authenticateActor(login, id);
		const issue = await adapter.searchIssue(ticket);
		if (!issue) fail("not_found", `${ticket} not found at the source.`);
		console.log(`${ticket}: ${issue.status} (dry-run: no changes made)`);
		result({
			dryRun: true,
			ticket,
			status: issue.status,
			assignees: issue.assignees,
		});
		return;
	}
	const outcome = await adapter.claimIssue(
		{ id: ticket, sourceId: ticket },
		login,
		id,
	);
	if (outcome.kind === "refused")
		fail(outcome.errorCode ?? "refused", outcome.reason);
	if (outcome.kind === "contested")
		fail("conflict", `${ticket} claim contested by ${outcome.by}.`);
	console.log(`${ticket}: ${outcome.kind} at ${name}.`);
	result({
		dryRun: false,
		ticket,
		outcome: outcome.kind,
		assignees: outcome.assignees,
	});
}

async function claim() {
	const args = process.argv.slice(2);

	if (args.includes("--help") || args.includes("-h")) {
		console.log(HELP);
		process.exit(0);
	}

	const { positional, dryRun, target } = parseClaimArgs(args);

	const config = await loadConfig();
	refuseWithout(config, "claims", "ttt claim");
	const { standalone, explicitRemoteClaim } = sourceOf(config);
	if (standalone) {
		await claimStandalone(config, standalone, { positional, dryRun, target });
		return;
	}
	const localConfig = await loadLocalConfig();
	if (
		explicitRemoteClaim &&
		(target ||
			!positional.length ||
			NEXT_ALIASES.includes(positional[0]) ||
			localConfig.status_source !== "remote")
	)
		fail(
			"refused",
			`${getSourceName(config)} requires explicit ticket IDs in remote mode, without a work order.`,
		);
	const data = await loadCycleData();

	if (!data) fail("not_found", "No cycle data found. Run ttt sync first.");
	const pendingTasks = getPendingTasks(data, config, localConfig);

	const issueIds = resolveTicketInputs(
		config,
		await resolveIssueIds(positional, pendingTasks),
	);

	// Availability Check — resolve the whole batch before mutating anything
	const resolved = await resolveTasks(data, issueIds, config, localConfig);
	// In remote mode the source decides every ticket, read before anything
	// changes; in local mode only a ticket fetched from it is a source read
	const remote =
		(localConfig.status_source || "remote") === "remote"
			? await connectSource(config, localConfig)
			: null;
	const sourceRead = new Set<Task>(resolved.fetched);
	const tasks: Task[] = [];
	for (const task of resolved.tasks) {
		if (!remote || resolved.fetched.has(task)) {
			tasks.push(task);
			continue;
		}
		const view = await readAtSource(remote, task, config, localConfig);
		sourceRead.add(view);
		tasks.push(view);
	}
	const outcomes = tasks.map(decide);
	const toClaim = pickTasks(outcomes, (a) => a === "claim");
	const toDisplay = pickTasks(outcomes, (a) => a !== "skip");
	// One the source has in review, done, or canceled is not claimed: the
	// run reports it and exits 1, after claiming the others
	const movedOn = outcomes
		.filter((o) => sourceRead.has(o.task) && o.action === "skip")
		.map((o) => o.task);
	const reportMovedOn = () => {
		for (const task of movedOn) {
			console.error(
				`❌ ${getSourceName(config)}: ${task.id} is already ${task.status} at the source; not claimed. 'ttt sync ${task.id}' refreshes this machine's copy.`,
			);
		}
		if (movedOn.length > 0) {
			markFailed(
				"refused",
				`${movedOn.map((t) => t.id).join(", ")} moved on at the source; not claimed.`,
				{ movedOn: movedOn.map((t) => ({ id: t.id, status: t.status })) },
			);
		}
	};
	// What the run did, for --json: claimed, already in progress, skipped
	const report = (claimed: Task[], refused: Task[], order?: unknown) => ({
		dryRun,
		claimed: claimed.map(ticketData),
		alreadyInProgress: outcomes
			.filter((o) => o.action === "already-in-progress")
			.map((o) => o.task.id),
		skipped: outcomes
			.filter((o) => o.action === "skip")
			.map((o) => ({
				id: o.task.id,
				status: o.task.status,
				localStatus: o.task.localStatus,
			})),
		notClaimed: refused.map((t) => t.id),
		...(order ? { order } : {}),
	});

	if (toDisplay.length === 0) {
		result(report([], []));
		reportMovedOn();
		process.exit(process.exitCode ?? 0);
	}

	// Refuse before any ticket changes when the order cannot take them.
	const orderTicketIds = toDisplay.map((t) => t.id);
	const targetOrderId = target
		? await checkClaimTarget(target, orderTicketIds)
		: undefined;

	// A ticket in progress at the source is someone else's claim, unless the
	// source assigns it to the current user: then it is this user's own
	// claim, stored as a re-claim with nothing written to the source. Refuse
	// before any ticket changes.
	const inProgressAtSource = outcomes.filter(
		(o) => sourceRead.has(o.task) && o.action === "already-in-progress",
	);
	if (inProgressAtSource.length > 0) {
		const mine = new Set(
			getUserIdentities(config, localConfig).map((e) => e.toLowerCase()),
		);
		const taken = inProgressAtSource.filter(
			({ task }) => !assigneesOf(task).some((a) => mine.has(a.toLowerCase())),
		);
		if (taken.length > 0) {
			const sourceName = getSourceName(config);
			for (const { task } of taken) {
				console.error(
					`❌ ${sourceName}: ${task.id} is already ${task.status} at the source${task.assignee ? ` (assigned to ${task.assignee})` : " (unassigned)"}; not claimed. 'ttt sync ${task.id}' refreshes this machine's copy. (claim checks the source first: that narrows, but cannot close, the window in which two machines both claim a ticket.)`,
				);
			}
			exitAs("conflict", "No ticket claimed.", {
				taken: taken.map(({ task }) => ({
					id: task.id,
					status: task.status,
					assignee: task.assignee,
				})),
			});
		}
	}

	let refused: Task[] = [];
	let claimedNow: Task[] = [];
	let orderData: unknown;
	// Tickets read at the source are stored when they are claimed
	// (applyClaims) or re-claimed, so a later `ttt done` finds them; a dry
	// run, a skipped ticket, or one the source refused leaves local data
	// untouched.
	if (!dryRun) {
		const toStore = inProgressAtSource.map((o) => o.task);
		// The order takes the tickets before the source moves: a seal that
		// lands meanwhile refuses this claim before anything is claimed, or
		// is itself refused because the tickets are in progress in the order
		const stamp = stampFor(localConfig);
		const joined = target
			? await addClaimedTickets(target, orderTicketIds, stamp)
			: undefined;
		if (joined) {
			const { order, added, created } = joined;
			orderData = {
				id: order.id,
				created,
				added,
				tickets: order.tickets.length,
			};
			console.log(
				`Order ${order.id}${created ? " (new)" : ""}: ${added.length > 0 ? `+ ${added.join(", ")}` : "no new tickets"} (${order.tickets.length} in the order)`,
			);
		}

		const wasRead = (task: Task) => sourceRead.has(task);
		if (toStore.length > 0) await storeClaims(toStore, wasRead);
		const claimed =
			toClaim.length > 0
				? await applyClaims(toClaim, config, localConfig, remote, wasRead)
				: [];
		refused = toClaim.filter((t) => !claimed.includes(t));
		claimedNow = claimed;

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
				orderData = { ...(orderData as object), withdrawn };
				console.error(
					`Order ${joined.order.id}: withdrew ${withdrawn.join(", ")} (not claimed)`,
				);
			}
		}
	} else if (target) {
		orderData = { id: targetOrderId ?? null, wouldTake: orderTicketIds };
		console.log(
			`Order ${targetOrderId ?? "(a new order)"} would take ${orderTicketIds.join(", ")}`,
		);
	}

	// Display task info
	const icon = dryRun ? "🔍" : "👷";
	for (const task of toDisplay.filter((t) => !refused.includes(t))) {
		displayTaskFull(task, icon);
	}

	result(report(dryRun ? toClaim : claimedNow, refused, orderData));
	reportMovedOn();
	if (dryRun) {
		console.log("(dry-run: no changes made)");
	} else if (refused.length > 0) {
		const message = `Not claimed: ${refused.map((t) => t.id).join(", ")} (the source did not take the change; they are unchanged).`;
		console.error(message);
		// Another claimer took one meanwhile: a conflict, not a refusal
		// Each ticket keeps its code; the batch exits by the precedence
		const items = refused.map((t) => ({
			id: t.id,
			code: contested.has(t.id)
				? ("conflict" as const)
				: (failedCodes.get(t.id) ?? ("refused" as const)),
		}));
		markFailed(batchCode(items.map((item) => item.code)), message, {
			notClaimed: refused.map((t) => t.id),
			items,
		});
	} else if (movedOn.length === 0) {
		console.log("Next: bun type-check && bun lint");
	}
}

claim().catch(reportError);
