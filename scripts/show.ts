import {
	type AssigneeScope,
	type CreatorFilter,
	createAdapter,
	type SourceIssue,
	type SourceStatus,
	STANDARD_PRIORITIES,
	sourceCapabilities,
	sourceOf,
} from "./lib/adapters/index.js";
import { displayTaskFull } from "./lib/display.js";
import { commentAuthor } from "./lib/handoff/author.js";
import { latestRisk } from "./lib/handoff/declaration.js";
import { encodeRiskDocument as encode } from "./lib/handoff/risk-toon.js";
import { carryLocalStatus } from "./lib/local-status.js";
import {
	fullTicketData,
	type ListedTask,
	ticketData,
} from "./lib/machine/data.js";
import { exitAs, fail, reportError, result } from "./lib/machine/index.js";
import { assigneeFields, sourceIssueToTask } from "./lib/remote-task.js";
import { getStatusTransitions, getSyncStatuses } from "./lib/status-helpers.js";
import { resolveTicketInput } from "./lib/ticket-input.js";
import {
	displayTaskList,
	tasksToMarkdownList,
	taskToMarkdown,
} from "./show/format.js";
import { ticketDocument } from "./show/toon.js";
import {
	assigneesOf,
	type Config,
	findTaskByIssueId,
	getSourceName,
	getSourceType,
	getUserIdentities,
	type LocalConfig,
	loadConfig,
	loadCycleData,
	loadLocalConfig,
	type Task,
} from "./utils.js";

interface SearchFilters {
	query?: string;
	label?: string;
	statuses?: string[];
	assignee?: string;
	priorities?: number[];
	creator?: string;
	anyCycle?: boolean;
	limit?: number;
}

/** What a remote search reports beside its tickets. */
interface SearchNotes {
	onTruncated(reason: string): void;
	/** A name in a filter that matches nothing the source has */
	onUnmatched(note: string): void;
}

function parsePriorities(value = ""): number[] {
	const choices = Object.entries(STANDARD_PRIORITIES);
	return value.split(",").map((part) => {
		const word = part.trim().toLowerCase();
		const match = choices.find(
			([name, n]) => word === name || word === String(n),
		);
		if (!match)
			fail(
				"usage",
				`--priority expects ${choices.map(([name, n]) => `${n}/${name}`).join(", ")} (comma-separated).`,
			);
		return match[1];
	});
}

function describeScope(scope: AssigneeScope, remote: boolean): string {
	switch (scope.kind) {
		case "user":
			return `assigned to ${scope.emails.join(", ")} only (${remote ? "" : "--remote "}--user any for all)`;
		case "unassigned":
			return "unassigned only";
		case "match":
			return `assignee matching ${scope.needle}`;
		case "any":
			return remote ? "any assignee" : "any assignee in the local cache";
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
function resolveAssigneeScope(
	requested: string | undefined,
	userEmails: string[],
): AssigneeScope {
	const emails = userEmails.map((e) => e.toLowerCase());
	const value = requested?.toLowerCase();

	if (!value || value === "me") {
		return emails.length > 0 ? { kind: "user", emails } : { kind: "any" };
	}
	if (value === "any") return { kind: "any" };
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
			return !task.trelloMemberIds?.length && assigneesOf(task).length === 0;
		case "match":
			return assigneesOf(task).some((a) =>
				a.toLowerCase().includes(scope.needle),
			);
		case "any":
			return true;
	}
}

/** A ticket number without its key: `42` or `#42`. */
const BARE_NUMBER = /^#?\d+$/;

/** Shared by both search paths so local and --remote filter identically. */
function applyFilters(
	tasks: ListedTask[],
	filters: SearchFilters,
	scope: AssigneeScope,
): ListedTask[] {
	return tasks.filter((task) => {
		if (filters.label) {
			const needle = filters.label.toLowerCase();
			if (!task.labels.some((l) => l.toLowerCase().includes(needle))) {
				return false;
			}
		}
		if (
			filters.statuses &&
			!filters.statuses.some((s) =>
				task.status.toLowerCase().includes(s.toLowerCase()),
			)
		)
			return false;
		if (!matchesAssignee(task, scope)) {
			return false;
		}
		if (filters.priorities && !filters.priorities.includes(task.priority)) {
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

async function remoteMatches(
	config: Config,
	localConfig: LocalConfig,
	filters: SearchFilters,
	scope: AssigneeScope,
	{ onTruncated, onUnmatched }: SearchNotes,
	creator?: CreatorFilter,
): Promise<SourceIssue[]> {
	const { textSearch } = sourceCapabilities(config);
	if (filters.query && !textSearch) {
		fail(
			"refused",
			`--query is not supported for ${getSourceName(config)}; use a Linear, GitHub or GitLab workspace.`,
		);
	}
	const limit = textSearch ? filters.limit : undefined;
	const search = sourceOf(config).searchText;
	if (filters.query && search) {
		return search({
			term: filters.query,
			teamIds: [...new Set(Object.values(config.teams).map((team) => team.id))],
			assignee: scope,
			creator,
			statuses: filters.statuses,
			label: filters.label,
			priorities: filters.priorities,
			limit,
			onTruncated,
		});
	}
	const adapter = createAdapter(config);
	const teamId = config.teams[localConfig.team]?.id;

	if (!teamId) {
		console.error(`Team "${localConfig.team}" not found in config.`);
		return [];
	}

	// Resolve substring filters to exact names so the query stays narrow while
	// keeping the same matching semantics as the local path. Without --status
	// the scope is what `ttt sync` stores, so an unfiltered --remote search
	// answers the same question as the unfiltered local one; a text search
	// looks at every status.
	let statusNames: string[] | undefined = filters.query
		? undefined
		: getSyncStatuses(getStatusTransitions(config));
	let noCycleScope = !!filters.anyCycle;
	if (filters.statuses) {
		const statuses = await adapter.getStatuses(teamId);
		const names = statuses.map((s) => s.name);
		const expanded = new Set<string>();
		for (const name of filters.statuses) {
			const matches = expandNames(name, names);
			if (!matches) {
				if (filters.statuses.length > 1)
					console.warn(`Warning: no status matches "${name}".`);
				onUnmatched(
					`no status matches "${name}"; statuses: ${names.join(", ")}`,
				);
			}
			for (const match of matches ?? []) expanded.add(match);
		}
		if (!expanded.size) return [];
		statusNames = [...expanded];
		if (statusImpliesNoCycle(statuses.filter((s) => expanded.has(s.name))))
			noCycleScope = true;
	}

	let labelNames: string[] | undefined;
	if (filters.label) {
		const labels = await adapter.getLabels(teamId);
		const names = labels.map((l) => l.name);
		const expanded = expandNames(filters.label, names);
		if (!expanded) {
			onUnmatched(
				`no label matches "${filters.label}"; labels: ${names.join(", ")}`,
			);
			return [];
		}
		labelNames = expanded;
	}

	return adapter.getIssues({
		teamId,
		cycleId: noCycleScope ? undefined : config.current_cycle?.id,
		statusNames,
		labelNames,
		assigneeEmails: scope.kind === "user" ? scope.emails : undefined,
		assignee: scope,
		priorities: filters.priorities,
		text: filters.query,
		limit,
		onTruncated,
		creator,
	});
}

async function searchIssuesFromRemote(
	filters: SearchFilters,
	scope: AssigneeScope,
	creator?: CreatorFilter,
): Promise<{ tasks: ListedTask[]; truncated: boolean; unmatched: string[] }> {
	const config = await loadConfig();
	const localConfig = await loadLocalConfig();
	const sourceType = getSourceType(config);
	const me = getUserIdentities(config, localConfig);
	let truncated = false;
	const unmatched: string[] = [];
	const onTruncated = (reason: string) => {
		truncated = true;
		console.warn(`Warning: results truncated. ${reason}`);
	};
	const issues = await remoteMatches(
		config,
		localConfig,
		filters,
		scope,
		{ onTruncated, onUnmatched: (note) => unmatched.push(note) },
		creator,
	);
	const tasks = issues.map(
		(issue): ListedTask => ({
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
			createdAt: issue.createdAt,
			dueDate: issue.dueDate,
			children: issue.children,
			blockers: issue.blockers,
			url: issue.url,
		}),
	);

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

	let matches = applyFilters(tasks, filters, scope);
	if (filters.limit !== undefined && matches.length > filters.limit) {
		onTruncated(`${matches.length} issues match; raise --limit.`);
		matches = matches.slice(0, filters.limit);
	}
	return { tasks: matches, truncated, unmatched };
}

async function show() {
	const args = process.argv.slice(2);
	const pickup = process.argv[1] === "pickup.js";
	if (pickup) {
		const usage = "Usage: ttt pickup <ticket> [--toon]";
		if (args.includes("--help") || args.includes("-h"))
			return console.log(usage);
		const ids = args.filter((a) => a !== "--toon");
		if (ids.length !== 1 || !ids[0] || ids[0].startsWith("-"))
			fail("usage", usage);
		args.push("--remote");
	}

	if (args.includes("--help") || args.includes("-h")) {
		console.log(`Usage: ttt show [issue-id] [options]

Show issue details or search for issues from local cycle data.

Arguments:
  issue-id    Optional. Show specific issue (e.g., MP-624)

Options:
  --remote          Read from the source; with one issue ID, show its details and comments.
  --toon            With --remote and one ticket: print it and its comments
                    as one TOON document (ticket, comments) for programs
  --export          Output as markdown format
  --label <label>   Filter by label
  --status <names>  Filter by one or more comma-separated statuses
  --user <who>      Assignee: me, unassigned, any (all tickets), or an email substring
  --priority <list> Comma-separated priorities: 0/none, 1/urgent, 2/high, 3/medium, 4/low
  --creator <who>   Filter by creator: "me", an email, or a name (needs --remote,
                    Linear only). Without --user, the assignee scope is lifted so
                    tickets you created for others or left unassigned show up.
  --any-cycle       Search outside the current cycle (needs --remote)
  --query <text>    Search titles and descriptions across all teams in config, cycles
                    and statuses, closed ones too (needs --remote; Linear, GitHub,
                    GitLab); add --user to narrow by assignee.
  --limit <n>       At most n tickets; a cut warns, and sets truncated in --json
                    (needs --remote)

Without --query, searches are scoped the same way ttt sync is: current cycle, current_user,
and Todo/In Progress. --status and --user replace the corresponding scope.
--status Backlog also lifts the cycle scope, since backlog tickets usually
belong to no cycle. The local cache only holds current_user's issues, so
searching another assignee needs --remote.

Examples:
  ttt show                       # Show all issues in local cycle data
  ttt show MP-624                # Show specific issue from local data
  ttt show MP-624 --remote       # Show the issue and its comments from Linear
  ttt show MP-624 --export       # Export issue as markdown
  ttt show --label frontend      # Filter local issues by label
  ttt show --status "In Progress" --user me   # My in-progress issues
  ttt show --priority 1          # Show all urgent issues
  ttt show --remote --any-cycle --user any --status Todo --priority urgent,high --json
  ttt show --user tony --remote  # Someone else's issues (needs --remote)
  ttt show --remote --status Backlog --creator me   # Backlog tickets I created
  ttt show --remote --status Backlog --user me      # Backlog tickets assigned to me
  ttt show --remote --any-cycle --creator me        # My tickets in any cycle
  ttt show --remote --query "map marker" --status Closed --limit 20
  ttt show --export              # Export all issues as markdown`);
		process.exit(0);
	}

	const useRemote = args.includes("--remote");
	const asToon = args.includes("--toon");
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
		} else if (arg === "--status") {
			const statuses = args[++i]?.split(",").map((s) => s.trim());
			if (!statuses || statuses.some((s) => !s || s.startsWith("--")))
				fail("usage", "--status needs one or more comma-separated names.");
			filters.statuses = statuses;
		} else if (arg === "--user" && args[i + 1]) {
			filters.assignee = args[++i];
		} else if (arg === "--priority") {
			filters.priorities = parsePriorities(args[++i]);
		} else if (arg === "--query") {
			const value = args[i + 1]?.trim();
			if (!value || value.startsWith("--"))
				fail("usage", "--query needs search text.");
			filters.query = value;
			i++;
		} else if (arg === "--creator") {
			const value = args[i + 1];
			if (!value || value.startsWith("-")) {
				fail("usage", "--creator needs a value: me, an email, or a name.");
			}
			filters.creator = args[++i];
		} else if (arg === "--limit") {
			const value = args[++i] ?? "";
			if (!/^[1-9]\d*$/.test(value))
				fail("usage", "--limit needs a whole number above 0.");
			filters.limit = Number(value);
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
	const issueArg = pickup
		? args.find((arg) => !arg.startsWith("-"))
		: args.find(
				(arg, i) =>
					!optionValues.has(i) &&
					!arg.startsWith("-") &&
					(arg.match(/^[A-Z]+-\d+$/i) ||
						arg.match(/^[A-Za-z0-9]{8,}$/) ||
						// A work-store record: local:<alias>, item:<uid>, or its uid
						arg.match(/^(?:local:\S+|(?:item:)?p_[a-z2-7]{10})$/) ||
						BARE_NUMBER.test(arg) ||
						sourceOf(showConfig).singleIssueId.test(arg)),
			);
	const issueId =
		issueArg === undefined
			? undefined
			: resolveTicketInput(showConfig, issueArg).replace(/^#(?=\d+$)/, "");
	// cycle.toon resolves a bare number by its suffix; the source needs the id
	if (
		useRemote &&
		issueId !== undefined &&
		BARE_NUMBER.test(issueId) &&
		!sourceOf(showConfig).singleIssueId.test(issueId)
	) {
		// Team-keyed sources take <KEY>-n; Trello takes a card's id
		const keyed = sourceOf(showConfig).singleIssueId.test(`A-${issueId}`);
		const flags = `--remote${asToon ? " --toon" : ""}`;
		fail(
			"usage",
			keyed
				? `${issueId} is a bare number, and ${getSourceName(showConfig)} reads a ticket by its full id: ttt show <KEY>-${issueId} ${flags}`
				: `${issueId} is a bare number, and ${getSourceName(showConfig)} reads a card by its card id (the shortLink ttt sync shows): ttt show <card id> ${flags}`,
		);
	}

	const remoteOnlyFlag = filters.query
		? "--query"
		: filters.creator
			? "--creator"
			: filters.anyCycle
				? "--any-cycle"
				: filters.limit !== undefined
					? "--limit"
					: undefined;
	if (remoteOnlyFlag && (!useRemote || issueId)) {
		fail(
			"usage",
			issueId
				? `${remoteOnlyFlag} only applies to searches, not to a single issue.`
				: remoteOnlyFlag === "--limit"
					? "--limit needs --remote."
					: `${remoteOnlyFlag} needs --remote: the local cache holds neither creators nor issues outside the cycle.`,
		);
	}

	if (asToon) {
		if (!useRemote || !issueId) {
			fail(
				"usage",
				"--toon needs --remote and one ticket: ttt show <id> --remote --toon",
			);
		}
		await showToon(issueId);
		return;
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
			(filters.query || filters.creator) && !filters.assignee
				? ({ kind: "any" } as AssigneeScope)
				: resolveAssigneeScope(filters.assignee, userEmails);
		let tasks: ListedTask[];
		let truncated = false;
		let unmatched: string[] = [];

		if (useRemote) {
			const config = await loadConfig();
			const sourceName = getSourceName(config);
			let creator: CreatorFilter | undefined;
			if (filters.creator) {
				if (!sourceCapabilities(config).creatorFilter) {
					fail(
						"refused",
						`--creator is not supported for ${sourceName}: cards do not expose a creator.`,
					);
				}
				const resolved = resolveCreatorFilter(filters.creator, userEmails);
				if ("error" in resolved) fail("usage", resolved.error);
				creator = resolved;
			}
			console.error(`Searching issues from ${sourceName}...`);
			({ tasks, truncated, unmatched } = await searchIssuesFromRemote(
				filters,
				scope,
				creator,
			));
		} else {
			const data = await loadCycleData();
			if (!data) fail("not_found", "No cycle data found. Run ttt sync first.");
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
				if (!exportMarkdown)
					displayTaskList(tasks, describeScope(scope, false));
				result({
					remote: false,
					tickets: [],
					count: 0,
					scopeLimitedTo: userEmails,
				});
				return;
			}
		}

		if (exportMarkdown) {
			console.log(tasksToMarkdownList(tasks));
		} else {
			displayTaskList(tasks, describeScope(scope, useRemote));
		}
		result({
			remote: useRemote,
			tickets: tasks.map(ticketData),
			count: tasks.length,
			...(useRemote ? { truncated } : {}),
			...(unmatched.length > 0 ? { unmatched } : {}),
		});
		return;
	}

	// Single issue mode
	if (!issueId) {
		console.error("Issue ID is required for single issue lookup.");
		fail("usage", "Usage: ttt show <issue-id> or ttt show --label <label>");
	}

	// Fetch from remote
	if (useRemote) {
		const config = await loadConfig();
		const sourceName = getSourceName(config);
		console.error(`Fetching ${issueId} from ${sourceName}...`);
		const task = await fetchIssueFromRemote(issueId);

		if (!task) {
			fail("not_found", `Issue ${issueId} not found in ${sourceName}.`, {
				id: issueId,
			});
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
		const risk = latestRisk(
			task.id,
			task.comments,
			commentAuthor(config),
			task.sourceId,
		);
		if (risk) console.log(`risk: ${risk}`);
		result({
			remote: true,
			local: hasLocal,
			ticket: fullTicketData(task),
			...(risk ? { risk } : {}),
		});
		return;
	}

	// Default: get from local cycle data
	const data = await loadCycleData();
	if (!data) fail("not_found", "No cycle data found. Run ttt sync first.");

	const task = findTaskByIssueId(data.tasks, issueId);
	if (!task) {
		console.error(`Issue ${issueId} not found in local data.`);
		console.error("Use --remote to fetch from Linear.");
		exitAs("not_found", `Issue ${issueId} not found in local data.`, {
			id: issueId,
		});
	}

	if (exportMarkdown) {
		console.log(taskToMarkdown(task));
	} else {
		displayTaskFull(task, "📋", { status: { local: true } });
	}
	// Older caches retained only display names. Outside the forges those names are not author identities.
	const source = getSourceType(showConfig);
	const comments = task.comments?.filter(
		(c) =>
			source === "github" || source === "gitlab" || c.authorId !== undefined,
	);
	const risk = latestRisk(
		task.id,
		comments,
		commentAuthor(showConfig),
		task.sourceId,
	);
	if (risk) console.log(`risk: ${risk}`);
	result({
		remote: false,
		local: true,
		ticket: fullTicketData(task),
		...(risk ? { risk } : {}),
	});
}

/** One ticket read at its source, printed as TOON (ticket, comments). */
async function showToon(issueId: string): Promise<void> {
	const config = await loadConfig();
	const localConfig = await loadLocalConfig();
	const adapter = createAdapter(config);
	const sourceName = getSourceName(config);
	console.error(`Fetching ${issueId} from ${sourceName}...`);
	const issue = await adapter.searchIssue(issueId);
	if (!issue) {
		fail("not_found", `Issue ${issueId} not found in ${sourceName}.`, {
			id: issueId,
		});
	}
	const teamId = config.teams[localConfig.team]?.id ?? "";
	const statuses = teamId ? await adapter.getStatuses(teamId) : [];
	const local = (await loadCycleData())?.tasks.find((t) => t.id === issue.id);
	const doc = ticketDocument(
		issue,
		statuses,
		local?.localStatus,
		commentAuthor(config),
	);
	console.log(encode(doc));
	result(doc);
}

show().catch(reportError);
