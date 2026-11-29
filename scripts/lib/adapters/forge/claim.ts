/**
 * The claim protocol on a forge, where an issue's status is a label and
 * nothing offers compare-and-set. The claim adds the in-progress label and
 * the claimer as an assignee (keeping the other assignees), then reads the
 * issue again: it holds only when that read shows the label, the claimer,
 * and nobody else who was not assigned before (G1). Another new assignee is
 * a second claimer: this claimer takes back its own assignment and the
 * claim is contested; the label stays, since the other claimer added it too.
 * With reads that see completed writes, two claimers that interleave both
 * see each other and both back off, or the later one sees the earlier one.
 */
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
}

export interface ClaimRules {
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

	try {
		await issue.addLabel(label);
		if (!mine) await issue.addAssignee(me);
	} catch (error) {
		return { kind: "refused", reason: reasonOf(error) };
	}

	const after = await issue.read();
	if (!after) return { kind: "refused", reason: "it is gone at the source" };
	const newcomer = after.assignees.find(
		(a) => !same(a, me) && !has(before.assignees, a),
	);
	if (newcomer) {
		if (!mine) await issue.removeAssignee(me);
		return { kind: "contested", by: newcomer };
	}
	return { kind: "claimed", assignees: after.assignees };
}
