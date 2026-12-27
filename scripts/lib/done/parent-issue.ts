/**
 * The parent of a ticket `ttt done` completes on Linear: it moves along
 * once every other sub-issue is finished.
 */

import type { Config } from "../../utils.js";
import type { LinearAdapter } from "../adapters/linear-adapter.js";
import { describeError } from "../machine/index.js";
import { closedAs } from "../ticket-state.js";
import type { ParentUpdateResult } from "./types.js";

export interface ChildIssueState {
	identifier: string;
	state?: { name: string; type: string };
}

/**
 * Sub-issues other than the completing one that are still unfinished.
 * A sub-issue is finished once its state is closed (closedAs), or once it
 * sits in one of the hand-off statuses (e.g. Testing).
 */
export function listUnfinishedSiblings(
	children: ChildIssueState[],
	childIssueId: string,
	handoffStatuses: readonly string[],
): string[] {
	return children
		.filter((child) => child.identifier !== childIssueId)
		.filter(
			(child) =>
				!child.state ||
				!(
					closedAs(child.state.type) !== null ||
					handoffStatuses.includes(child.state.name)
				),
		)
		.map((child) => child.identifier);
}

export interface ParentMove {
	parentId: string;
	/** The completing sub-issue */
	childId: string;
	/** The status for a parent of this team; undefined leaves it */
	statusFor: (teamKey: string) => string | undefined;
	/** Statuses that count a sub-issue as finished though it is open */
	handoffStatuses: readonly string[];
}

/** Move the parent, unless it was dropped or another sub-issue is open. */
export async function updateParent(
	adapter: LinearAdapter,
	config: Config,
	{ parentId, childId, statusFor, handoffStatuses }: ParentMove,
): Promise<ParentUpdateResult> {
	try {
		const parent = await adapter.readState({ identifier: parentId });
		if (!parent) return { success: false };
		if (closedAs(parent.state?.type) === "dropped") {
			console.log(
				`Linear: Parent ${parent.identifier} unchanged (${parent.state?.name})`,
			);
			return { success: false };
		}

		const { teamId } = parent;
		const team = Object.entries(config.teams).find(([, t]) => t.id === teamId);
		const status = team && statusFor(team[0]);
		if (!teamId || !status) return { success: false };
		const target = (await adapter.getStatuses(teamId)).find(
			(s) => s.name === status,
		);
		if (!target) return { success: false };

		const unfinishedChildren = listUnfinishedSiblings(
			await adapter.readChildStates(parent.id),
			childId,
			handoffStatuses,
		);
		if (unfinishedChildren.length > 0) {
			return { success: false, unfinishedChildren };
		}

		const moved = await adapter.updateIssueStatus(parent.id, target.id);
		if (!moved.success) throw new Error(moved.error);
		return { success: true, status };
	} catch (error) {
		console.error(`Failed to update parent issue: ${describeError(error)}`);
		return { success: false };
	}
}
