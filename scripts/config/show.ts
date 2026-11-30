import { result } from "../lib/machine/index.js";
import { userKeyed } from "../lib/machine/redact.js";
import type { Config, LocalConfig } from "../utils.js";

export function showConfig(config: Config, localConfig: LocalConfig): void {
	result({
		source: config.source?.type ?? "linear",
		team: localConfig.team,
		teams: localConfig.teams ?? [localConfig.team],
		currentUser: localConfig.current_user,
		labels: localConfig.labels ?? [],
		excludeLabels: localConfig.exclude_labels ?? [],
		statusTransitions: userKeyed(config.status_transitions) ?? null,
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
