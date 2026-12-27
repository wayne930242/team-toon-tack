/**
 * Move a workspace's tickets, from the local board or a Linear team, into
 * one It's a Plan project, then switch the workspace to it.
 *
 * It's a Plan gives each object its id, so a rerun cannot look an id up the
 * way the Linear migration does. Instead the journal records each create
 * before it is sent, every issue ends its description with
 * `Migrated from <id> by ttt.`, and a rerun that finds a create it sent but
 * never saw answered looks for that line (an issue) or the exact text (a
 * comment). An issue create with an unknown outcome is never resent.
 *
 *   <personal dir>/migration-itsaplan.toon   journal and planned switch
 *
 * The run holds the marker (lib/migration-marker.ts) as the Linear one does:
 * no command that writes starts meanwhile. Until the switch is planned, a
 * failed run removes it and the source stays as it was; once the planned
 * switch is in the journal, the marker stays until a rerun finishes it.
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { decode, encode } from "@toon-format/toon";
import type {
	Config,
	LocalConfig,
	StatusTransitions,
	TaskSourceType,
} from "../../utils.js";
import {
	itsaplanLinkHolds,
	itsaplanPriority,
} from "../adapters/itsaplan-adapter.js";
import {
	DEFAULT_ITSAPLAN_KEY_ENV,
	ITSAPLAN_ISSUE_LIST_LIMIT,
	ItsaplanApiError,
	type ItsaplanClient,
	type ItsaplanColumn,
	type ItsaplanScaffold,
} from "../adapters/itsaplan-client.js";
import { sourceTypeOf } from "../adapters/registry.js";
import type {
	SourceIssue,
	SourceStatus,
	TaskSourceAdapter,
} from "../adapters/types.js";
import { writeFileAtomic } from "../atomic-file.js";
import { describeLease, leasesDir, liveLeases } from "../command-lease.js";
import {
	loadCycleData,
	type TicketWrite,
	writeTickets,
} from "../cycle-cache.js";
import { withProcessLock } from "../file-lock.js";
import { itsaplanConfig } from "../init/itsaplan-init.js";
import { MAX_FETCHED_ISSUES } from "../linear-paging.js";
import {
	asMigration,
	markerPath,
	readMarker,
	removeMarker,
	writeMarker,
} from "../migration-marker.js";
import { hasLeft } from "../order/model.js";
import {
	listOrders,
	ordersAwaitingRename,
	renameTickets,
	resolveActor,
} from "../order/store.js";
import { getPaths } from "../paths.js";
import { ensurePersonalDir } from "../personal-paths.js";
import { MigrateBusyError, MigrateError } from "./mapping.js";
import { writeSwitchedSettings } from "./switch.js";

/** The sources a workspace can move to It's a Plan from. */
const FROM: Partial<Record<TaskSourceType, string>> = {
	local: "the local board",
	linear: "Linear",
};

export const itsaplanJournalPath = () =>
	path.join(getPaths().personal, "migration-itsaplan.toon");
const lockPath = () =>
	path.join(getPaths().personal, "migration-itsaplan.lock");

/** The line every migrated issue's description ends with. */
export const provenance = (local: string) => `Migrated from ${local} by ttt.`;

interface CommentEntry {
	local: string;
	/** A create was sent; its outcome may be unknown */
	attempted?: boolean;
	done?: boolean;
}

interface IssueEntry {
	local: string;
	/** A create was sent; its outcome may be unknown */
	attempted?: boolean;
	id?: number;
	identifier?: string;
	parent_set?: boolean;
	comments: CommentEntry[];
}

interface RelationEntry {
	from: string;
	to: string;
	type: "blocks" | "related";
	done?: boolean;
	/** Not carried: the project holds the opposite link */
	skipped?: boolean;
}

/** The switch, planned once every create succeeded. */
interface PlannedSwitch {
	planned_at: string;
	by: string;
	cycle_name: string;
	/** Old status name to the column it moved to */
	statuses: { from: string; to: string }[];
	config: Config;
	local: LocalConfig;
}

export interface ItsaplanJournal {
	target: { base_url: string; project: string };
	from: { type: string; team: string };
	started_at: string;
	finished_at?: string;
	issues: IssueEntry[];
	relations: RelationEntry[];
	switch?: PlannedSwitch;
}

export interface ItsaplanMigrateSources {
	config: Config;
	localConfig: LocalConfig;
	/** The workspace's current source */
	source: TaskSourceAdapter;
	/** The It's a Plan instance the key reaches */
	client: ItsaplanClient;
}

export interface ItsaplanMigrateRequest {
	baseUrl: string;
	/** Project ref, <team>.<KEY> */
	project: string;
	keyEnv: string;
	webUrl?: string;
	dryRun: boolean;
	log: (line: string) => void;
	configPath: string;
	localPath: string;
	/** Read the config and connect; called once the marker is written */
	open: () => Promise<ItsaplanMigrateSources>;
}

async function readJournal(): Promise<ItsaplanJournal | undefined> {
	try {
		return decode(await fs.readFile(itsaplanJournalPath(), "utf8"), {
			strict: false,
		}) as unknown as ItsaplanJournal;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

async function writeJournal(journal: ItsaplanJournal): Promise<void> {
	ensurePersonalDir(getPaths().personal);
	await writeFileAtomic(
		itsaplanJournalPath(),
		encode(JSON.parse(JSON.stringify(journal))),
		{ privateFile: true },
	);
}

/**
 * A real run holds its lock and the marker throughout; a dry run reads the
 * source and the project and prints the plan, writing nothing.
 */
export async function migrateToItsaplan(
	request: ItsaplanMigrateRequest,
): Promise<void> {
	if (request.dryRun) {
		const marker = await readMarker();
		if (marker) {
			request.log(
				`A migration to ${marker.to === "itsaplan" ? "It's a Plan" : "Linear"} is running or did not finish (${markerPath()}); if none runs, 'ttt migrate --to ${marker.to}' finishes it.`,
			);
			return;
		}
		const sources = await request.open();
		await copy(request, sources, await readJournal());
		return;
	}
	ensurePersonalDir(getPaths().personal);
	return withProcessLock(
		lockPath(),
		(holder) =>
			new MigrateBusyError(
				`Another ttt migrate is running (${lockPath()}: ${holder}). Wait for it to finish; if no migrate runs on this machine, remove the file.`,
			),
		() => asMigration(() => runMarked(request)),
	);
}

async function runMarked(request: ItsaplanMigrateRequest): Promise<void> {
	const earlier = await readMarker();
	if (earlier && earlier.to !== "itsaplan") {
		throw new MigrateBusyError(
			`A migration to ${earlier.to} is running or did not finish (${markerPath()}); finish it with 'ttt migrate --to ${earlier.to}' first.`,
		);
	}
	const journal = await readJournal();
	const planned = journal?.switch && !journal.finished_at ? journal : undefined;
	if (!earlier) {
		await writeMarker({
			to: "itsaplan",
			marked_at: new Date().toISOString(),
			pid: process.pid,
			host: os.hostname(),
			...(planned ? { planned: true } : {}),
		});
	}
	const running = liveLeases(getPaths().baseDir);
	if (running.length > 0) {
		if (!planned) await removeMarker();
		throw new MigrateBusyError(
			`Commands that write are running: ${running.map(describeLease).join("; ")}. Rerun 'ttt migrate --to itsaplan' once they finish (a lease whose command is gone is ignored; one from another machine stays in ${leasesDir(getPaths().baseDir)} until removed). ${planned ? "The switch an earlier run planned stays unfinished, so commands still refuse to write." : "Nothing was written."}`,
		);
	}
	if (planned) {
		checkTarget(planned, request);
		request.log(
			`Finishing the switch to It's a Plan project ${planned.target.project} that an earlier run planned at ${planned.switch?.planned_at}.`,
		);
		await applySwitch(planned, request);
		return;
	}
	try {
		const sources = await request.open();
		await copy(request, sources, journal);
	} catch (error) {
		// Unplanned, nothing of the switch was written: commands may write again
		if (!(await readJournal())?.switch) await removeMarker();
		throw error;
	}
}

function checkTarget(
	journal: ItsaplanJournal,
	request: Pick<ItsaplanMigrateRequest, "baseUrl" | "project">,
): void {
	if (
		journal.target.base_url !== request.baseUrl ||
		journal.target.project !== request.project
	) {
		throw new MigrateError(
			`An earlier run moved tickets to ${journal.target.project} at ${journal.target.base_url} (${itsaplanJournalPath()}). Rerun with that --base-url and --project to continue it.`,
		);
	}
}

/** What the run moves: the source's tickets, statuses and users. */
interface SourceRead {
	teamId: string;
	issues: SourceIssue[];
	statuses: SourceStatus[];
}

async function readSource(
	sources: ItsaplanMigrateSources,
	log: (line: string) => void,
): Promise<SourceRead> {
	const { config, localConfig, source } = sources;
	const teamId = config.teams[localConfig.team]?.id;
	if (!teamId) {
		throw new MigrateError(
			`Team "${localConfig.team}" is not in config.toon.`,
			"not_found",
		);
	}
	const listed = await source.getIssues({
		teamId,
		limit: MAX_FETCHED_ISSUES + 1,
	});
	if (listed.length > MAX_FETCHED_ISSUES) {
		throw new MigrateError(
			`The source holds more than ${MAX_FETCHED_ISSUES} issues; ttt migrates at most that many in one run.`,
		);
	}
	log(`Reading ${listed.length} issues with their comments...`);
	const issues: SourceIssue[] = [];
	for (const issue of listed) {
		const full = await source.getIssue(issue.sourceId);
		issues.push({
			...issue,
			...(full ?? {}),
			description: full?.description ?? issue.description,
		});
	}
	return { teamId, issues, statuses: await source.getStatuses(teamId) };
}

/** Each source status's column: the same name, else the first of its type. */
function mapStatuses(
	statuses: SourceStatus[],
	columns: ItsaplanColumn[],
	used: Set<string>,
): Map<string, ItsaplanColumn> {
	const ordered = [...columns].sort((a, b) => a.position - b.position);
	const byName = (name: string) =>
		ordered.find((c) => c.name.toLowerCase() === name.toLowerCase());
	const map = new Map<string, ItsaplanColumn>();
	for (const status of statuses) {
		const type = status.type === "triage" ? "backlog" : status.type;
		const column =
			byName(status.name) ?? ordered.find((c) => c.stateType === type);
		if (column) map.set(status.name, column);
	}
	const missing: string[] = [];
	for (const name of used) {
		const column = map.get(name) ?? byName(name);
		if (column) map.set(name, column);
		else missing.push(name);
	}
	if (missing.length > 0) {
		throw new MigrateError(
			`The project has no column named like ${missing.join(", ")} or of the same type; add one in It's a Plan, then rerun.`,
		);
	}
	return map;
}

/** Each source user's project member: by email, then by a name only one has. */
function mapUsers(
	config: Config,
	scaffold: ItsaplanScaffold,
): { map: Map<string, string>; unmatched: string[] } {
	const members = scaffold.assignees.filter(
		(a) => a.kind === "member" && a.canAssign,
	);
	const map = new Map<string, string>();
	const unmatched: string[] = [];
	for (const user of Object.values(config.users ?? {})) {
		const email = user.email?.toLowerCase();
		const byEmail =
			email && !email.endsWith("@local")
				? members.filter((m) => m.email.toLowerCase() === email)
				: [];
		const byName = members.filter(
			(m) => m.name.toLowerCase() === user.displayName.toLowerCase(),
		);
		const match =
			byEmail.length === 1
				? byEmail[0]
				: byName.length === 1
					? byName[0]
					: undefined;
		if (match) map.set(user.id, match.userId);
		else unmatched.push(user.displayName);
	}
	return { map, unmatched };
}

/** Blocks and related links, one per pair; blocked_by is the other side. */
function collectRelations(issues: SourceIssue[]): RelationEntry[] {
	const known = new Set(issues.map((i) => i.id));
	const seen = new Set<string>();
	const relations: RelationEntry[] = [];
	for (const issue of issues) {
		for (const rel of issue.relations ?? []) {
			if (!known.has(rel.issueId)) continue;
			let [from, to] = [issue.id, rel.issueId];
			let type: RelationEntry["type"] = "blocks";
			if (rel.type === "blocked_by") [from, to] = [rel.issueId, issue.id];
			else if (rel.type === "related") {
				type = "related";
				[from, to] = [issue.id, rel.issueId].sort();
			}
			const key = `${type}:${from}:${to}`;
			if (seen.has(key)) continue;
			seen.add(key);
			relations.push({ from, to, type });
		}
	}
	return relations;
}

function commentBody(
	issue: SourceIssue,
	comment: NonNullable<SourceIssue["comments"]>[number],
): string {
	const who = comment.user ? `${comment.user}, ` : "";
	return `*${who}${comment.createdAt.slice(0, 10)}, from ${issue.id}:*\n\n${comment.body}`;
}

/** The most characters It's a Plan takes in a description or a comment. */
export const ITSAPLAN_TEXT_LIMIT = 50_000;

/** Text It's a Plan would refuse, named before anything is written. */
function overLimit(issues: SourceIssue[]): string[] {
	const found: string[] = [];
	for (const issue of issues) {
		if (describe(issue).length > ITSAPLAN_TEXT_LIMIT) {
			found.push(`${issue.id} (description)`);
		}
		for (const comment of issue.comments ?? []) {
			if (commentBody(issue, comment).length > ITSAPLAN_TEXT_LIMIT) {
				found.push(`${issue.id} (comment ${comment.id})`);
			}
		}
	}
	return found;
}

function describe(issue: SourceIssue): string {
	const text = issue.description?.trimEnd();
	return text
		? `${text}\n\n---\n${provenance(issue.id)}`
		: provenance(issue.id);
}

/**
 * Orders still working a ticket the run does not move would, after the
 * switch, look its id up in It's a Plan: refused before any write.
 */
async function checkOrders(issues: SourceIssue[]): Promise<string[]> {
	const known = new Set(issues.map((i) => i.id));
	const orders = await listOrders();
	const dangling = orders.flatMap((order) =>
		order.stage === "closed"
			? []
			: order.tickets
					.filter((t) => !known.has(t.id) && !hasLeft(t) && t.state !== "done")
					.map((t) => `${t.id} (${order.id})`),
	);
	if (dangling.length > 0) {
		throw new MigrateError(
			`Work orders still work tickets the source does not hold: ${dangling.join(", ")}. After the switch, ttt order would look these ids up in It's a Plan. Drop them first ('ttt order drop <order> <ticket> --reason ...').`,
		);
	}
	return orders
		.filter((order) => order.tickets.some((t) => known.has(t.id)))
		.map((order) => order.id);
}

/** The run: plan, then (unless dry) create, then plan and apply the switch. */
async function copy(
	request: ItsaplanMigrateRequest,
	sources: ItsaplanMigrateSources,
	previous: ItsaplanJournal | undefined,
): Promise<void> {
	const { config, client } = sources;
	const { log } = request;
	const fromType = sourceTypeOf(config);
	if (!FROM[fromType]) {
		throw new MigrateError(
			`This workspace's source is ${fromType}; ttt migrates to It's a Plan from the local board or Linear.${previous?.finished_at ? ` (A finished migration left ${itsaplanJournalPath()}.)` : ""}`,
		);
	}
	if (previous?.finished_at) {
		throw new MigrateError(
			`These tickets were already moved to ${previous.target.project} at ${previous.finished_at} (${itsaplanJournalPath()}).`,
		);
	}
	if (previous) checkTarget(previous, request);

	const read = await readSource(sources, log);
	const me = await client.me();
	const scaffold = await client.scaffold(request.project);
	if (scaffold.project.ref !== request.project) {
		throw new MigrateError(
			`The instance answers project ${scaffold.project.ref} for ${request.project}: pass --project ${scaffold.project.ref}.`,
		);
	}
	const used = new Set(read.issues.map((i) => i.status));
	const columns = mapStatuses(read.statuses, scaffold.columns, used);
	const users = mapUsers(config, scaffold);
	const labelNames = [...new Set(read.issues.flatMap((i) => i.labels))];
	const existing = new Map(
		scaffold.labels.map((l) => [l.name.toLowerCase(), l.id]),
	);
	const newLabels = labelNames.filter((n) => !existing.has(n.toLowerCase()));
	const relations = collectRelations(read.issues);
	const comments = read.issues.reduce(
		(n, i) => n + (i.comments?.length ?? 0),
		0,
	);
	const parents = read.issues.filter((i) => i.parentIssueId).length;
	const estimates = read.issues.filter((i) => i.estimate !== undefined).length;
	const points = scaffold.project.pointsEstimateEnabled !== false;
	const subtasks = scaffold.project.subtasksEnabled !== false;
	const orders = await checkOrders(read.issues);

	log(
		`\nMigration plan: ${FROM[fromType]} (${read.teamId}) → It's a Plan project ${scaffold.project.name} (${scaffold.project.ref}) at ${client.host}, as ${me.email}`,
	);
	log(`  Issues: ${read.issues.length}`);
	for (const [name, column] of columns) {
		if (used.has(name)) log(`  Status ${name} → column ${column.name}`);
	}
	log(
		`  Labels: ${labelNames.length}${newLabels.length ? ` (to create: ${newLabels.join(", ")})` : ""}`,
	);
	log(
		`  Comments: ${comments} (each with its author and date in the text); relations: ${relations.length}`,
	);
	if (parents > 0) {
		log(
			subtasks
				? `  Parents: ${parents}`
				: `  Parents: ${parents} not carried (subtasks are off in the project)`,
		);
	}
	if (estimates > 0 && !points) {
		log(
			`  Estimates: ${estimates} not carried (point estimates are off in the project)`,
		);
	}
	if (users.unmatched.length > 0) {
		log(
			`  Users without a project member (their issues stay unassigned): ${users.unmatched.join(", ")}`,
		);
	}
	if (orders.length > 0) {
		log(`  Work orders that switch to the new ids: ${orders.join(", ")}`);
	}
	log(
		`  Not carried: cycles, the creator, and the created/started/completed dates${fromType === "linear" ? ", attachments, and relations (ttt does not read Linear's)" : ""}.`,
	);
	log(
		`  Each issue's description ends with '${provenance("<id>")}'; the source is left as it is.`,
	);
	const tooLong = overLimit(read.issues);
	if (tooLong.length > 0) {
		throw new MigrateError(
			`It's a Plan takes at most ${ITSAPLAN_TEXT_LIMIT} characters in a description or a comment (the description with its provenance line, a comment with its author line); shorten these first: ${tooLong.join(", ")}. Nothing was written.`,
		);
	}
	if (request.dryRun) {
		log(`\nDry run: nothing was written to It's a Plan or to .ttt.`);
		return;
	}

	const journal: ItsaplanJournal = previous ?? {
		target: { base_url: request.baseUrl, project: request.project },
		from: { type: fromType, team: read.teamId },
		started_at: new Date().toISOString(),
		issues: [],
		relations: [],
	};
	for (const issue of read.issues) {
		let entry = journal.issues.find((e) => e.local === issue.id);
		if (!entry) {
			entry = { local: issue.id, comments: [] };
			journal.issues.push(entry);
		}
		for (const comment of issue.comments ?? []) {
			if (!entry.comments.some((c) => c.local === comment.id)) {
				entry.comments.push({ local: comment.id });
			}
		}
	}
	for (const relation of relations) {
		if (
			!journal.relations.some(
				(r) =>
					r.from === relation.from &&
					r.to === relation.to &&
					r.type === relation.type,
			)
		) {
			journal.relations.push(relation);
		}
	}
	const save = () => writeJournal(journal);
	await save();

	// Reconcile unknown outcomes before making any more remote writes.
	for (const entry of journal.issues) {
		if (!entry.attempted || entry.id) continue;
		const found = await recoverIssueCreate(client, request.project, entry.local);
		entry.id = found.id;
		entry.identifier = found.identifier;
		await save();
	}

	// Labels: the project's own by name, the rest created
	const labelIds = new Map(existing);
	for (const name of newLabels) {
		try {
			const created = await client.createLabel(request.project, name);
			labelIds.set(name.toLowerCase(), created.id);
		} catch (error) {
			// Created meanwhile (or by an earlier run): read it back
			if ((error as { status?: number }).status !== 409) throw error;
			const again = await client.scaffold(request.project);
			const found = again.labels.find(
				(l) => l.name.toLowerCase() === name.toLowerCase(),
			);
			if (!found) throw error;
			labelIds.set(name.toLowerCase(), found.id);
		}
	}
	log(`Labels ready: ${labelNames.length}`);

	// Issues
	const entryOf = (local: string) =>
		journal.issues.find((e) => e.local === local) as IssueEntry;
	let createdCount = 0;
	for (const issue of read.issues) {
		const entry = entryOf(issue.id);
		if (entry.id) continue;
		const column = columns.get(issue.status) as ItsaplanColumn;
		const assignee = issue.assigneeId
			? users.map.get(issue.assigneeId)
			: undefined;
		const body: Record<string, unknown> = {
			title: issue.title,
			description: describe(issue),
			columnId: column.id,
			...(assignee ? { assigneeUserId: assignee } : {}),
			...(issue.priority ? { priority: itsaplanPriority(issue.priority) } : {}),
			...(issue.labels.length
				? {
						labelIds: issue.labels.map(
							(n) => labelIds.get(n.toLowerCase()) as number,
						),
					}
				: {}),
			...(points && issue.estimate !== undefined
				? { estimatePoints: issue.estimate }
				: {}),
		};
		entry.attempted = true;
		await save();
		const created = await client
			.createIssue(request.project, body)
			.catch(async (error: unknown) => {
				// These refusals happen before the insert. Other 4xx aren't necessarily
				// pre-write: the API checks issue labels again after committing the issue.
				if (
					error instanceof ItsaplanApiError &&
					(error.status === 401 ||
						error.status === 403 ||
						(error.status === 409 && error.code === "wip_limit_exceeded"))
				) {
					delete entry.attempted;
					await save();
				}
				throw error;
			});
		entry.id = created.id;
		entry.identifier = created.identifier;
		await save();
		createdCount++;
	}
	log(`Issues created: ${createdCount} (of ${read.issues.length})`);

	// Parents, once every issue exists
	if (subtasks) {
		for (const issue of read.issues) {
			const entry = entryOf(issue.id);
			const parent = issue.parentIssueId
				? journal.issues.find((e) => e.local === issue.parentIssueId)
				: undefined;
			if (!parent?.id || entry.parent_set) continue;
			await client.updateIssue(entry.id as number, { parentId: parent.id });
			entry.parent_set = true;
			await save();
		}
	}

	// Comments, oldest first
	for (const issue of read.issues) {
		const entry = entryOf(issue.id);
		let posted: string[] | undefined;
		for (const comment of issue.comments ?? []) {
			const record = entry.comments.find(
				(c) => c.local === comment.id,
			) as CommentEntry;
			if (record.done) continue;
			const text = commentBody(issue, comment);
			if (record.attempted) {
				posted ??= (await client.comments(entry.id as number)).map(
					(c) => c.body ?? "",
				);
				if (posted.includes(text)) {
					record.done = true;
					await save();
					continue;
				}
			}
			record.attempted = true;
			await save();
			await client.addComment(entry.id as number, text);
			record.done = true;
			await save();
		}
	}

	// Relations. A 409 is this link (an earlier run's) or its opposite,
	// which contradicts it: read back, the first holds, the second is left
	for (const relation of journal.relations) {
		if (relation.done) continue;
		const from = entryOf(relation.from)?.id;
		const to = entryOf(relation.to)?.id;
		if (!from || !to) continue;
		const kind = relation.type === "blocks" ? "blocks" : "relates";
		try {
			await client.addLink(from, to, kind);
		} catch (error) {
			if ((error as { status?: number }).status !== 409) throw error;
			if (!(await itsaplanLinkHolds(client, from, to, kind))) {
				relation.skipped = true;
				log(
					`  Not carried: ${relation.from} ${relation.type} ${relation.to} (the project holds the opposite link)`,
				);
			}
		}
		relation.done = true;
		await save();
	}

	// A local board is held by the marker; an issue added meanwhile anyway
	// (by hand) would be left behind
	if (fromType === "local") {
		const now = await sources.source.getIssues({
			teamId: read.teamId,
			limit: MAX_FETCHED_ISSUES + 1,
		});
		const late = now.filter((i) => !entryOf(i.id)?.id).map((i) => i.id);
		if (late.length > 0) {
			throw new MigrateError(
				`${late.join(", ")} appeared on the board during the run; rerun to carry them over.`,
				"conflict",
			);
		}
	}

	journal.switch = planSwitch(
		request,
		sources,
		await client.scaffold(request.project),
		columns,
		users.map,
		fromType,
	);
	await save();
	const marker = await readMarker();
	if (!marker) {
		throw new MigrateError(
			`${markerPath()} is gone; rerun to migrate.`,
			"conflict",
		);
	}
	await writeMarker({ ...marker, planned: true });
	await applySwitch(journal, request);
}

/**
 * Recover an attempted create only from a complete list with one exact match.
 * A partial list can hide the original issue or a second match. Even a
 * complete list without a match does not prove the POST never took effect.
 */
async function recoverIssueCreate(
	client: ItsaplanClient,
	project: string,
	local: string,
): Promise<{ id: number; identifier: string }> {
	const marker = provenance(local);
	try {
		const hits = await client.listIssues(project, {
			includeArchived: "true",
			limit: ITSAPLAN_ISSUE_LIST_LIMIT,
		});
		if (hits.length >= ITSAPLAN_ISSUE_LIST_LIMIT) {
			throw new Error(
				`The API's ${ITSAPLAN_ISSUE_LIST_LIMIT}-issue list is full and cannot be paged.`,
			);
		}
		let match: { id: number; identifier: string } | undefined;
		for (const hit of hits) {
			const full = await client.issue(hit.id);
			if (full.id !== hit.id || full.identifier !== hit.identifier) {
				throw new Error(
					`Issue ${hit.identifier} changed identity during recovery.`,
				);
			}
			if (full.description.trimEnd().split("\n").at(-1) !== marker) continue;
			if (match) {
				throw new Error("Multiple issues have the same provenance line.");
			}
			match = { id: full.id, identifier: full.identifier };
		}
		if (match) return match;
		throw new Error("No issue has the exact provenance line.");
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		throw new MigrateError(
			`Cannot confirm the earlier create for ${local} in ${project} at ${client.host}. ${reason} ttt will not resend it. Find the original issue in that project (including archived issues) by its final description line "${marker}". Once you have verified which issue was created, record its numeric id and identifier in the row with local: ${local} in ${itsaplanJournalPath()} and rerun. If the instance operator confirms the earlier request did not create an issue, remove only that row's attempted: true and rerun after fixing the cause. Not finding a match is not proof. If neither outcome can be verified, leave the journal unchanged.`,
			"conflict",
		);
	}
}

function planSwitch(
	request: ItsaplanMigrateRequest,
	sources: ItsaplanMigrateSources,
	scaffold: ItsaplanScaffold,
	columns: Map<string, ItsaplanColumn>,
	userMap: Map<string, string>,
	fromType: TaskSourceType,
): PlannedSwitch {
	const { config, localConfig } = sources;
	const name = (status: string | undefined) =>
		status ? (columns.get(status)?.name ?? status) : undefined;
	const old = config.status_transitions;
	const transitions: StatusTransitions = {
		todo: Array.isArray(old?.todo)
			? [...new Set(old.todo.map((n) => name(n) as string))]
			: (name(old?.todo) ?? "Todo"),
		in_progress: name(old?.in_progress) ?? "In Progress",
		done: name(old?.done) ?? "Done",
		...(old?.testing ? { testing: name(old.testing) } : {}),
		...(old?.blocked ? { blocked: name(old.blocked) } : {}),
	};
	if (Array.isArray(transitions.todo) && transitions.todo.length === 1) {
		transitions.todo = transitions.todo[0];
	}
	const next = itsaplanConfig(
		{ baseUrl: request.baseUrl, webUrl: request.webUrl },
		scaffold,
		transitions,
	);
	if (config.priority_order) next.priority_order = config.priority_order;
	const keys = (
		Array.isArray(localConfig.current_user)
			? localConfig.current_user
			: [localConfig.current_user]
	)
		.map((key) => config.users[key]?.id)
		.map((id) => (id ? userMap.get(id) : undefined))
		.map(
			(userId) =>
				Object.entries(next.users).find(([, u]) => u.id === userId)?.[0],
		)
		.filter((key): key is string => Boolean(key));
	const local: LocalConfig = {
		current_user: keys.length === 1 ? keys[0] : keys,
		team: Object.keys(next.teams)[0],
		completion_mode: "simple",
		status_source: localConfig.status_source ?? "remote",
		...(localConfig.labels ? { labels: localConfig.labels } : {}),
		...(localConfig.exclude_labels
			? { exclude_labels: localConfig.exclude_labels }
			: {}),
		...(request.keyEnv !== DEFAULT_ITSAPLAN_KEY_ENV
			? { itsaplan_api_key_env: request.keyEnv }
			: {}),
	};
	return {
		planned_at: new Date().toISOString(),
		by: resolveActor(localConfig),
		cycle_name: `Migrated from ${FROM[fromType]} to ${scaffold.project.name}`,
		statuses: [...columns].map(([from, column]) => ({
			from,
			to: column.name,
		})),
		config: next,
		local,
	};
}

/**
 * cycle.toon, the work orders, then local.toon and config.toon move to the
 * new ids. Each step leaves what an earlier run of the switch did, so a
 * rerun finishes a crashed one; config.toon goes last.
 */
async function applySwitch(
	journal: ItsaplanJournal,
	request: Pick<ItsaplanMigrateRequest, "configPath" | "localPath" | "log">,
): Promise<void> {
	const plan = journal.switch as PlannedSwitch;
	const moves = new Map(
		journal.issues.flatMap((e) =>
			e.id && e.identifier
				? [[e.local, { id: e.id, identifier: e.identifier }] as const]
				: [],
		),
	);
	const statusOf = new Map(plan.statuses.map((s) => [s.from, s.to]));
	const webUrl = plan.config.source?.itsaplan?.web_url;
	const unmoved = <T extends { id: string; sourceType?: string }>(tasks: T[]) =>
		tasks.filter((t) => t.sourceType !== "itsaplan" && moves.has(t.id));

	await writeTickets("migrate", (cycle) => {
		if (!cycle) return null;
		const waiting = unmoved(cycle.tasks);
		if (waiting.length === 0 && cycle.cycleName === plan.cycle_name) {
			return null;
		}
		const tickets: TicketWrite<"migrate">[] = waiting.map((task) => {
			const move = moves.get(task.id) as { id: number; identifier: string };
			return {
				id: task.id,
				fields: {
					id: move.identifier,
					linearId: String(move.id),
					sourceId: String(move.id),
					sourceType: "itsaplan",
					status: statusOf.get(task.status) ?? task.status,
					parentIssueId: task.parentIssueId
						? (moves.get(task.parentIssueId)?.identifier ?? task.parentIssueId)
						: undefined,
					relations: undefined,
					url: webUrl ? `${webUrl}/issue/${move.id}` : undefined,
				},
			};
		});
		return {
			cycle: {
				cycleId: journal.target.project,
				cycleName: plan.cycle_name,
			},
			tickets,
		};
	});
	const left = unmoved((await loadCycleData())?.tasks ?? []);
	if (left.length > 0) {
		throw new MigrateError(
			`cycle.toon still holds ${left.map((t) => t.id).join(", ")} under the old ids after the switch moved them; rerun to finish it.`,
			"conflict",
		);
	}

	const ids = new Map([...moves].map(([local, m]) => [local, m.identifier]));
	const note = `ttt migrate moved the tickets to It's a Plan (${journal.started_at})`;
	const renamed = await renameTickets(ids, note, {
		by: plan.by,
		at: new Date().toISOString(),
	});
	if (renamed.length > 0) {
		request.log(
			`Work orders now naming the It's a Plan ids: ${renamed.join(", ")}`,
		);
	}
	const waiting = await ordersAwaitingRename(ids, note);
	if (waiting.length > 0) {
		throw new MigrateError(
			`Work orders ${waiting.join(", ")} still name the old ids after the switch renamed them; rerun to finish it.`,
			"conflict",
		);
	}

	await writeSwitchedSettings(plan.config, plan.local, request);
	if (
		Array.isArray(plan.local.current_user) &&
		!plan.local.current_user.length
	) {
		request.log(
			"No project member matched current_user: local.toon now tracks all users. Set it with 'ttt init' or by hand.",
		);
	}
	journal.finished_at = new Date().toISOString();
	await writeJournal(journal);
	await removeMarker();
}
