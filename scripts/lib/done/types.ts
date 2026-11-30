/**
 * Done module type definitions
 */

import type { Config, LocalConfig, Task } from "../../utils.js";
import type { CommitInfo } from "../git.js";

export interface DoneArgs {
	/** Tickets to complete, in the order given, without duplicates */
	issueIds: string[];
	message?: string;
	fromRemote: boolean;
	/** Commit-ish to record instead of HEAD */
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

export interface CompletionResult {
	success: boolean;
	status?: string;
	message?: string;
}

export interface ParentUpdateResult {
	success: boolean;
	status?: string;
	testingStatus?: string;
	/** Other sub-issues still open; the parent was left unchanged */
	unfinishedChildren?: string[];
}
