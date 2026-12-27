/**
 * Linear completion handler
 */

import { type CompletionMode, getTeamId } from "../../utils.js";
import { LinearAdapter } from "../adapters/linear-adapter.js";
import type { SourceWrite } from "../adapters/types.js";
import {
	describeError,
	failedWrite,
	writeErrorCode,
} from "../machine/index.js";
import { closedAs, getStatusTransitions } from "../ticket-state.js";
import { commentMissing, postCompletionComment } from "./comment.js";
import { updateParent } from "./parent-issue.js";
import type {
	CompletionContext,
	CompletionResult,
	ParentUpdateResult,
} from "./types.js";

/** The writes a completion makes at Linear; injectable so tests need no network. */
export interface CompletionDeps {
	/** Move the ticket to one of its team's statuses, by name */
	updateIssueStatus: (linearId: string, status: string) => Promise<SourceWrite>;
	/** Hand the parent to its QA team's testing status */
	updateParentToTesting: () => Promise<ParentUpdateResult>;
}

type Failure = Extract<CompletionResult, { success: false }>;

const STRICT_FALLBACK_HINT =
	'completion_mode is upstream_strict; set it to "upstream_not_strict" or "simple" (ttt config) to keep Done';

/** The testing status of the dev team, where one is configured. */
const devTestingOf = ({ config, localConfig }: CompletionContext) =>
	localConfig.dev_testing_status || getStatusTransitions(config).testing;

/** The parent to hand to a QA team, where any is configured. */
const qaParentOf = ({ task, localConfig }: CompletionContext) =>
	localConfig.qa_pm_teams?.length ? task.parentIssueId : undefined;

function linearDeps(
	adapter: LinearAdapter,
	context: CompletionContext,
): CompletionDeps & { updateParentToDone: () => Promise<ParentUpdateResult> } {
	const { task, config, localConfig } = context;
	const parent = { parentId: task.parentIssueId ?? "", childId: task.id };
	const qaTeams = localConfig.qa_pm_teams ?? [];
	const devTesting = devTestingOf(context);
	return {
		updateIssueStatus: async (linearId, status) => {
			try {
				const teamId = getTeamId(config, localConfig.team);
				const states = await adapter.getStatuses(teamId);
				const target = states.find((s) => s.name === status);
				if (!target) return { success: false, errorCode: "not_found" };
				const write = await adapter.updateIssueStatus(linearId, target.id);
				if (!write.success) {
					// Without a code Linear answered, and did not make the move
					const why = write.errorCode
						? write.error
						: `mutation returned success=false for ${linearId} → ${status}`;
					console.error(`Failed to update Linear: ${why}`);
				}
				return write;
			} catch (e) {
				console.error(`Failed to update Linear: ${describeError(e)}`);
				return failedWrite(e);
			}
		},
		updateParentToDone: () =>
			updateParent(adapter, config, {
				...parent,
				statusFor: () => getStatusTransitions(config).done,
				handoffStatuses: [],
			}),
		updateParentToTesting: () =>
			updateParent(adapter, config, {
				...parent,
				statusFor: (team) =>
					qaTeams.find((qa) => qa.team === team)?.testing_status,
				handoffStatuses: [
					...qaTeams.map((qa) => qa.testing_status),
					...(devTesting ? [devTesting] : []),
				],
			}),
	};
}

/** Move the ticket to `status` and say so; the failure when it did not move. */
async function moveTicket(
	{ task }: CompletionContext,
	status: string,
	deps: Pick<CompletionDeps, "updateIssueStatus">,
	note = "",
): Promise<Failure | undefined> {
	const write = await deps.updateIssueStatus(task.linearId, status);
	if (write.success) {
		console.log(`Linear: ${task.id} → ${status}${note}`);
		return undefined;
	}
	return {
		success: false,
		status: task.status,
		message: `Failed to move ${task.id} to ${status}`,
		errorCode: writeErrorCode(write),
	};
}

/** Say what became of the parent; its id and status when it moved. */
function reportParent(
	id: string,
	{ success, status, unfinishedChildren }: ParentUpdateResult,
): CompletionResult["parent"] {
	if (success && status) {
		console.log(`Linear: Parent ${id} → ${status}`);
		return { id, status };
	}
	if (unfinishedChildren?.length) {
		console.log(
			`Linear: Parent ${id} unchanged (unfinished sub-issues: ${unfinishedChildren.join(", ")})`,
		);
	}
	return undefined;
}

/**
 * Handle upstream completion modes (upstream_strict and upstream_not_strict)
 * Mark as done, then update parent to testing
 */
export async function handleUpstreamCompletion(
	context: CompletionContext,
	isStrict: boolean,
	deps: CompletionDeps,
): Promise<CompletionResult> {
	const { done } = getStatusTransitions(context.config);
	const qaParent = qaParentOf(context);
	const devTesting = devTestingOf(context);
	const toTesting = async (status: string, reason: string) =>
		(await moveTicket(
			context,
			status,
			deps,
			` (${reason}; ${STRICT_FALLBACK_HINT})`,
		)) ?? { success: true as const, status };

	// upstream_strict with nothing to hand off to ends in testing anyway, so go
	// there directly instead of writing Done and overwriting it a moment later
	if (isStrict && !qaParent && devTesting) {
		return toTesting(
			devTesting,
			context.task.parentIssueId
				? "qa_pm_teams is not configured"
				: "no parent issue",
		);
	}

	const failure = await moveTicket(context, done, deps);
	let parent: CompletionResult["parent"];
	if (qaParent) {
		const result = await deps.updateParentToTesting();
		parent = reportParent(qaParent, result);
		// A parent that waits for its other sub-issues moves with the last one
		const waits = Boolean(result.unfinishedChildren?.length);
		if (isStrict && !parent && !waits && devTesting) {
			return toTesting(
				devTesting,
				`fallback: parent ${qaParent} could not be moved to testing - it is canceled, its team is not in qa_pm_teams, or the update failed`,
			);
		}
	}
	return failure ?? { success: true, status: done, ...(parent && { parent }) };
}

/**
 * Move the ticket and its parent where the completion mode says. One the
 * source already has in a status of type completed stays in it, whatever
 * the mode; only its parent moves.
 */
async function moveByMode(
	context: CompletionContext,
	mode: CompletionMode,
	adapter: LinearAdapter,
): Promise<CompletionResult> {
	const { task, config } = context;
	const deps = linearDeps(adapter, context);
	const parentToTesting = async () => {
		const id = qaParentOf(context);
		return id && reportParent(id, await deps.updateParentToTesting());
	};
	const parentToDone = async () => {
		const id = task.parentIssueId;
		return id && reportParent(id, await deps.updateParentToDone());
	};

	const now = await adapter.readState({ sourceId: task.linearId });
	const state = now?.state;
	if (state && closedAs(state.type) === "done") {
		console.log(`Linear: ${task.id} is already ${state.name}`);
		const parent = await (mode === "simple" ? parentToDone : parentToTesting)();
		return {
			success: true,
			status: state.name,
			statusType: state.type,
			...(parent && { parent }),
		};
	}
	if (mode === "upstream_strict" || mode === "upstream_not_strict") {
		return handleUpstreamCompletion(context, mode === "upstream_strict", deps);
	}

	const review = mode === "strict_review";
	const devTesting = review ? devTestingOf(context) : undefined;
	if (review && !devTesting) {
		console.warn("No dev testing status configured, falling back to done");
	}
	const status = devTesting || getStatusTransitions(config).done;
	const failure = await moveTicket(context, status, deps);
	if (failure) return failure;
	const parent = devTesting
		? await parentToTesting()
		: review
			? undefined
			: await parentToDone();
	return { success: true, status, ...(parent && { parent }) };
}

/**
 * Handle Linear task completion with complex completion modes
 */
export async function handleLinearCompletion(
	context: CompletionContext,
): Promise<CompletionResult> {
	const { task, localConfig, commit, promptMessage } = context;
	const mode: CompletionMode =
		localConfig.completion_mode ||
		(localConfig.qa_pm_teams?.length ? "upstream_strict" : "simple");

	const adapter = new LinearAdapter();
	const result = await moveByMode(context, mode, adapter);
	// A message stands on its own; a commit is optional.
	if (result.success && promptMessage) {
		const comment = await postCompletionComment(
			adapter,
			task,
			commit,
			promptMessage,
		);
		if (!comment.ok) {
			return {
				...commentMissing(task, result.status ?? task.status, comment.reason),
				...(result.parent && { parent: result.parent }),
			};
		}
		console.log(
			comment.posted ? "Linear: 已新增完成留言" : "Linear: 完成留言已存在",
		);
		result.commented = comment.posted;
	}

	return result;
}
