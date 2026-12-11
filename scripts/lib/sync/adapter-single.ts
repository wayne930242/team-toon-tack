import {
	type Config,
	getUserIdentities,
	type LocalConfig,
	type Task,
} from "../../utils.js";
import { createAdapter } from "../adapters/index.js";
import { writeTickets } from "../cycle-cache.js";
import { syncUntilStatus } from "../done/status-check.js";
import { applyLocalStatus } from "../local-status.js";
import { TttError } from "../machine/index.js";
import { sourceIssueToTask } from "../remote-task.js";
import {
	getStatusTransitions,
	mapRemoteToLocalStatus,
} from "../status-helpers.js";
import { sortByPriority } from "./merge.js";

export interface TaskObservation {
	task: Task;
	statusType?: string;
}

export interface ReadBack {
	fetch(id: string, config: Config): Promise<TaskObservation | null>;
	/** Use the verified observation as the completion result. */
	publishObserved?: boolean;
	verify(
		id: string,
		ctx: { config: Config; localConfig: LocalConfig; expected?: string },
	): Promise<Task | null>;
}

export const planeReadBack: ReadBack = {
	publishObserved: true,
	async fetch(id, config) {
		const adapter = createAdapter(config);
		const issue = await adapter.searchIssue(id);
		return (
			issue && {
				task: sourceIssueToTask(issue, adapter.type),
				statusType: issue.statusType,
			}
		);
	},
	async verify(id, { config, localConfig, expected }) {
		const adapter = createAdapter(config);
		const me = getUserIdentities(config, localConfig);
		const read = await syncUntilStatus(async () => {
			const issue = await adapter.searchIssue(id);
			if (!issue)
				throw new TttError(
					"not_found",
					`${id} is not at Plane after the completion; the completion is not verified.`,
				);
			const task = sourceIssueToTask(issue, adapter.type, me);
			const status = issue.closed
				? "completed"
				: mapRemoteToLocalStatus(
						task.status,
						getStatusTransitions(config),
						localConfig,
					);
			applyLocalStatus(task, "pull", status);
			return task;
		}, expected);
		if (!read || (expected && read.status !== expected)) return read;
		const {
			sourceType,
			status,
			title,
			description,
			priority,
			labels,
			assignee,
			assignees,
			parentIssueId,
			url,
			comments,
			localStatus,
		} = read;
		const written = await writeTickets(
			"done",
			(current) =>
				current && {
					tickets: [
						{
							id,
							fields: {
								sourceType,
								status,
								title,
								description,
								priority,
								labels,
								assignee,
								assignees,
								parentIssueId,
								url,
								comments,
								localStatus,
							},
							add: read,
						},
					],
					sortedIds: sortByPriority(
						[...current.tasks.filter((task) => task.id !== id), read],
						config.priority_order,
					).map((task) => task.id),
				},
		);
		return written?.tasks.find((task) => task.id === id) ?? read;
	},
};
