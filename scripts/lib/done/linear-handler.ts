import { updateIssueStatus } from "../linear.js";
import { handleModeCompletion, runUpstreamCompletion } from "./modes.js";
import { updateParentStatus, updateParentToTesting } from "./parent-issue.js";
import type {
	CompletionContext,
	CompletionPort,
	CompletionResult,
} from "./types.js";

/** Linear calls the completion handlers make; injectable so tests need no network. */
export interface CompletionDeps {
	updateIssueStatus: typeof updateIssueStatus;
	updateParentToTesting: typeof updateParentToTesting;
}

export function linearCompletionPort(
	context: CompletionContext,
	deps: CompletionDeps = { updateIssueStatus, updateParentToTesting },
): CompletionPort {
	const { config, localConfig } = context;
	return {
		name: "Linear",
		moveTo: (task, status) =>
			deps.updateIssueStatus(task.linearId, status, config, localConfig.team),
		updateParentStatus: (parent, child, status) =>
			updateParentStatus(
				parent,
				child,
				status,
				localConfig.qa_pm_teams,
				config,
			),
		updateParentToTesting: (parent, child, teams, testing) =>
			deps.updateParentToTesting(parent, child, teams, config, testing),
	};
}

export function handleUpstreamCompletion(
	context: CompletionContext,
	strict: boolean,
	deps?: CompletionDeps,
): Promise<CompletionResult> {
	return runUpstreamCompletion(
		context,
		strict,
		linearCompletionPort(context, deps),
	);
}

export function handleLinearCompletion(
	context: CompletionContext,
): Promise<CompletionResult> {
	return handleModeCompletion(context, linearCompletionPort(context));
}
