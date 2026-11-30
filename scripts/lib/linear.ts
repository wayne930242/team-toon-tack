import { type Config, getLinearClient, getTeamId } from "../utils.js";
import { describeError } from "./machine/index.js";

export {
	fetchIssuesPaged,
	ISSUE_PAGE_SIZE,
	MAX_FETCHED_ISSUES,
} from "./linear-paging.js";
export {
	getStatusTransitions,
	/** @deprecated Use targetStatusOf from status-helpers */
	targetStatusOf as mapLocalStatusToLinear,
} from "./status-helpers.js";

export interface WorkflowStateInfo {
	id: string;
	name: string;
	type: string;
}

export async function getWorkflowStates(
	config: Config,
	teamKey: string,
): Promise<WorkflowStateInfo[]> {
	const client = getLinearClient();
	const teamId = getTeamId(config, teamKey);
	const statesData = await client.workflowStates({
		filter: { team: { id: { eq: teamId } } },
	});
	return statesData.nodes.map((s) => ({
		id: s.id,
		name: s.name,
		type: s.type,
	}));
}

export async function updateIssueStatus(
	linearId: string,
	targetStatusName: string,
	config: Config,
	teamKey: string,
): Promise<boolean> {
	try {
		const client = getLinearClient();
		const states = await getWorkflowStates(config, teamKey);
		const targetState = states.find((s) => s.name === targetStatusName);

		if (targetState) {
			const payload = await client.updateIssue(linearId, {
				stateId: targetState.id,
			});
			if (!payload.success) {
				console.error(
					`Failed to update Linear: mutation returned success=false for ${linearId} → ${targetStatusName}`,
				);
				return false;
			}
			return true;
		}
		return false;
	} catch (e) {
		console.error(`Failed to update Linear: ${describeError(e)}`);
		return false;
	}
}
