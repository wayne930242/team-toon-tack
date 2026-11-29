/**
 * `ttt sync` on Trello: push (--update), fetch the board's cards, convert,
 * merge, save.
 */
import {
	type Attachment,
	type Comment,
	type Config,
	getUserEmails,
	type LocalConfig,
	loadCycleData,
	type Task,
} from "../../utils.js";
import { createAdapter } from "../adapters/index.js";
import {
	clearAllOutput,
	clearIssueImages,
	downloadTrelloFile,
	ensureOutputDir,
} from "../files.js";
import { MAX_FETCHED_ISSUES } from "../linear.js";
import { getSyncStatuses, mapRemoteToLocalStatus } from "../status-helpers.js";
import { downloadEmbeddedImages } from "./images.js";
import { isLocalWork, type SyncOptions } from "./linear.js";
import { recordPushedReviews, type SourceRead, saveSynced } from "./merge.js";
import {
	announcePush,
	awaitsPush,
	cachedAwaitsPush,
	type PushResult,
	pushLocalStatuses,
	reportPushFailures,
	updateTarget,
} from "./push.js";

export async function syncTrello(
	config: Config,
	localConfig: LocalConfig,
	options: SyncOptions,
) {
	const { shouldUpdate, syncAll, singleIssueId, outputPath } = options;
	const trelloCredentials = {
		apiKey: config.source?.trello?.apiKey ?? process.env.TRELLO_API_KEY,
		token: config.source?.trello?.token ?? process.env.TRELLO_TOKEN,
	};
	const downloadTrelloAttachment = (
		url: string,
		issueId: string,
		attachmentId: string,
		outputDir: string,
	) =>
		downloadTrelloFile(
			url,
			issueId,
			attachmentId,
			outputDir,
			trelloCredentials,
		);

	// Create adapter
	const adapter = createAdapter(config);

	// Validate connection
	const isConnected = await adapter.validateConnection();
	if (!isConnected) {
		console.error("Error: Failed to connect to Trello.");
		console.error(
			"Check your TRELLO_API_KEY and TRELLO_TOKEN environment variables.",
		);
		process.exit(1);
	}

	// Ensure output directory exists
	await ensureOutputDir(outputPath);

	// Clear previous output for full sync (not single-issue)
	if (!singleIssueId) {
		await clearAllOutput(outputPath);
	}

	// Build excluded labels set
	const excludedLabels = new Set(localConfig.exclude_labels ?? []);

	// Get team (board) ID
	const teamId = config.teams[localConfig.team]?.id;
	if (!teamId) {
		console.error(`Error: Team "${localConfig.team}" not found in config.`);
		process.exit(1);
	}

	// Get status transitions
	const statusTransitions = config.status_transitions || {
		todo: "Todo",
		in_progress: "In Progress",
		done: "Done",
	};
	const syncStatuses = getSyncStatuses(statusTransitions);
	const pullMode = localConfig.status_source === "local" ? "local" : "remote";

	// Load existing data
	const existingData = await loadCycleData();

	// A single-card sync looks the card up before anything is pushed: one
	// the board lacks, or a failed lookup, exits 1 and changes nothing
	let singleIssue: Awaited<ReturnType<typeof adapter.searchIssue>> = null;
	if (singleIssueId) {
		console.log(`Fetching card ${singleIssueId}...`);
		// A lookup that fails throws: the sync exits 1 and changes nothing
		singleIssue = await adapter.searchIssue(singleIssueId);
		if (!singleIssue) {
			console.error(`Card ${singleIssueId} not found.`);
			process.exit(1);
		}
	}

	// Phase 1: Push local status changes if --update (in a single-card
	// sync, that card's only)
	let pushed: PushResult | undefined;
	if (shouldUpdate && existingData) {
		const toPush = singleIssue
			? existingData.tasks.filter(
					(t) =>
						t.id === singleIssue.id ||
						(t.sourceId ?? t.linearId) === singleIssue.sourceId,
				)
			: existingData.tasks;
		announcePush("Trello");
		// Statuses are lists; their ids come from the board
		const statuses = await adapter.getStatuses(teamId);
		const statusIdMap = new Map(statuses.map((s) => [s.name, s.id]));
		pushed = await pushLocalStatuses(toPush, {
			sourceName: "Trello",
			// A single-card sync read the card in its lookup
			read: async (task) => {
				const card =
					singleIssue ??
					(await adapter.getIssue(task.sourceId ?? task.linearId));
				return (
					card && {
						status: card.status,
						closed: card.status === statusTransitions.done,
					}
				);
			},
			targetFor: (task) => updateTarget(task, statusTransitions, localConfig),
			statusId: (name) => statusIdMap.get(name),
			write: (task, statusId) =>
				adapter.updateIssueStatus(task.sourceId ?? task.linearId, statusId),
		});
	}

	// A failure past the push still records the reviews it moved (F009)
	try {
		// Phase 2: Fetch issues
		const statusDesc = syncAll
			? "all statuses"
			: `${syncStatuses.join("/")} status`;
		const filterLabels = localConfig.labels;
		const userEmails = await getUserEmails();
		const labelDesc =
			filterLabels && filterLabels.length > 0
				? ` with labels: ${filterLabels.join(", ")}`
				: "";
		const assigneeDesc =
			userEmails.length > 0 ? ` assigned to ${userEmails.join(", ")}` : "";
		console.log(`Fetching cards (${statusDesc})${assigneeDesc}${labelDesc}...`);

		let issues: Awaited<ReturnType<typeof adapter.getIssues>>;
		// Local work the lookup could not read: kept as it was
		const keptAsIs: Task[] = [];
		if (singleIssue) {
			// A card the push just moved is read again for its new list
			const moved = pushed && pushed.pushed > 0;
			issues = [
				(moved ? await adapter.getIssue(singleIssue.sourceId) : null) ??
					singleIssue,
			];
		} else {
			issues = await adapter.getIssues({
				teamId,
				statusNames: syncAll ? undefined : syncStatuses,
				labelNames: filterLabels,
				assigneeEmails: userEmails.length > 0 ? userEmails : undefined,
				excludeLabels: localConfig.exclude_labels,
				limit: MAX_FETCHED_ISSUES,
			});
			// Local work that left the filter (sent to review), or a card whose
			// local status waits for a push, stays while the card is open
			const have = new Set(issues.map((i) => i.id));
			for (const task of existingData?.tasks ?? []) {
				const keep =
					isLocalWork(task) ||
					awaitsPush(task, statusTransitions, localConfig, pushed?.failed);
				if (have.has(task.id) || !keep) continue;
				try {
					const card = await adapter.getIssue(task.sourceId ?? task.linearId);
					if (card && card.status !== statusTransitions.done) issues.push(card);
				} catch (error) {
					const message =
						error instanceof Error ? error.message : String(error);
					console.warn(
						`\nWarning: could not read ${task.id} (${message}); kept as it was.`,
					);
					keptAsIs.push(task);
				}
			}
		}

		if (issues.length === 0) {
			console.log(`No cards found${labelDesc}.`);
		} else {
			console.log(`Found ${issues.length} cards. Processing...`);
		}

		// Phase 3: Convert to tasks
		const mayAwaitPush = cachedAwaitsPush(
			existingData,
			statusTransitions,
			localConfig,
			pushed?.failed,
		);
		const reads: SourceRead[] = [];
		let processedCount = 0;
		const totalIssues = issues.length;

		for (const issue of issues) {
			processedCount++;
			process.stdout.write(
				`\r  Processing ${processedCount}/${totalIssues}...`,
			);

			// A card an excluded label hides is read only when its cached copy
			// waits for a push; the merge decides whether it stays
			const hidden = issue.labels.some((name) => excludedLabels.has(name));
			if (hidden && !mayAwaitPush(issue.id)) continue;

			// Fetch full issue details (comments, attachments) per card
			const fullIssue = await adapter.getIssue(issue.sourceId);
			const comments: Comment[] =
				fullIssue?.comments?.map((c) => ({
					id: c.id,
					body: c.body,
					createdAt: c.createdAt,
					user: c.user,
				})) ?? [];
			const attachments: Attachment[] =
				fullIssue?.attachments?.map((a) => ({
					id: a.id,
					title: a.title,
					url: a.url,
					sourceType: a.sourceType,
				})) ?? [];

			await clearIssueImages(outputPath, issue.id);

			for (const attachment of attachments) {
				const localPath = await downloadTrelloAttachment(
					attachment.url,
					issue.id,
					attachment.id,
					outputPath,
				);
				if (localPath) {
					attachment.localPath = localPath;
				}
			}

			await downloadEmbeddedImages(
				[
					fullIssue?.description ?? issue.description,
					...comments
						.map((comment) => comment.body)
						.filter((body): body is string => Boolean(body)),
				],
				issue.id,
				attachments,
				outputPath,
				downloadTrelloAttachment,
				"Trello",
				"trello",
			);

			// What the board says; the merge decides the local fields
			reads.push({
				closed: issue.status === statusTransitions.done,
				hidden,
				task: {
					id: issue.id,
					linearId: issue.sourceId, // For backwards compatibility
					sourceId: issue.sourceId,
					sourceType: "trello",
					title: issue.title,
					status: issue.status,
					localStatus: mapRemoteToLocalStatus(
						issue.status,
						statusTransitions,
						localConfig,
					),
					assignee: issue.assigneeEmail,
					priority: issue.priority,
					labels: issue.labels,
					description: issue.description,
					parentIssueId: issue.parentIssueId,
					url: issue.url,
					attachments: attachments.length > 0 ? attachments : undefined,
					comments: comments.length > 0 ? comments : undefined,
				},
			});
		}

		// Trello has no cycle: the board stands in for it
		const boardName = config.teams[localConfig.team]?.name ?? "Board";
		await saveSynced(
			{ cycleId: teamId, cycleName: boardName },
			{
				base: existingData,
				reads,
				keepAsIs: new Set(keptAsIs.map((t) => t.id)),
				singleIssueId,
				pushed,
				priorityOrder: config.priority_order,
				ctx: { mode: pullMode, transitions: statusTransitions, localConfig },
			},
		);

		if (singleIssueId) {
			console.log(`\n✅ Synced card ${singleIssueId}.`);
		} else {
			console.log(
				`\n✅ Synced ${reads.length + keptAsIs.length} cards from ${boardName}.`,
			);
		}
	} catch (error) {
		await recordPushedReviews(existingData, pushed);
		throw error;
	}
	reportPushFailures(pushed, "Trello");
}
