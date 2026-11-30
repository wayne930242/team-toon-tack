import { type Config, getLinearClient, getTeamId } from "../utils.js";
import type { SourceWrite } from "./adapters/types.js";
import { describeError, failedWrite } from "./machine/index.js";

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
): Promise<SourceWrite> {
	try {
		const client = getLinearClient();
		const states = await getWorkflowStates(config, teamKey);
		const targetState = states.find((s) => s.name === targetStatusName);

		if (!targetState) {
			return {
				success: false,
				error: `Linear has no status "${targetStatusName}"`,
				errorCode: "not_found",
			};
		}
		const payload = await client.updateIssue(linearId, {
			stateId: targetState.id,
		});
		if (!payload.success) {
			const error = `mutation returned success=false for ${linearId} → ${targetStatusName}`;
			console.error(`Failed to update Linear: ${error}`);
			return { success: false, error, errorCode: "refused" };
		}
		return { success: true };
	} catch (e) {
		console.error(`Failed to update Linear: ${describeError(e)}`);
		return failedWrite(e);
	}
}
