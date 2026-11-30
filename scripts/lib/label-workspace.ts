import { getPaths, loadConfig, saveConfig } from "../utils.js";
import type { ForgeLabel } from "./adapters/forge/labels.js";
import {
	type LabelRole,
	requireDistinctRoleLabels,
} from "./adapters/forge/status-map.js";
import type { ForgeRepo } from "./adapters/forge/ticket-ref.js";
import { forgeRepoOf } from "./adapters/registry.js";
import { withFileLock } from "./file-lock.js";
import {
	availableLabelKey,
	forgeStatusTransitions,
} from "./init/forge-init.js";

export type Binding = LabelRole;

/** Serialize local label updates. Never carry a config snapshot across a forge request. */
export async function recordLabel(
	repo: ForgeRepo,
	label: ForgeLabel,
	change?: { bind: Binding } | { renamedFrom: string },
) {
	await withFileLock(
		`${getPaths().configPath}.labels.lock`,
		() => new Error("Another label command is updating config.toon."),
		async () => {
			const config = await loadConfig();
			const current = forgeRepoOf(config);
			const source = config.source?.[repo.provider];
			if (
				!source ||
				current?.provider !== repo.provider ||
				current.host !== repo.host ||
				current.project !== repo.project
			)
				throw new Error(
					"Workspace source changed; config.toon was not updated.",
				);
			source.labels ??= {};
			const mapped: Partial<Record<Binding, string>> = source.labels;
			const bind = (key: Binding) => {
				mapped[key] = label.name;
				config.status_transitions ??= forgeStatusTransitions(
					mapped.in_progress,
					mapped.in_review,
				);
				const transitions = config.status_transitions;
				if (key === "in_progress") transitions.in_progress = label.name;
				if (key === "in_review") transitions.testing = label.name;
			};
			if (change && "bind" in change) {
				requireDistinctRoleLabels({ ...mapped, [change.bind]: label.name });
				bind(change.bind);
			}
			if (change && "renamedFrom" in change) {
				for (const key of ["in_progress", "in_review", "canceled"] as const) {
					if (mapped[key]?.toLowerCase() === change.renamedFrom.toLowerCase())
						bind(key);
				}
			}
			// Keep existing aliases, and never overwrite another label with a similar name.
			const labels = config.labels ?? {};
			const existing = Object.entries(labels).find(
				([, v]) => v.id === label.id,
			)?.[0];
			const key = existing ?? availableLabelKey(labels, label.name);
			config.labels = {
				...labels,
				[key]: { id: label.id, name: label.name, color: label.color },
			};
			await saveConfig(config);
		},
	);
}
