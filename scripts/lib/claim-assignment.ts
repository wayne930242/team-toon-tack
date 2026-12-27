import {
	type Config,
	getCurrentUserKeys,
	getUserIdentities,
	type LocalConfig,
	type Task,
} from "../utils.js";
import { classify } from "./machine/index.js";
import { assigneeFields } from "./remote-task.js";
import {
	type Outcome,
	type SourceTarget,
	writeSourceStatus,
} from "./source-status.js";

/** The first configured user, or the person named by a Linear app actor. */
export function claimUser(config: Config, local: LocalConfig) {
	const [identity] = getUserIdentities(config, local);
	const [configured] = getCurrentUserKeys(local);
	const key =
		configured ??
		(identity &&
			Object.keys(config.users).find(
				(k) => config.users[k].email?.toLowerCase() === identity.toLowerCase(),
			));
	return { identity, key, id: key ? config.users[key]?.id?.trim() : undefined };
}

type AssignmentFields = Pick<
	Task,
	"assignee" | "assignees" | "trelloMemberIds"
>;

/** Returning work is not a general unassign command. Only remove the
 * recorded member, and only while that user is giving their own claim back. */
export async function returnToTodo(
	target: SourceTarget,
	task: Task,
	sourceId: string,
	config: Config,
	local: LocalConfig,
): Promise<Outcome<AssignmentFields | undefined>> {
	const { adapter } = target;
	const record = task.claimAssignment;
	if (
		!adapter.readClaimState ||
		!adapter.moveWithAssignees ||
		sourceId.startsWith("local:")
	)
		return writeSourceStatus(target, sourceId);
	if (
		!record ||
		record.source !== adapter.type ||
		record.sourceId !== sourceId ||
		record.userId !== claimUser(config, local).id
	) {
		console.warn(
			`${task.id}: no local record of this user's claim adding the assignment; existing assignees kept.`,
		);
		return writeSourceStatus(target, sourceId);
	}
	let current: Awaited<ReturnType<typeof adapter.readClaimState>>;
	try {
		current = await adapter.readClaimState(sourceId);
	} catch (error) {
		return {
			ok: false,
			reason: `cannot check the assignment: ${error instanceof Error ? error.message : String(error)}`,
			errorCode: classify(error).code,
		};
	}
	const remaining = current.assigneeIds.filter((id) => id !== record.userId);
	const remove =
		remaining.length !== current.assigneeIds.length &&
		current.statusId !== target.status.id;
	const moved = await writeSourceStatus(
		target,
		sourceId,
		remove ? remaining : undefined,
	);
	if (!moved.ok) return moved;
	const shown = await adapter.getIssue(sourceId).catch(() => null);
	if (
		!shown ||
		shown.status !== target.status.name ||
		(remove &&
			(shown.assigneeId === record.userId ||
				shown.trelloMemberIds?.includes(record.userId)))
	) {
		return {
			ok: false,
			reason:
				"could not confirm the status and assignment after the write; check the source",
		};
	}
	const { assignee, assignees, trelloMemberIds } = assigneeFields(shown);
	return { ok: true, value: { assignee, assignees, trelloMemberIds } };
}
