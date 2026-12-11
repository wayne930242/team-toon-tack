/**
 * The claim protocol on a forge, where an issue's status is a label and
 * nothing offers compare-and-set. The claim adds the in-progress label and
 * the claimer as an assignee (keeping the other assignees), then reads the
 * issue again: it holds only when that read shows the label, the claimer,
 * and nobody else who was not assigned before (G1). Another new assignee is
 * a second claimer: this claimer takes back its own assignment and the
 * claim is contested; the label stays, since the other claimer added it too.
 * A claim the forge kept only in part (the label without the claimer: GitHub
 * drops an assignee without access silently, or the write failed) takes
 * back what it added and is refused (G2), so a claim that exits 0 is one the
 * forge holds.
 * With reads that see completed writes, two claimers that interleave both
 * see each other and both back off, or the later one sees the earlier one.
 */

import { classify, type ErrorCode } from "../../machine/index.js";
import type { ClaimOutcome } from "../types.js";

/** The issue as the claim reads it. */
export interface ClaimRead {
	open: boolean;
	labels: string[];
	assignees: string[];
}

/** The reads and writes the protocol makes on one issue. */
export interface ForgeClaimIssue {
	read(): Promise<ClaimRead | null>;
	addLabel(name: string): Promise<void>;
	removeLabel(name: string): Promise<void>;
	addAssignee(login: string): Promise<void>;
	removeAssignee(login: string): Promise<void>;
	/** Roll back acknowledged changes when the provider needs fresh, validated reads independent of claim eligibility. */
	compensate?(): Promise<void>;
}

export interface ClaimRules {
	/** The forge's name in messages */
	forge: string;
	/** The in-progress label, as the repo spells it */
	label: string;
	/** The claimer's login */
	me: string;
	/** Labels that mean the ticket moved past in progress (in review) */
	pastLabels: string[];
	/** The forge keeps one assignee per issue (GitLab Free) */
	singleAssignee?: boolean;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const has = (list: string[], name: string) => list.some((x) => same(x, name));
const reasonOf = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

/** Who an issue is assigned to, for a refusal. */
function owners(assignees: string[]): string {
	return assignees.length > 0
		? `assigned to ${assignees.join(", ")}`
		: "unassigned";
}

export async function claimOnForge(
	issue: ForgeClaimIssue,
	rules: ClaimRules,
): Promise<ClaimOutcome> {
	const { label, me } = rules;
	const before = await issue.read();
	if (!before) return { kind: "refused", reason: "not found at the source" };
	if (!before.open) return { kind: "refused", reason: "it is closed" };
	const past = rules.pastLabels.find((l) => has(before.labels, l));
	if (past) return { kind: "refused", reason: `it is already ${past}` };
	const mine = has(before.assignees, me);
	const hadLabel = has(before.labels, label);
	if (hadLabel && mine) {
		return { kind: "reclaimed", assignees: before.assignees };
	}
	if (hadLabel) {
		return {
			kind: "refused",
			reason: `it is already ${label} (${owners(before.assignees)})`,
		};
	}
	if (rules.singleAssignee && before.assignees.some((a) => !same(a, me))) {
		return {
			kind: "refused",
			reason: `it is ${owners(before.assignees)}, and this forge keeps one assignee: claiming would replace them`,
		};
	}

	// Take back what this claim added and is still there (G2). The label
	// stays when another claimer was assigned meanwhile: it is theirs now
	const newcomerIn = (read: ClaimRead | null) =>
		read?.assignees.find((a) => !same(a, me) && !has(before.assignees, a));
	const undo = async (current: ClaimRead | null) => {
		if (!current || has(current.labels, label)) {
			if (!newcomerIn(await issue.read())) await issue.removeLabel(label);
		}
		if (!mine && (!current || has(current.assignees, me))) {
			await issue.removeAssignee(me);
		}
	};
	// The refusal keeps the class of the failure that caused it, through
	// the rollback, whether or not the rollback works
	const refuse = async (
		reason: string,
		current: ClaimRead | null,
		errorCode?: ErrorCode,
	) => {
		const code = errorCode ? { errorCode } : {};
		try {
			if (issue.compensate) await issue.compensate();
			else await undo(current);
		} catch (error) {
			return {
				kind: "refused" as const,
				reason: `${reason}; taking the claim back failed too (${reasonOf(error)}): check the issue's label and assignees`,
				...code,
			};
		}
		return { kind: "refused" as const, reason, ...code };
	};

	let labelled = false;
	try {
		await issue.addLabel(label);
		labelled = true;
		if (!mine) await issue.addAssignee(me);
	} catch (error) {
		if (!labelled)
			return {
				kind: "refused",
				reason: reasonOf(error),
				errorCode: classify(error).code,
			};
		return refuse(
			reasonOf(error),
			issue.compensate ? null : await issue.read().catch(() => null),
			classify(error).code,
		);
	}

	let after: ClaimRead | null;
	try {
		after = await issue.read();
	} catch (error) {
		if (!issue.compensate) throw error;
		return refuse(reasonOf(error), null, classify(error).code);
	}
	if (!after) return { kind: "refused", reason: "it is gone at the source" };
	const newcomer = newcomerIn(after);
	if (newcomer) {
		if (!mine) await issue.removeAssignee(me);
		return { kind: "contested", by: newcomer };
	}
	if (!has(after.assignees, me)) {
		return refuse(
			`${rules.forge} did not keep ${me} as an assignee (a login without access to the repo is dropped silently)`,
			after,
		);
	}
	if (!has(after.labels, label)) {
		return refuse(
			`the "${label}" label is gone from the issue (someone took it off)`,
			after,
		);
	}
	return { kind: "claimed", assignees: after.assignees };
}
