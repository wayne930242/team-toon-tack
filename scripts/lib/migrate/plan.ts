/**
 * What a migration will create: the mapping entries for labels, issues,
 * comments, and relations, and the work orders it renames.
 */
import { randomUUID } from "node:crypto";
import type { LocalIssue } from "../local/types.js";
import { hasLeft } from "../order/model.js";
import { listOrders } from "../order/store.js";
import type { WorkOrder } from "../order/types.js";
import {
	describeRelation,
	MigrateError,
	type MigrationFile,
	type RelationEntry,
} from "./mapping.js";
import type { MigrationRun } from "./phases.js";
import { allowedEstimates, type LinearTarget } from "./target.js";

/** Blocks and related relations, one per pair; blocked_by is the other side. */
export function collectRelations(
	issues: LocalIssue[],
): { from: string; to: string; type: "blocks" | "related" }[] {
	const seen = new Set<string>();
	const relations: { from: string; to: string; type: "blocks" | "related" }[] =
		[];
	const known = new Set(issues.map((i) => i.identifier));
	for (const issue of issues) {
		for (const rel of issue.relations) {
			if (!known.has(rel.issue)) continue;
			let from = issue.identifier;
			let to = rel.issue;
			let type: "blocks" | "related" = "blocks";
			if (rel.type === "blocked_by") {
				[from, to] = [rel.issue, issue.identifier];
			} else if (rel.type === "related") {
				type = "related";
				[from, to] = [issue.identifier, rel.issue].sort();
			}
			const key = `${type}:${from}:${to}`;
			if (seen.has(key)) continue;
			seen.add(key);
			relations.push({ from, to, type });
		}
	}
	return relations;
}

export function commentBody(
	issue: LocalIssue,
	comment: LocalIssue["comments"][0],
) {
	const who = comment.user ? `${comment.user}, ` : "";
	return `*${who}${comment.created_at.slice(0, 10)}, from local ${issue.identifier}:*\n\n${comment.body}`;
}

/** Add entries for whatever the mapping does not cover yet. */
export function extendMapping(
	mapping: MigrationFile,
	issues: LocalIssue[],
	labelNames: string[],
	target: LinearTarget,
): void {
	for (const name of labelNames) {
		const same = target.labels.filter(
			(l) => l.name.toLowerCase() === name.toLowerCase(),
		);
		const entry = mapping.labels.find((l) => l.name === name);
		if (entry) {
			if (!entry.created) {
				// Ours, from an attempt whose answer was lost; or one someone
				// made in Linear since, which Linear would not take twice
				const ours = same.find((l) => l.id === entry.id);
				if (ours) {
					entry.created = true;
				} else if (same.length > 0) {
					entry.id = same[0].id;
					entry.existing = true;
					entry.created = true;
				}
			}
			continue;
		}
		const existing = same[0];
		mapping.labels.push({
			name,
			id: existing?.id ?? randomUUID(),
			existing: Boolean(existing),
			attempted: false,
			created: Boolean(existing),
		});
	}
	for (const issue of issues) {
		let entry = mapping.issues.find((e) => e.local === issue.identifier);
		if (!entry) {
			entry = {
				local: issue.identifier,
				id: randomUUID(),
				attempted: false,
				created: false,
				comments: [],
			};
			mapping.issues.push(entry);
		}
		for (const comment of issue.comments) {
			if (!entry.comments.some((c) => c.local === comment.id)) {
				entry.comments.push({
					local: comment.id,
					id: randomUUID(),
					attempted: false,
					created: false,
				});
			}
		}
	}
	for (const rel of collectRelations(issues)) {
		if (
			mapping.relations.some(
				(r) => r.from === rel.from && r.to === rel.to && r.type === rel.type,
			)
		) {
			continue;
		}
		mapping.relations.push({
			...rel,
			id: randomUUID(),
			attempted: false,
			created: false,
		});
	}
}

/**
 * Orders holding tickets this migration renames. Refuses when an order still
 * working a ticket names an id that is neither on the board nor migrated:
 * after the switch `ttt order` would look it up in Linear and could act on
 * an unrelated issue there.
 */
export function checkOrders(
	orders: WorkOrder[],
	issues: LocalIssue[],
	mapping: MigrationFile,
): WorkOrder[] {
	const known = new Set([
		...issues.map((i) => i.identifier),
		...mapping.issues.filter((e) => e.identifier).map((e) => e.local),
	]);
	const dangling = orders.flatMap((order) =>
		order.stage === "closed"
			? []
			: order.tickets
					.filter((t) => !known.has(t.id) && !hasLeft(t) && t.state !== "done")
					.map((t) => `${t.id} (${order.id})`),
	);
	if (dangling.length > 0) {
		throw new MigrateError(
			`Work orders still work tickets that are not on the local board: ${dangling.join(", ")}. After the switch, ttt order would look these ids up in Linear. Drop them first ('ttt order drop <order> <ticket> --reason ...').`,
		);
	}
	return orders.filter((order) => order.tickets.some((t) => known.has(t.id)));
}

/**
 * Print the plan, for a dry run and a real one alike. Returns the relations
 * still to create: those not created yet that the board still has.
 */
export async function printPlan(
	run: MigrationRun,
	users: { unmatched: string[]; ambiguous: string[] },
	dryRun: boolean,
): Promise<RelationEntry[]> {
	const { board, issues, target, states, mapping, labelNames, log } = run;
	log(
		`Local board ${board.team.key} (${issues.length} issues) → Linear team ${target.team.key} (${target.team.name})`,
	);
	log(
		`States: ${board.statuses.map((s) => `${s.name} → ${states.get(s.name)?.name}`).join(", ")}`,
	);
	if (labelNames.length > 0) {
		log(
			`Labels: ${mapping.labels
				.filter((l) => labelNames.includes(l.name))
				.map(
					(l) =>
						`${l.name} (${l.existing ? "exists" : l.created ? "created" : "create"})`,
				)
				.join(", ")}`,
		);
	}
	if (users.unmatched.length > 0) {
		log(
			`No Linear user for ${users.unmatched.join(", ")}: their issues go in unassigned.`,
		);
	}
	for (const line of users.ambiguous) {
		log(
			`Several Linear users share a name: ${line}. Their issues go in unassigned; set the user's email in config.toon to pick one.`,
		);
	}
	const dated = issues.filter(
		(i) => i.started_at || i.completed_at || i.canceled_at,
	);
	const linearSets = [
		issues.some((i) => i.creator)
			? "the creator of every issue (the API key's user)"
			: "",
		dated.length > 0
			? `the started, completed, and canceled dates of ${dated.map((i) => i.identifier).join(", ")} (the time of the migration)`
			: "",
	].filter(Boolean);
	if (linearSets.length > 0) {
		log(
			`Not carried over, Linear sets them itself: ${linearSets.join("; ")}. The local board keeps the originals.`,
		);
	}
	if (issues.some((i) => i.cycle)) {
		log("Cycles are not carried over: Linear cycles are dated per team.");
	}
	const allowed = allowedEstimates(target.team.estimation);
	const offScale = issues.filter((i) => run.estimateOf(i) !== i.estimate);
	if (offScale.length > 0) {
		const scale =
			allowed && allowed.length > 0
				? `takes ${target.team.estimation.type} estimates ${allowed.join(", ")}`
				: "does not use estimates";
		log(
			`Team ${target.team.key} ${scale}; these estimates are left out (the local board keeps them): ${offScale.map((i) => `${i.identifier} (${i.estimate})`).join(", ")}`,
		);
	}
	const orders = checkOrders(await listOrders(), issues, mapping);
	if (orders.length > 0) {
		log(
			`Work orders that switch to the Linear ids: ${orders.map((o) => `${o.id}${o.handed_off ? " (handed off: its writer's copy keeps the local ids)" : ""}`).join(", ")}`,
		);
	}
	const describeAssignee = (id: string) => {
		const linearId = run.users.map.get(id);
		const user = target.users.find((u) => u.id === linearId);
		return user
			? `${id} → ${user.name ?? user.displayName ?? user.email}`
			: `${id} → unassigned`;
	};
	for (const issue of issues) {
		const entry = run.entryOf(issue.identifier);
		const parts = [
			states.get(issue.state)?.name,
			issue.labels.length > 0 ? `labels ${issue.labels.join(", ")}` : "",
			issue.assignee ? `assignee ${describeAssignee(issue.assignee)}` : "",
			issue.parent ? `parent ${issue.parent}` : "",
			issue.comments.length > 0 ? `${issue.comments.length} comment(s)` : "",
		].filter(Boolean);
		const done = entry.created
			? `${run.stale(issue, entry) ? "update" : "already"} ${entry.identifier ?? "created"}`
			: dryRun
				? "would create"
				: "create";
		log(
			`  ${issue.identifier} "${issue.title}" → ${done} (${parts.join("; ")})`,
		);
	}
	// A relation not created yet is created only while the board still has it
	const relationKey = (r: { from: string; to: string; type: string }) =>
		`${r.type}:${r.from}:${r.to}`;
	const onBoard = new Set(collectRelations(issues).map(relationKey));
	const relations = mapping.relations.filter((r) => !r.created);
	const pending = relations.filter((r) => onBoard.has(relationKey(r)));
	const gone = relations.filter((r) => !onBoard.has(relationKey(r)));
	if (pending.length > 0) {
		log(`Relations: ${pending.map(describeRelation).join(", ")}`);
	}
	if (gone.length > 0) {
		log(
			`Relations no longer on the board, skipped: ${gone.map(describeRelation).join(", ")}`,
		);
	}
	return pending;
}
