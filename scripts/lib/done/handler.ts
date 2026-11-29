/**
 * Source dispatch for task completion, shared by `ttt done` and
 * `ttt order close` so both apply the same completion mode and parent rules
 */
import { sourceCapabilities } from "../adapters/registry.js";
import { handleAdapterCompletion } from "./adapter-handler.js";
import { handleLinearCompletion } from "./linear-handler.js";
import type { CompletionContext, CompletionResult } from "./types.js";

export function handleCompletion(
	context: CompletionContext,
): Promise<CompletionResult> {
	return sourceCapabilities(context.config).completionModes
		? handleLinearCompletion(context)
		: handleAdapterCompletion(context);
}
