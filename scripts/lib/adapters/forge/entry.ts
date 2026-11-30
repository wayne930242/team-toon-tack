/**
 * What the forge sources' registry entries share: capabilities that follow
 * the mapped labels (a claim needs an In Progress label, a review an In
 * Review label), and the refusal that names the config key and init flag
 * turning a missing one on. ttt never creates labels.
 */
import type { Config } from "../../../utils.js";
import type { CapabilityNeed, SourceCapabilities } from "../registry.js";
import type { ForgeLabels } from "./status-map.js";

export interface ForgeTraits {
	/** A ticket can have a parent ticket */
	parents: boolean;
	/** A ticket can be canceled with the labels mapped */
	cancels: (labels: ForgeLabels) => boolean;
	/** A ticket can have several assignees, with the config given */
	multiAssignee: boolean;
}

/** A forge's capabilities with `labels` mapped. */
export function forgeCapabilities(
	labels: ForgeLabels,
	traits: ForgeTraits,
): SourceCapabilities {
	return {
		cycles: false,
		parents: traits.parents,
		creatorFilter: false,
		completionModes: false,
		fullReadBack: false,
		createNeedsCycleData: false,
		appActor: false,
		localBoard: false,
		handsOutUnassigned: false,
		claims: !!labels.in_progress,
		reviews: !!labels.in_review,
		cancels: traits.cancels(labels),
		priorities: false,
		multiAssignee: traits.multiAssignee,
		linearConfig: false,
		pullDescriptions: true,
	};
}

/**
 * Why `capability` is off on a forge, naming the config key and the init
 * flag that turn it on.
 */
export function forgeMissingCapability(
	provider: "github" | "gitlab",
	forge: string,
): (capability: CapabilityNeed, config: Config) => string | undefined {
	return (capability, config) => {
		const labels = Object.values(config.labels ?? {})
			.map((label) => `"${label.name}"`)
			.join(", ");
		const among = labels ? ` (the repo's labels: ${labels})` : "";
		const unmapped = (status: string, key: string, transition: string) =>
			`no label stands for ${status} on ${forge}. Set source.${provider}.labels.${key}${transition} in config.toon to an existing label${among}, or rerun 'ttt init --source ${provider} --${key.replace("_", "-")}-label <name>'. ttt never creates labels`;
		switch (capability) {
			case "claims":
				return unmapped(
					"In Progress",
					"in_progress",
					" and status_transitions.in_progress",
				);
			case "reviews":
				return unmapped(
					"In Review",
					"in_review",
					" and status_transitions.testing",
				);
			case "cancels":
				return `${unmapped("Canceled", "canceled", "")}; a closed ${forge} issue has no close reason, so a canceled one carries that label`;
			case "priorities":
				return `${forge} issues have no priority field`;
			case "parents":
				return provider === "gitlab"
					? "GitLab child items need the work-items API, so ttt refuses --parent on GitLab"
					: undefined;
			default:
				return undefined;
		}
	};
}
