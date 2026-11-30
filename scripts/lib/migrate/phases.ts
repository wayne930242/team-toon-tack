/**
 * The write phases of a migration, in order: labels, issues, parents and
 * comments, relations. Each create goes through createOnce, so a rerun
 * after any failure continues without duplicates.
 */
import { IssueRelationType, type LinearClient } from "@linear/sdk";
import { withRetry } from "../../utils.js";
import type { LocalBoard, LocalIssue } from "../local/types.js";
import {
	createOnce,
	describeRelation,
	type IssueEntry,
	MigrateError,
	type MigrationFile,
	type RelationEntry,
} from "./mapping.js";
import { commentBody } from "./plan.js";
import type { LinearTarget } from "./target.js";

/** What every phase of one run shares. */
export interface MigrationRun {
	client: LinearClient;
	log: (line: string) => void;
	board: LocalBoard;
	issues: LocalIssue[];
	target: LinearTarget;
	states: Map<string, { id: string; name: string }>;
	users: { map: Map<string, string> };
	labelNames: string[];
	mapping: MigrationFile;
	entryOf: (local: string) => IssueEntry;
	/** Created earlier, and edited locally since Linear got it */
	stale: (issue: LocalIssue, entry: IssueEntry | undefined) => boolean;
	/** The estimate Linear takes, or undefined to leave it out */
	estimateOf: (issue: LocalIssue) => number | undefined;
	save: () => Promise<void>;
}

export async function createLabels(run: MigrationRun): Promise<void> {
	const { client, board, mapping, labelNames, target, save } = run;
	for (const label of mapping.labels) {
		if (!labelNames.includes(label.name)) continue;
		const color = board.labels.find((l) => l.name === label.name)?.color;
		await createOnce(
			label,
			() => client.issueLabel(label.id),
			() =>
				client.createIssueLabel({
					id: label.id,
					name: label.name,
					teamId: target.team.id,
					...(color ? { color } : {}),
				}),
			save,
			`label ${label.name}`,
		);
	}
}

export async function createIssues(run: MigrationRun): Promise<void> {
	const { client, issues, mapping, target, states, users, save, log } = run;
	const labelId = (name: string) =>
		mapping.labels.find((l) => l.name === name)?.id as string;
	/** What Linear holds of an issue, parent aside; null clears a field */
	const fieldsOf = (issue: LocalIssue) => ({
		title: issue.title,
		description: issue.description ?? null,
		priority: issue.priority,
		stateId: states.get(issue.state)?.id,
		labelIds: issue.labels.map(labelId),
		assigneeId: (issue.assignee && users.map.get(issue.assignee)) || null,
		estimate: run.estimateOf(issue) ?? null,
	});

	for (const issue of issues) {
		const entry = run.entryOf(issue.identifier);
		await createOnce(
			entry,
			() => client.issue(entry.id),
			() =>
				client.createIssue({
					id: entry.id,
					teamId: target.team.id,
					...fieldsOf(issue),
					createdAt: new Date(issue.created_at),
				}),
			save,
			`${issue.identifier}`,
			() => {
				entry.updated_at = issue.updated_at;
			},
		);
		if (!entry.identifier) {
			entry.identifier = (
				await withRetry(() => client.issue(entry.id))
			).identifier;
			await save();
		}
		if (run.stale(issue, entry)) {
			// Edited locally after an earlier run created it
			const payload = await withRetry(() =>
				client.updateIssue(entry.id, fieldsOf(issue)),
			);
			if (!payload.success) {
				throw new MigrateError(
					`Updating ${entry.identifier} failed: Linear answered success=false.`,
					"refused",
				);
			}
			entry.updated_at = issue.updated_at;
			await save();
			log(`↻ ${issue.identifier} → ${entry.identifier} (updated)`);
		} else {
			log(`✓ ${issue.identifier} → ${entry.identifier}`);
		}
	}
}

export async function linkParentsAndComments(run: MigrationRun): Promise<void> {
	const { client, issues, save, log, entryOf } = run;
	for (const issue of issues) {
		const entry = entryOf(issue.identifier);
		// The parent Linear should hold: the local one, once it is migrated
		const wanted =
			issue.parent && entryOf(issue.parent)?.created ? issue.parent : undefined;
		if (issue.parent && !wanted) {
			log(
				`  ${issue.identifier}: its parent ${issue.parent} is not on the board; left without a parent.`,
			);
		}
		if (wanted !== (entry.parent ?? undefined)) {
			const payload = await withRetry(() =>
				client.updateIssue(entry.id, {
					parentId: wanted ? entryOf(wanted).id : null,
				}),
			);
			if (!payload.success) {
				throw new MigrateError(
					`Setting the parent of ${issue.identifier} failed: Linear answered success=false.`,
					"refused",
				);
			}
			if (wanted) entry.parent = wanted;
			else delete entry.parent;
			await save();
		}
		for (const comment of issue.comments) {
			const c = entry.comments.find((e) => e.local === comment.id);
			if (!c) continue;
			await createOnce(
				c,
				() => client.comment({ id: c.id }),
				() =>
					client.createComment({
						id: c.id,
						issueId: entry.id,
						body: commentBody(issue, comment),
						createdAt: new Date(comment.created_at),
					}),
				save,
				`a comment on ${issue.identifier}`,
			);
		}
	}
}

export async function createRelations(
	run: MigrationRun,
	pending: RelationEntry[],
): Promise<void> {
	const { client, save, log, entryOf } = run;
	for (const rel of pending) {
		const from = entryOf(rel.from);
		const to = entryOf(rel.to);
		if (!from?.created || !to?.created) {
			log(
				`  Skipped ${describeRelation(rel)}: one of its issues is not in Linear.`,
			);
			continue;
		}
		await createOnce(
			rel,
			() => client.issueRelation(rel.id),
			() =>
				client.createIssueRelation({
					id: rel.id,
					issueId: from.id,
					relatedIssueId: to.id,
					type:
						rel.type === "blocks"
							? IssueRelationType.Blocks
							: IssueRelationType.Related,
				}),
			save,
			`relation ${rel.from} ${rel.type} ${rel.to}`,
		);
	}
}
