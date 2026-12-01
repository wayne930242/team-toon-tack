import { result } from "../lib/machine/index.js";
import { userKeyed } from "../lib/machine/redact.js";
import type { Config, LocalConfig, StatusTransitions } from "../utils.js";

/** The fields of `status_transitions` ttt knows, in its order. */
const TRANSITION_FIELDS = [
	"todo",
	"in_progress",
	"done",
	"testing",
	"blocked",
] as const satisfies readonly (keyof StatusTransitions)[];

/**
 * `status_transitions` as `--json` prints it: only the fields ttt knows.
 * Their values come from the user's file, so every key under them, at any
 * depth, is checked (`userKeyed`).
 */
export function transitionsData(
	transitions: StatusTransitions | undefined,
): Partial<StatusTransitions> | null {
	if (!transitions) return null;
	const known: Partial<Record<keyof StatusTransitions, unknown>> = {};
	for (const field of TRANSITION_FIELDS) {
		if (Object.hasOwn(transitions, field) && transitions[field] !== undefined) {
			known[field] = transitions[field];
		}
	}
	return userKeyed(known as Partial<StatusTransitions>);
}

export function showConfig(config: Config, localConfig: LocalConfig): void {
	result({
		source: config.source?.type ?? "linear",
		team: localConfig.team,
		teams: localConfig.teams ?? [localConfig.team],
		currentUser: localConfig.current_user,
		labels: localConfig.labels ?? [],
		excludeLabels: localConfig.exclude_labels ?? [],
		statusTransitions: transitionsData(config.status_transitions),
		statusSource: localConfig.status_source ?? "remote",
		completionMode: localConfig.completion_mode ?? null,
	});
	console.log("📋 Current Configuration:\n");

	// Teams
	console.log("Teams:");
	if (localConfig.teams && localConfig.teams.length > 0) {
		console.log(`  Selected: ${localConfig.teams.join(", ")}`);
		console.log(`  Primary: ${localConfig.team}`);
	} else {
		console.log(`  ${localConfig.team}`);
	}

	// User(s)
	const userDisplay = Array.isArray(localConfig.current_user)
		? localConfig.current_user.length > 0
			? localConfig.current_user.join(", ")
			: "(all team members)"
		: localConfig.current_user;
	console.log(
		`\nUser${Array.isArray(localConfig.current_user) && localConfig.current_user.length !== 1 ? "s" : ""}: ${userDisplay}`,
	);

	// Filters
	console.log("\nFilters:");
	console.log(`  Labels: ${localConfig.labels?.join(", ") || "(all)"}`);
	console.log(
		`  Exclude labels: ${localConfig.exclude_labels?.join(", ") || "(none)"}`,
	);

	// Status Mappings
	console.log("\nStatus Mappings:");
	if (config.status_transitions) {
		const st = config.status_transitions;
		console.log(`  Todo: ${st.todo}`);
		console.log(`  In Progress: ${st.in_progress}`);
		console.log(`  Done: ${st.done}`);
		if (st.testing) {
			console.log(`  Testing: ${st.testing}`);
		}
	} else {
		console.log("  (not configured)");
	}
}
