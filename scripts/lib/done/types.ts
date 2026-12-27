/**
 * Done module type definitions
 */

import type { Config, LocalConfig, Task } from "../../utils.js";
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
	/** `--list`: a file, or `-` for stdin, naming each ticket with its own options */
	list?: string;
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
export type CompletionResult = {
	/** The parent ticket this completion moved, and to which status */
	parent?: { id: string; status: string };
	/** The kind of `status`, where the handler read it at the source */
	statusType?: string;
	/** This run posted the completion comment */
	commented?: boolean;
} & (
	| { success: true; status?: string; message?: string }
	| {
			success: false;
			status?: string;
			message: string;
			errorCode: ErrorCode;
	  }
);

export interface ParentUpdateResult {
	success: boolean;
	/** The status the parent moved to */
	status?: string;
	/** Other sub-issues still open; the parent was left unchanged */
	unfinishedChildren?: string[];
}
