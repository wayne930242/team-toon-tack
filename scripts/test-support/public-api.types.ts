/**
 * Compile-time check that the package's public entry (scripts/utils.ts,
 * behind `team-toon-tack` and `team-toon-tack/utils`) keeps every type
 * v3.17.0 exported: `bun run type` fails when one is gone.
 * scripts/public-exports.test.ts checks the values.
 */
import type {
	AncestorSearch,
	Attachment,
	Comment,
	CompletionMode,
	Config,
	CycleData,
	CycleInfo,
	LabelConfig,
	LocalConfig,
	QaPmTeamConfig,
	SourceConfig,
	StatusTransitions,
	Task,
	TaskEstimate,
	TaskSourceType,
	TeamConfig,
	UserConfig,
} from "../utils.js";

export type V3_17_0_PublicTypes = [
	AncestorSearch,
	Attachment,
	Comment,
	CompletionMode,
	Config,
	CycleData,
	CycleInfo,
	LabelConfig,
	LocalConfig,
	QaPmTeamConfig,
	SourceConfig,
	StatusTransitions,
	Task,
	TaskEstimate,
	TaskSourceType,
	TeamConfig,
	UserConfig,
];
