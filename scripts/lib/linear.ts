import { type Config, getLinearClient, getTeamId } from "../utils.js";

export {
	fetchIssuesPaged,
	ISSUE_PAGE_SIZE,
	MAX_FETCHED_ISSUES,
} from "./linear-paging.js";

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
