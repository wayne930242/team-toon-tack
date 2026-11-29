import {
	type CreatorFilter,
	createAdapter,
	type SourceStatus,
	sourceCapabilities,
	sourceOf,
} from "./lib/adapters/index.js";
import {
	displayTaskFull,
	getStatusIcon,
	PRIORITY_LABELS,
} from "./lib/display.js";
import { carryLocalStatus } from "./lib/local-status.js";
import { assigneeFields, sourceIssueToTask } from "./lib/remote-task.js";
import { getStatusTransitions, getSyncStatuses } from "./lib/status-helpers.js";
import { resolveTicketInput } from "./lib/ticket-input.js";
import {
	assigneesOf,
	findTaskByIssueId,
	getSourceName,
	getSourceType,
	getUserIdentities,
	loadConfig,
	loadCycleData,
	loadLocalConfig,
	type Task,
} from "./utils.js";

interface SearchFilters {
	label?: string;
	status?: string;
	assignee?: string;
	priority?: number;
	creator?: string;
	anyCycle?: boolean;
}

function taskToMarkdown(task: Task, includeLocal = true): string {
	const lines: string[] = [];
	const priority = PRIORITY_LABELS[task.priority] || "None";

	lines.push(`## ${task.id}: ${task.title}`);
	lines.push("");
	lines.push(
		`- **Status**: ${task.status}${includeLocal ? ` (Local: ${task.localStatus})` : ""}`,
	);
	lines.push(`- **Priority**: ${priority}`);
	lines.push(
		`- **Labels**: ${task.labels.length > 0 ? task.labels.join(", ") : "-"}`,
	);
	lines.push(`- **Assignee**: ${task.assignee || "Unassigned"}`);
	if (task.estimate) {
		const note = task.estimate.note ? ` (${task.estimate.note})` : "";
		lines.push(`- **Estimate**: ${task.estimate.hours}h${note}`);
	}
	if (task.url) lines.push(`- **URL**: ${task.url}`);
	if (task.parentIssueId) lines.push(`- **Parent**: ${task.parentIssueId}`);

	if (task.description) {
		lines.push("");
		lines.push("### Description");
		lines.push("");
		lines.push(task.description);
	}

	if (task.attachments && task.attachments.length > 0) {
		lines.push("");
		lines.push("### Attachments");
		lines.push("");
		for (const att of task.attachments) {
			const path = att.localPath || att.url;
			lines.push(`- ${att.title}: ${path}`);
		}
	}

	if (task.comments && task.comments.length > 0) {
		lines.push("");
		lines.push("### Comments");
		for (const comment of task.comments) {
			const date = new Date(comment.createdAt).toLocaleDateString();
			lines.push("");
			lines.push(`**${comment.user || "Unknown"}** - ${date}`);
			lines.push("");
			lines.push(comment.body);
		}
	}

	return lines.join("\n");
}

function tasksToMarkdownList(tasks: Task[]): string {
	if (tasks.length === 0) {
		return "No issues found.";
	}

	const lines: string[] = [];
	lines.push(`# Issues (${tasks.length})`);
	lines.push("");

	for (const task of tasks) {
		const icon = getStatusIcon(task.localStatus);
		const priority = PRIORITY_LABELS[task.priority] || "None";
		const assignee = task.assignee ? task.assignee.split("@")[0] : "unassigned";

		lines.push(`## ${icon} ${task.id}: ${task.title}`);
		lines.push("");
		lines.push(`| Field | Value |`);
		lines.push(`|-------|-------|`);
		lines.push(`| Status | ${task.status} |`);
		lines.push(`| Priority | ${priority} |`);
		lines.push(`| Assignee | ${assignee} |`);
		if (task.estimate) {
			const note = task.estimate.note ? ` (${task.estimate.note})` : "";
			lines.push(`| Estimate | ${task.estimate.hours}h${note} |`);
		}
		lines.push(
			`| Labels | ${task.labels.length > 0 ? task.labels.join(", ") : "-"} |`,
		);
		if (task.url) lines.push(`| URL | ${task.url} |`);
		lines.push("");
	}

	return lines.join("\n");
}

function displayTaskList(tasks: Task[]): void {
	if (tasks.length === 0) {
		console.log("No issues found.");
		return;
	}

	console.log(`\nFound ${tasks.length} issue(s):\n`);
	console.log("─".repeat(80));

	for (const task of tasks) {
		const icon = getStatusIcon(task.localStatus);
		const priority = PRIORITY_LABELS[task.priority] || "⚪ None";
		const assignee = task.assignee ? task.assignee.split("@")[0] : "unassigned";
		const labels = task.labels.length > 0 ? task.labels.join(", ") : "-";
		const estimate = task.estimate
			? ` | Estimate: ${task.estimate.hours}h`
			: "";

		console.log(`${icon} ${task.id}: ${task.title}`);
		console.log(
			`   Status: ${task.status} | Priority: ${priority} | Assignee: ${assignee}${estimate}`,
		);
		console.log(`   Labels: ${labels}`);
		console.log("─".repeat(80));
	}
}

async function fetchIssueFromRemote(issueId: string): Promise<Task | null> {
	const config = await loadConfig();
	const adapter = createAdapter(config);
	const sourceType = getSourceType(config);
	const me = getUserIdentities(config, await loadLocalConfig());

	const issue = await adapter.searchIssue(issueId);
	if (!issue) {
		return null;
	}

	return sourceIssueToTask(issue, sourceType, me);
}

/**
 * How `--user` narrows a search. The default scope is the configured
 * `current_user` — the same set `ttt sync` writes into the local cache — so
 * both search paths start from the same universe. An explicit `--user` other
 * than "me" overrides that scope rather than narrowing within it, which is
 * what makes `--user <someone-else> --remote` still useful.
 */
type AssigneeScope =
	| { kind: "user"; emails: string[] }
	| { kind: "unassigned" }
	| { kind: "match"; needle: string }
	| { kind: "any" };

function resolveAssigneeScope(
	requested: string | undefined,
	userEmails: string[],
): AssigneeScope {
	const emails = userEmails.map((e) => e.toLowerCase());
	const value = requested?.toLowerCase();

	if (!value || value === "me") {
		return emails.length > 0 ? { kind: "user", emails } : { kind: "any" };
	}
	if (value === "unassigned") {
		return { kind: "unassigned" };
	}
	return { kind: "match", needle: value };
}

/**
 * Turn `--creator` into an API filter. "me" resolves to the configured
 * current_user emails, an address matches exactly, anything else is a
 * case-insensitive substring over the creator's name and email.
 */
function resolveCreatorFilter(
	requested: string,
	userEmails: string[],
): CreatorFilter | { error: string } {
	const value = requested.trim();
	if (value.toLowerCase() === "me") {
		return userEmails.length > 0
			? { emails: userEmails }
			: {
					error:
						'--creator me needs a current_user with an email. Run "ttt init" or pass an email/name.',
				};
	}
	if (value.includes("@")) return { emails: [value] };
	return value ? { match: value } : { error: "--creator needs a value." };
}

/**
 * Backlog tickets usually sit outside every cycle, so asking for a backlog
 * status lifts the cycle scope instead of silently returning nothing.
 */
function statusImpliesNoCycle(matched: SourceStatus[]): boolean {
	return matched.some(
		(s) => s.type === "backlog" || s.name.toLowerCase().includes("backlog"),
	);
}

/** True when the scope reaches outside what `ttt sync` stored locally. */
function scopeEscapesLocalCache(
	scope: AssigneeScope,
	userEmails: string[],
): boolean {
	return userEmails.length > 0 && scope.kind !== "user";
}

function matchesAssignee(task: Task, scope: AssigneeScope): boolean {
	switch (scope.kind) {
		case "user":
			return assigneesOf(task).some((a) =>
				scope.emails.includes(a.toLowerCase()),
			);
		case "unassigned":
			return assigneesOf(task).length === 0;
		case "match":
			return assigneesOf(task).some((a) =>
				a.toLowerCase().includes(scope.needle),
			);
		case "any":
			return true;
	}
}

/** Shared by both search paths so local and --remote filter identically. */
function applyFilters(
	tasks: Task[],
	filters: SearchFilters,
	scope: AssigneeScope,
): Task[] {
	return tasks.filter((task) => {
		if (filters.label) {
			const needle = filters.label.toLowerCase();
			if (!task.labels.some((l) => l.toLowerCase().includes(needle))) {
				return false;
			}
		}
		if (filters.status) {
			if (!task.status.toLowerCase().includes(filters.status.toLowerCase())) {
				return false;
			}
		}
		if (!matchesAssignee(task, scope)) {
			return false;
		}
		if (filters.priority !== undefined && task.priority !== filters.priority) {
			return false;
		}
		return true;
	});
}

/**
 * Expand a substring into the exact names the API filter needs. Names come
 * from the source itself, not config, so a label added since `ttt init` is
 * still found. Returns null when the substring matches nothing, meaning no
 * issue can satisfy the filter.
 */
function expandNames(needle: string, available: string[]): string[] | null {
	const lower = needle.toLowerCase();
	const matches = available.filter((name) =>
		name.toLowerCase().includes(lower),
	);
	return matches.length > 0 ? matches : null;
}

async function searchIssuesFromRemote(
	filters: SearchFilters,
	scope: AssigneeScope,
	creator?: CreatorFilter,
): Promise<Task[]> {
	const config = await loadConfig();
	const localConfig = await loadLocalConfig();
	const adapter = createAdapter(config);
	const sourceType = getSourceType(config);
	const teamId = config.teams[localConfig.team]?.id;
	const me = getUserIdentities(config, localConfig);

	if (!teamId) {
		console.error(`Team "${localConfig.team}" not found in config.`);
		return [];
	}

	// Resolve substring filters to exact names so the query stays narrow while
	// keeping the same matching semantics as the local path. Without --status
	// the scope is what `ttt sync` stores, so an unfiltered --remote search
	// answers the same question as the unfiltered local one.
	let statusNames: string[] | undefined = getSyncStatuses(
		getStatusTransitions(config),
	);
	let noCycleScope = !!filters.anyCycle;
	if (filters.status) {
		const statuses = await adapter.getStatuses(teamId);
		const expanded = expandNames(
			filters.status,
			statuses.map((s) => s.name),
		);
		if (!expanded) return [];
		statusNames = expanded;
		if (
			statusImpliesNoCycle(statuses.filter((s) => expanded.includes(s.name)))
		) {
			noCycleScope = true;
		}
	}

	let labelNames: string[] | undefined;
	if (filters.label) {
		const labels = await adapter.getLabels(teamId);
		const expanded = expandNames(
			filters.label,
			labels.map((l) => l.name),
		);
		if (!expanded) return [];
		labelNames = expanded;
	}

	const issues = await adapter.getIssues({
		teamId,
		cycleId: noCycleScope ? undefined : config.current_cycle?.id,
		statusNames,
		labelNames,
		assigneeEmails: scope.kind === "user" ? scope.emails : undefined,
		creator,
	});

	const tasks: Task[] = issues.map((issue) => ({
		id: issue.id,
		linearId: issue.sourceId,
		sourceId: issue.sourceId,
		sourceType,
		title: issue.title,
		status: issue.status,
		localStatus: "pending",
		...assigneeFields(issue, me),
		priority: issue.priority,
		labels: issue.labels,
		description: issue.description,
		parentIssueId: issue.parentIssueId,
		url: issue.url,
	}));

	// Carry over local status so a remote search reads like the local one.
	const data = await loadCycleData();
	if (data) {
		const localById = new Map(data.tasks.map((task) => [task.id, task]));
		for (const task of tasks) {
			const local = localById.get(task.id);
			if (local) {
				carryLocalStatus(task, local);
				task.estimate = local.estimate;
			}
		}
	}

	return applyFilters(tasks, filters, scope);
}

async function show() {
	const args = process.argv.slice(2);

	if (args.includes("--help") || args.includes("-h")) {
		console.log(`Usage: ttt show [issue-id] [options]

Show issue details or search for issues from local cycle data.

Arguments:
  issue-id    Optional. Show specific issue (e.g., MP-624)

Options:
  --remote          Fetch from Linear instead of local data
  --export          Output as markdown format
  --label <label>   Filter by label
  --status <status> Filter by status
  --user <email>    Filter by assignee (use "me" for yourself, "unassigned" for no assignee)
  --priority <n>    Filter by priority (0=None, 1=Urgent, 2=High, 3=Medium, 4=Low)
  --creator <who>   Filter by creator: "me", an email, or a name (needs --remote,
                    Linear only). Without --user, the assignee scope is lifted so
                    tickets you created for others or left unassigned show up.
  --any-cycle       Search outside the current cycle (needs --remote)

Searches are scoped the same way ttt sync is: current cycle, current_user,
and Todo/In Progress. --status and --user replace the corresponding scope.
--status Backlog also lifts the cycle scope, since backlog tickets usually
belong to no cycle. The local cache only holds current_user's issues, so
searching another assignee needs --remote.

Examples:
  ttt show                       # Show all issues in local cycle data
  ttt show MP-624                # Show specific issue from local data
  ttt show MP-624 --remote       # Fetch specific issue from Linear
  ttt show MP-624 --export       # Export issue as markdown
  ttt show --label frontend      # Filter local issues by label
  ttt show --status "In Progress" --user me   # My in-progress issues
  ttt show --priority 1          # Show all urgent issues
  ttt show --user tony --remote  # Someone else's issues (needs --remote)
  ttt show --remote --status Backlog --creator me   # Backlog tickets I created
  ttt show --remote --status Backlog --user me      # Backlog tickets assigned to me
  ttt show --remote --any-cycle --creator me        # My tickets in any cycle
  ttt show --export              # Export all issues as markdown`);
		process.exit(0);
	}

	const useRemote = args.includes("--remote");
	const exportMarkdown = args.includes("--export");

	// Parse filters. Option values are recorded so the issue-ID scan below can
	// skip them - a value like "unassigned" otherwise matches the Trello
	// shortLink pattern and hijacks the whole command.
	const filters: SearchFilters = {};
	const optionValues = new Set<number>();
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--label" && args[i + 1]) {
			filters.label = args[++i];
		} else if (arg === "--status" && args[i + 1]) {
			filters.status = args[++i];
		} else if (arg === "--user" && args[i + 1]) {
			filters.assignee = args[++i];
		} else if (arg === "--priority" && args[i + 1]) {
			filters.priority = parseInt(args[++i], 10);
		} else if (arg === "--creator") {
			const value = args[i + 1];
			if (!value || value.startsWith("-")) {
				console.error("--creator needs a value: me, an email, or a name.");
				process.exit(1);
			}
			filters.creator = args[++i];
		} else if (arg === "--any-cycle") {
			filters.anyCycle = true;
			continue;
		} else {
			continue;
		}
		optionValues.add(i);
	}

	// Find issue ID: Linear-style (MP-123) or Trello shortLink (8+ alphanumeric)
	const showConfig = await loadConfig();
	const issueArg = args.find(
		(arg, i) =>
			!optionValues.has(i) &&
			!arg.startsWith("-") &&
			(arg.match(/^[A-Z]+-\d+$/i) ||
				arg.match(/^[A-Za-z0-9]{8,}$/) ||
				sourceOf(showConfig).singleIssueId.test(arg)),
	);
	const issueId =
		issueArg === undefined
			? undefined
			: resolveTicketInput(showConfig, issueArg);

	const remoteOnlyFlag = filters.creator
		? "--creator"
		: filters.anyCycle
			? "--any-cycle"
			: undefined;
	if (remoteOnlyFlag && (!useRemote || issueId)) {
		console.error(
			issueId
				? `${remoteOnlyFlag} only applies to searches, not to a single issue.`
				: `${remoteOnlyFlag} needs --remote: the local cache holds neither creators nor issues outside the cycle.`,
		);
		process.exit(1);
	}

	// List mode: no specific issue ID. Filters are optional; --remote runs the
	// same query live instead of reading the cache.
	if (!issueId) {
		const userEmails = getUserIdentities(
			await loadConfig(),
			await loadLocalConfig(),
		);
		// A creator search is about tickets nobody may have assigned to the user,
		// so it must not inherit the default current_user assignee scope.
		const scope =
			filters.creator && !filters.assignee
				? ({ kind: "any" } as AssigneeScope)
				: resolveAssigneeScope(filters.assignee, userEmails);
		let tasks: Task[];

		if (useRemote) {
			const config = await loadConfig();
			const sourceName = getSourceName(config);
			let creator: CreatorFilter | undefined;
			if (filters.creator) {
				if (!sourceCapabilities(config).creatorFilter) {
					console.error(
						`--creator is not supported for ${sourceName}: cards do not expose a creator.`,
					);
					process.exit(1);
				}
				const resolved = resolveCreatorFilter(filters.creator, userEmails);
				if ("error" in resolved) {
					console.error(resolved.error);
					process.exit(1);
				}
				creator = resolved;
			}
			console.error(`Searching issues from ${sourceName}...`);
			tasks = await searchIssuesFromRemote(filters, scope, creator);
		} else {
			const data = await loadCycleData();
			if (!data) {
				console.error("No cycle data found. Run ttt sync first.");
				process.exit(1);
			}
			tasks = applyFilters(data.tasks, filters, scope);

			// The cache only holds what `ttt sync` scoped to current_user, so an
			// empty result here is a scope limit, not an answer.
			if (tasks.length === 0 && scopeEscapesLocalCache(scope, userEmails)) {
				console.error(
					`Local cache only contains issues assigned to ${userEmails.join(", ")}.`,
				);
				console.error(
					`Add --remote to search others: ttt show --user ${filters.assignee} --remote`,
				);
				return;
			}
		}

		if (exportMarkdown) {
			console.log(tasksToMarkdownList(tasks));
		} else {
			displayTaskList(tasks);
		}
		return;
	}

	// Single issue mode
	if (!issueId) {
		console.error("Issue ID is required for single issue lookup.");
		console.error("Usage: ttt show <issue-id> or ttt show --label <label>");
		process.exit(1);
	}

	// Fetch from remote
	if (useRemote) {
		const config = await loadConfig();
		const sourceName = getSourceName(config);
		console.error(`Fetching ${issueId} from ${sourceName}...`);
		const task = await fetchIssueFromRemote(issueId);

		if (!task) {
			console.error(`Issue ${issueId} not found in ${sourceName}.`);
			process.exit(1);
		}

		// Check local data for local status
		let hasLocal = false;
		const data = await loadCycleData();
		if (data) {
			const localTask = data.tasks.find((t) => t.id === task.id);
			if (localTask) {
				carryLocalStatus(task, localTask);
				hasLocal = true;
			}
		}

		if (exportMarkdown) {
			console.log(taskToMarkdown(task, hasLocal));
		} else {
			displayTaskFull(task, "📋", { status: { local: hasLocal } });
		}
		return;
	}

	// Default: get from local cycle data
	const data = await loadCycleData();
	if (!data) {
		console.error("No cycle data found. Run ttt sync first.");
		process.exit(1);
	}

	const task = findTaskByIssueId(data.tasks, issueId);
	if (!task) {
		console.error(`Issue ${issueId} not found in local data.`);
		console.error("Use --remote to fetch from Linear.");
		process.exit(1);
	}

	if (exportMarkdown) {
		console.log(taskToMarkdown(task));
	} else {
		displayTaskFull(task, "📋", { status: { local: true } });
	}
}

show().catch((error) => {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
});
