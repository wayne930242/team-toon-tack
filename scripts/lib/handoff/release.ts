/**
 * `ttt handoff --release`: the poster gives its claim back after the post.
 * H1: the release takes off only the poster's assignment, reads the issue
 * again, and takes the in-progress label off only when nobody else is
 * assigned, so a claimer that came meanwhile keeps a claim the forge shows.
 * Then it reads once more: the release holds when the poster is gone from
 * the assignees and, with nobody left, the label is gone too.
 */
import type { ClaimRead, ForgeClaimIssue } from "../adapters/forge/claim.js";
import { classify, type ErrorCode } from "../machine/index.js";

export type ReleaseOutcome =
	| { kind: "released"; assignees: string[]; labelKept: boolean }
	| { kind: "refused"; reason: string; errorCode?: ErrorCode };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const has = (list: string[], name: string) => list.some((x) => same(x, name));
const reasonOf = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

/** Release `me`'s claim of the issue; `label` is the in-progress label. */
export async function releaseOnForge(
	issue: ForgeClaimIssue,
	rules: { label: string; me: string },
): Promise<ReleaseOutcome> {
	const { label, me } = rules;
	try {
		const before = await issue.read();
		if (!before) return { kind: "refused", reason: "not found at the source" };
		if (!has(before.assignees, me)) {
			return {
				kind: "refused",
				reason: `${me} is not assigned to it, so there is no claim to release`,
			};
		}
		await issue.removeAssignee(me);
		const between: ClaimRead | null = await issue.read();
		if (!between)
			return { kind: "refused", reason: "it is gone at the source" };
		const others = between.assignees.filter((a) => !same(a, me));
		if (others.length === 0 && has(between.labels, label)) {
			await issue.removeLabel(label);
		}
		const after = await issue.read();
		if (!after) return { kind: "refused", reason: "it is gone at the source" };
		if (has(after.assignees, me)) {
			return {
				kind: "refused",
				reason: `the source still lists ${me} as an assignee`,
			};
		}
		const left = after.assignees.filter((a) => !same(a, me));
		if (left.length === 0 && has(after.labels, label)) {
			return {
				kind: "refused",
				reason: `the "${label}" label is still on it with nobody assigned`,
			};
		}
		return {
			kind: "released",
			assignees: after.assignees,
			labelKept: has(after.labels, label),
		};
	} catch (error) {
		return {
			kind: "refused",
			reason: reasonOf(error),
			errorCode: classify(error).code,
		};
	}
}
