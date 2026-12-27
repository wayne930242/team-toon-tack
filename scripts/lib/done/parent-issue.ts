/**
 * Parent issue update logic for Linear
 */

import type { LinearClient } from "@linear/sdk";
import type { Config, QaPmTeamConfig } from "../../utils.js";
import { getLinearClient } from "../../utils.js";
import { findLinearIssue } from "../adapters/linear-adapter.js";
import { getWorkflowStates } from "../linear.js";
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

export async function findUnfinishedSiblings(
	client: LinearClient,
	parentId: string,
	childIssueId: string,
	handoffStatuses: readonly string[],
): Promise<string[]> {
	const children = await client.issues({
		filter: { parent: { id: { eq: parentId } } },
		first: 250,
	});
	const childStates = await Promise.all(
		children.nodes.map(async (child) => {
			const state = await child.state;
			return {
				identifier: child.identifier,
				state: state ? { name: state.name, type: state.type } : undefined,
			};
		}),
	);
	return listUnfinishedSiblings(childStates, childIssueId, handoffStatuses);
}

/** True, and said, when the parent was canceled or is a duplicate: it stays so. */
async function parentDropped(
	parentIssue: NonNullable<Awaited<ReturnType<typeof findLinearIssue>>>,
): Promise<boolean> {
	const state = await parentIssue.state;
	if (closedAs(state?.type) !== "dropped") return false;
	console.log(
		`Linear: Parent ${parentIssue.identifier} unchanged (${state?.name})`,
	);
	return true;
}

/** Linear answers a move it did not make with success=false. */
async function moveParent(client: LinearClient, id: string, stateId: string) {
	const { success } = await client.updateIssue(id, { stateId });
	if (!success) {
		throw new Error(`Linear mutation returned success=false for ${id}`);
	}
}

/**
 * Update parent issue to a specific status once all its sub-issues are finished
 */
export async function updateParentStatus(
	parentIssueId: string,
	childIssueId: string,
	targetStatus: string,
	_qaPmTeams: QaPmTeamConfig[] | undefined,
	config: Config,
): Promise<ParentUpdateResult> {
	try {
		const client = getLinearClient();
		const parentIssue = await findLinearIssue(client, parentIssueId);

		if (!parentIssue || (await parentDropped(parentIssue))) {
			return { success: false };
		}

		const parentTeam = await parentIssue.team;
		if (!parentTeam) {
			return { success: false };
		}

		// Find the matching team configuration
		const teamEntries = Object.entries(config.teams);
		const matchingTeamEntry = teamEntries.find(
			([_, t]) => t.id === parentTeam.id,
		);

		if (!matchingTeamEntry) {
			return { success: false };
		}

		const [parentTeamKey] = matchingTeamEntry;

		// Get workflow states for the parent's team
		const parentStates = await getWorkflowStates(config, parentTeamKey);
		const targetState = parentStates.find((s) => s.name === targetStatus);

		if (!targetState) {
			return { success: false };
		}

		const unfinishedChildren = await findUnfinishedSiblings(
			client,
			parentIssue.id,
			childIssueId,
			[],
		);
		if (unfinishedChildren.length > 0) {
			return { success: false, unfinishedChildren };
		}

		// Update the parent issue
		await moveParent(client, parentIssue.id, targetState.id);

		return { success: true, status: targetStatus };
	} catch (error) {
		console.error(`Failed to update parent issue: ${describeError(error)}`);
		return { success: false };
	}
}

/**
 * Update parent issue to testing status (uses QA team config) once all its
 * sub-issues are finished or handed off to testing
 */
export async function updateParentToTesting(
	parentIssueId: string,
	childIssueId: string,
	qaPmTeams: QaPmTeamConfig[],
	config: Config,
	devTestingStatus: string | undefined,
): Promise<ParentUpdateResult> {
	try {
		const client = getLinearClient();
		const parentIssue = await findLinearIssue(client, parentIssueId);

		if (!parentIssue || (await parentDropped(parentIssue))) {
			return { success: false };
		}

		const parentTeam = await parentIssue.team;
		if (!parentTeam) {
			return { success: false };
		}

		// Find the matching QA/PM team configuration
		const teamEntries = Object.entries(config.teams);
		const matchingTeamEntry = teamEntries.find(
			([_, t]) => t.id === parentTeam.id,
		);

		if (!matchingTeamEntry) {
			return { success: false };
		}

		const [parentTeamKey] = matchingTeamEntry;

		// Find the QA/PM team config for this parent's team
		const qaPmConfig = qaPmTeams.find((qp) => qp.team === parentTeamKey);

		if (!qaPmConfig) {
			// Parent's team is not in the configured QA/PM teams
			return { success: false };
		}

		// Get workflow states for the parent's team
		const parentStates = await getWorkflowStates(config, parentTeamKey);
		const testingState = parentStates.find(
			(s) => s.name === qaPmConfig.testing_status,
		);

		if (!testingState) {
			return { success: false };
		}

		const handoffStatuses = qaPmTeams.map((qp) => qp.testing_status);
		if (devTestingStatus) {
			handoffStatuses.push(devTestingStatus);
		}
		const unfinishedChildren = await findUnfinishedSiblings(
			client,
			parentIssue.id,
			childIssueId,
			handoffStatuses,
		);
		if (unfinishedChildren.length > 0) {
			return { success: false, unfinishedChildren };
		}

		// Update the parent issue
		await moveParent(client, parentIssue.id, testingState.id);

		return { success: true, testingStatus: qaPmConfig.testing_status };
	} catch (error) {
		console.error(`Failed to update parent issue: ${describeError(error)}`);
		return { success: false };
	}
}
