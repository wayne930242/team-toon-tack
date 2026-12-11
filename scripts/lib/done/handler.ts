/**
 * Source dispatch for task completion, shared by `ttt done` and
 * `ttt order close` so both apply the same completion mode and parent rules
 */
import { sourceOf } from "../adapters/registry.js";
import { handleAdapterCompletion } from "./adapter-handler.js";
import { handleModeCompletion } from "./modes.js";
import type { CompletionContext, CompletionResult } from "./types.js";

export async function handleCompletion(
	context: CompletionContext,
): Promise<CompletionResult> {
	const source = sourceOf(context.config);
	return source.loadCompletionPort
		? handleModeCompletion(
				context,
				(await source.loadCompletionPort())(context),
			)
		: handleAdapterCompletion(context);
}
