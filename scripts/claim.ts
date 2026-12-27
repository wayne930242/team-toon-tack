import { HELP, parseClaimArgs, resolveIssueIds } from "./claim/args.js";
import { localPendingTasks } from "./claim/local.js";
import {
	decide,
	getPendingTasks,
	pickTasks,
	resolveTasks,
} from "./claim/resolve.js";
import {
	applyClaims,
	boardOf,
	connectSource,
	contested,
	createdAt,
	failedCodes,
	needsAssignment,
	readAtSource,
	storeClaims,
} from "./claim/source.js";
import { sourceCapabilities } from "./lib/adapters/index.js";
import { recordClaims, taskFacts } from "./lib/bound/commands.js";
import { claimUser } from "./lib/claim-assignment.js";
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
import { resolveTicketInputs } from "./lib/ticket-input.js";
import {
	assigneesOf,
	getCurrentUserKeys,
	getSourceName,
	getUserIdentities,
	loadConfig,
	loadCycleData,
	loadLocalConfig,
	type Task,
} from "./utils.js";

async function claim() {
	const args = process.argv.slice(2);

	if (args.includes("--help") || args.includes("-h")) {
		console.log(HELP);
		process.exit(0);
	}

	const { positional, dryRun, target } = parseClaimArgs(args);

	const config = await loadConfig();
	refuseWithout(config, "claims", "ttt claim");
	const data = await loadCycleData();

	if (!data) fail("not_found", "No cycle data found. Run ttt sync first.");

	const localConfig = await loadLocalConfig();
	const pendingTasks = sourceCapabilities(config).localBoard
		? await localPendingTasks(data, config, localConfig)
		: getPendingTasks(data, config, localConfig);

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
	let reclaimed = false;
	// What the run did, for --json: claimed, already in progress, skipped
	const report = (claimed: Task[], refused: Task[], order?: unknown) => ({
		dryRun,
		claimed: claimed.map(ticketData),
		...(reclaimed ? { reclaimed } : {}),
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
		const memberIds = getCurrentUserKeys(localConfig).map(
			(key) => config.users[key]?.id,
		);
		const taken = inProgressAtSource.filter(({ task }) =>
			task.trelloMemberIds
				? !task.trelloMemberIds.some((id) => memberIds.includes(id))
				: !assigneesOf(task).some((a) => mine.has(a.toLowerCase())),
		);
		if (taken.length > 0) {
			const sourceName = getSourceName(config);
			const repairs: string[] = [];
			for (const { task } of taken) {
				const owner = task.assignee ?? task.trelloMemberIds?.[0];
				console.error(
					`❌ ${sourceName}: ${task.id} is already ${task.status} at the source${owner ? ` (assigned to ${owner})` : " (unassigned)"}; not claimed. 'ttt sync ${task.id}' refreshes this machine's copy. (claim checks the source first: that narrows, but cannot close, the window in which two machines both claim a ticket.)`,
				);
				if (needsAssignment(remote, task)) {
					const action = task.trelloMemberIds
						? `join the card ${task.id} in Trello`
						: `ttt assign ${task.id} -a ${claimUser(config, localConfig).key ?? "<your-user-key>"}`;
					const repair = `If it is yours: ${action}, then claim again.`;
					console.error(repair);
					repairs.push(repair);
				}
			}
			exitAs("conflict", ["No ticket claimed.", ...repairs].join(" "), {
				taken: taken.map(({ task }) => ({
					id: task.id,
					status: task.status,
					assignee: task.assignee,
				})),
			});
		}
	}

	if (
		!dryRun &&
		toClaim.some((task) => needsAssignment(remote, task)) &&
		!claimUser(config, localConfig).id
	) {
		fail(
			"refused",
			"Cannot claim an unassigned ticket: set current_user to a user with a source id. No ticket claimed.",
		);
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
		if (toStore.length > 0) {
			await storeClaims(toStore, wasRead);
			reclaimed = true;
			for (const task of toStore)
				console.log(
					`${task.id} is already yours at the source; re-claimed without a new write.`,
				);
		}
		const claimed =
			toClaim.length > 0
				? await applyClaims(toClaim, config, localConfig, remote, wasRead)
				: [];
		refused = toClaim.filter((t) => !claimed.includes(t));
		claimedNow = claimed;
		// The work store records the user's claim (work-store spec §9 row 4)
		await recordClaims(
			config,
			localConfig,
			[...toStore, ...claimed].map((t) =>
				taskFacts(t, config, localConfig, {
					...(createdAt.has(t.id) ? { created: createdAt.get(t.id) } : {}),
					...(boardOf.has(t.id) ? { board: boardOf.get(t.id) } : {}),
				}),
			),
		);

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
		const message = `Not claimed: ${refused.map((t) => t.id).join(", ")} (could not confirm the claim; check the source before retrying).`;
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
