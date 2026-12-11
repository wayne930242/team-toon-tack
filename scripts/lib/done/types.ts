/**
 * Done module type definitions
 */

import type { Config, LocalConfig, QaPmTeamConfig, Task } from "../../utils.js";
import type { SourceWrite } from "../adapters/types.js";
import type { CommitInfo } from "../git.js";
import type { ErrorCode } from "../machine/index.js";

export interface DoneArgs {
	/** Tickets to complete, in the order given, without duplicates */
	issueIds: string[];
	message?: string;
	fromRemote: boolean;
	/** Explicit commit-ish to record. Omit for a close without a commit. */
	commit?: string;
	/** Git repository to read the commit from */
	repo?: string;
	/** Complete a ticket an unclosed local work order holds anyway */
	force: boolean;
}

export interface CompletionContext {
	task: Task;
	config: Config;
	localConfig: LocalConfig;
	commit: CommitInfo | null;
	promptMessage: string;
}

/**
 * A completion: done, or failed with what the failure means in the
 * exit-code table (a failure before the status write by its cause; a
 * missing comment after the status moved is a refusal).
 */
export type CompletionResult =
	| { success: true; status?: string; message?: string }
	| {
			success: false;
			status?: string;
			message: string;
			errorCode: ErrorCode;
	  };

export interface CompletionPort {
	name: string;
	moveTo(task: Task, statusName: string): Promise<SourceWrite>;
	noParent?(childId: string): void;
	updateParentStatus(
		parentId: string,
		childId: string,
		status: string,
	): Promise<ParentUpdateResult>;
	updateParentToTesting(
		parentId: string,
		childId: string,
		teams: QaPmTeamConfig[],
		devTestingStatus?: string,
	): Promise<ParentUpdateResult>;
}

export interface ParentUpdateResult {
	success: boolean;
	status?: string;
	testingStatus?: string;
	/** Other sub-issues still open; the parent was left unchanged */
	unfinishedChildren?: string[];
}
