/** What `ttt done` reads back from Linear, and how it is cached. */
import {
	type Config,
	getLinearClient,
	type LocalConfig,
	type Task,
} from "../../utils.js";
import { LinearAdapter } from "../adapters/linear-adapter.js";
import { fieldsOf, writeTickets } from "../cycle-cache.js";
import { applyLocalStatus } from "../local-status.js";
import { sourceIssueToTask } from "../remote-task.js";
import { getStatusTransitions, localStatusOf } from "../ticket-state.js";
import { sortByPriority } from "./merge.js";

/** One ticket whole, with its status's type; null when Linear has none. */
export async function fetchIssueDetail(
	issueId: string,
): Promise<{ task: Task; type?: string } | null> {
	const adapter = new LinearAdapter(getLinearClient());
	const issue = await adapter.searchIssue(issueId);
	// Linear answers a moved ticket's old id with its new one; cycle.toon and
	// the work orders know it by the old one (findLinearIssue)
	if (issue?.id !== issueId) return null;
	// A Linear record in cycle.toon holds what its sync writes: no source
	// fields, and an author, null or not, on every comment
	const {
		sourceId: _,
		sourceType: __,
		...task
	} = sourceIssueToTask(issue, "linear");
	const comments = task.comments?.map((c) => ({ ...c, authorId: c.authorId }));
	return { task: { ...task, comments }, type: issue.statusType };
}

/**
 * Read a completed ticket back into cycle.toon; null when Linear has none.
 * The read sets the source's fields and the local status the source's
 * status stands for; every other field stays as cycle.toon holds it at the
 * write.
 */
export async function syncSingleIssue(
	issueId: string,
	config: Config,
	localConfig: LocalConfig,
): Promise<Task | null> {
	const detail = await fetchIssueDetail(issueId);
	if (!detail) {
		console.error(`Issue ${issueId} not found in Linear.`);
		return null;
	}

	const read = detail.task;
	const transitions = getStatusTransitions(config);
	applyLocalStatus(
		read,
		"pull",
		localStatusOf(read.status, detail.type, transitions, localConfig),
	);
	const fields = {
		...fieldsOf(read, ["source"]),
		localStatus: read.localStatus,
	};

	const written = await writeTickets("done", (current) => {
		if (!current) return null;
		// cycle.toon is re-sorted by priority with the read ticket after the
		// others of its priority, as before the sync-merge design: done's
		// read-back moves it to the end of its priority, unlike done's direct
		// write, which leaves it in place
		const others = current.tasks.filter((t) => t.id !== issueId);
		const placed = sortByPriority([...others, read], config.priority_order);
		return {
			tickets: [{ id: issueId, fields, add: read }],
			sortedIds: placed.map((t) => t.id),
		};
	});

	return written?.tasks.find((t) => t.id === issueId) ?? read;
}
