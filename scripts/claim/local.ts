/**
 * `claim next` on the local board: the candidates come from the work store's
 * `claimable`, not from cycle.toon, so a record sb's pool holds, one waiting
 * on another, one blocked until later, one assigned to someone else, and a
 * backlog record are never handed out.
 */
import { LocalAdapter } from "../lib/adapters/local-adapter.js";
import { sourceIssueToTask } from "../lib/remote-task.js";
import {
	type Config,
	type CycleData,
	findTaskByIssueId,
	getPrioritySortIndex,
	getUserIdentities,
	type LocalConfig,
	type Task,
} from "../utils.js";

/** The pending tasks `claim next` picks from, highest priority first. */
export async function localPendingTasks(
	data: CycleData,
	config: Config,
	localConfig: LocalConfig,
): Promise<Task[]> {
	const candidates = await new LocalAdapter(config).claimCandidates();
	const me = getUserIdentities(config, localConfig);
	const tasks = candidates.map((issue) => {
		const cached = findTaskByIssueId(data.tasks, issue.id);
		return cached && cached.localStatus === "pending"
			? cached
			: sourceIssueToTask(issue, "local", me);
	});
	return tasks.sort(
		(a, b) =>
			getPrioritySortIndex(a.priority, config.priority_order) -
			getPrioritySortIndex(b.priority, config.priority_order),
	);
}
