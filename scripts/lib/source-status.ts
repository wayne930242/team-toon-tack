/**
 * Move tickets to a named status at the source, with every way it can fail
 * reported as a reason instead of thrown or swallowed. `ttt claim` and
 * `ttt status --set` change cycle.toon only after the source took the move.
 */
import type { Config, LocalConfig } from "../utils.js";
import {
	createAdapter,
	type SourceStatus,
	type TaskSourceAdapter,
} from "./adapters/index.js";
import { classify, type ErrorCode, writeErrorCode } from "./machine/index.js";

export interface SourceTarget {
	adapter: TaskSourceAdapter;
	status: SourceStatus;
	/** Every status of the team at the source */
	statuses: SourceStatus[];
}

export type Outcome<T> =
	| { ok: true; value: T }
	| { ok: false; reason: string; errorCode?: ErrorCode };

const reasonOf = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

/** Find `statusName` among the team's statuses at the source. */
export async function resolveSourceTarget(
	config: Config,
	localConfig: LocalConfig,
	statusName: string,
): Promise<Outcome<SourceTarget>> {
	const teamId = config.teams[localConfig.team]?.id;
	if (!teamId) {
		return {
			ok: false,
			reason: `team "${localConfig.team}" from local.toon is not in config.toon`,
			errorCode: "not_found",
		};
	}
	try {
		const adapter = createAdapter(config);
		const statuses = await adapter.getStatuses(teamId);
		const status = statuses.find((s) => s.name === statusName);
		if (!status) {
			return {
				ok: false,
				reason: `the source has no status "${statusName}" (it has ${statuses.map((s) => s.name).join(", ") || "none"})`,
				errorCode: "not_found",
			};
		}
		return { ok: true, value: { adapter, status, statuses } };
	} catch (error) {
		return {
			ok: false,
			reason: `cannot read the statuses: ${reasonOf(error)}`,
			errorCode: classify(error).code,
		};
	}
}

/** Move one ticket to the target status. */
export async function writeSourceStatus(
	target: SourceTarget,
	sourceId: string,
	assigneeIds?: string[],
): Promise<Outcome<undefined>> {
	try {
		const result = assigneeIds
			? await target.adapter.moveWithAssignees?.(
					sourceId,
					target.status.id,
					assigneeIds,
				)
			: await target.adapter.updateIssueStatus(sourceId, target.status.id);
		if (!result)
			return {
				ok: false,
				reason: "the source cannot assign and move a ticket together",
			};
		return result.success
			? { ok: true, value: undefined }
			: {
					ok: false,
					reason: result.error ?? "the source refused the move",
					errorCode: writeErrorCode(result),
				};
	} catch (error) {
		return {
			ok: false,
			reason: reasonOf(error),
			errorCode: classify(error).code,
		};
	}
}
