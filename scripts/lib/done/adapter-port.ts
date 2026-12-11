import type { QaPmTeamConfig } from "../../utils.js";
import { createAdapter } from "../adapters/index.js";
import { decodeWireId } from "../adapters/plane/ids.js";
import { strict } from "../adapters/plane/urls.js";
import { classify, failedWrite } from "../machine/index.js";
import { listUnfinishedSiblings } from "./parent-issue.js";
import type {
	CompletionContext,
	CompletionPort,
	ParentUpdateResult,
} from "./types.js";

export function adapterCompletionPort(
	context: CompletionContext,
): CompletionPort {
	const { config, localConfig } = context;
	const adapter = createAdapter(config);
	const name = "Plane";
	const unchanged = (id: string, reason: string): ParentUpdateResult => {
		console.log(`${name}: Parent ${strict(id)} unchanged (${strict(reason)})`);
		return { success: false };
	};
	const moveParent = async (
		parentId: string,
		childId: string,
		target:
			| { status: string }
			| { teams: QaPmTeamConfig[]; devStatus?: string },
	): Promise<ParentUpdateResult> => {
		try {
			const parent = await adapter.searchIssue(parentId);
			if (!parent) return unchanged(parentId, "parent is not at Plane");
			const { project } = decodeWireId(parent.sourceId);
			const team = Object.keys(config.teams).find(
				(key) => config.teams[key].id === project,
			);
			if (!team)
				return unchanged(parentId, "parent is not in a configured project");
			const status =
				"status" in target
					? target.status
					: target.teams.find((qa) => qa.team === team)?.testing_status;
			if (!status)
				return unchanged(parentId, "parent project is not a QA/PM destination");
			const state = (await adapter.getStatuses(project)).find(
				(value) => value.name === status,
			);
			if (!state) return unchanged(parentId, `project has no state ${status}`);
			const result = await adapter.childrenComplete?.(parent.sourceId);
			if (!result?.complete)
				return unchanged(
					parentId,
					result?.reason ?? "cannot confirm every sub-issue is visible",
				);
			const handoffStatuses =
				"teams" in target
					? [
							target.devStatus,
							...target.teams.map((qa) => qa.testing_status),
						].filter((value): value is string => !!value)
					: [];
			const remaining = listUnfinishedSiblings(
				result.children.map((child) => ({
					identifier: child.id,
					state: child.statusType
						? { name: child.status, type: child.statusType }
						: undefined,
				})),
				childId,
				handoffStatuses,
			);
			if (remaining.length)
				return { success: false, unfinishedChildren: remaining.map(strict) };
			const write = await adapter.updateIssueStatus(parent.sourceId, state.id);
			if (!write.success) {
				console.error(
					`Failed to update parent issue: ${strict(write.error ?? "Plane refused the update")}`,
				);
				return { success: false };
			}
			return {
				success: true,
				status,
				testingStatus: "teams" in target ? status : undefined,
			};
		} catch (error) {
			console.error(
				`Failed to update parent issue: ${strict(classify(error).message)}`,
			);
			return { success: false };
		}
	};
	return {
		name,
		noParent: (childId) => {
			console.log(
				`${name}: No resolved parent for ${strict(childId)}; no parent moved.`,
			);
		},
		moveTo: async (task, status) => {
			try {
				const project = config.teams[localConfig.team]?.id;
				const state =
					project &&
					(await adapter.getStatuses(project)).find(
						(value) => value.name === status,
					);
				return state
					? await adapter.updateIssueStatus(
							task.sourceId ?? task.linearId,
							state.id,
						)
					: {
							success: false,
							errorCode: "not_found",
							error: `Project has no state ${strict(status)}`,
						};
			} catch (error) {
				return failedWrite(error);
			}
		},
		updateParentStatus: (parent, child, status) =>
			moveParent(parent, child, { status }),
		updateParentToTesting: (parent, child, teams, devStatus) =>
			moveParent(parent, child, { teams, devStatus }),
	};
}
