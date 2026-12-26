/**
 * Init module type definitions
 */

import type { Config, LocalConfig } from "../../utils.js";
import type { TaskSourceType } from "../adapters/types.js";
import type { ProjectSettings } from "../project-settings.js";

export interface InitOptions {
	source?: TaskSourceType;
	apiKey?: string;
	trelloApiKey?: string;
	trelloToken?: string;
	teamId?: string;
	userId?: string;
	user?: string;
	team?: string;
	labels?: string[];
	/** Local source: team display name */
	teamName?: string;
	/** Local source: the current user's email */
	email?: string;
	/** Local source: other team members' names */
	members?: string[];
	/** Local source: "Todo, Doing:started, Done" */
	statuses?: string;
	/** GitHub: owner/name of the one repo */
	repo?: string;

	/** Forges: the host (default github.com, gitlab.com) */
	host?: string;
	/** Forges: the ticket key (default the repo name upper-cased) */
	key?: string;
	createLabels?: boolean;
	json?: boolean;
	resolve?: boolean;
	labelColor?: string;
	labelDescription?: string;
	/** Forges: the label that stands for In Progress */
	inProgressLabel?: string;
	/** Forges: the label that stands for In Review */
	inReviewLabel?: string;
	/** GitLab: the existing label a canceled (closed) issue carries */
	canceledLabel?: string;
	/** Forges: the logged-in CLI (default) or a token in an env variable */
	auth?: "cli" | "token";
	/** Forges, auth token: the variable holding the token (never the token) */
	tokenEnv?: string;
	/** GitHub: the app whose installation token ttt runs as */
	appSlug?: string;
	shareProject?: boolean;
	/** GitLab: the project path; It's a Plan: the project ref (<team>.<KEY>) */
	project?: string;
	/** It's a Plan: the REST API root */
	baseUrl?: string;
	/** It's a Plan: the variable holding the API key (never the key) */
	apiKeyEnv?: string;
	/** It's a Plan: the web app's origin, for issue links */
	webUrl?: string;
	portable?: ProjectSettings;
	force?: boolean;
	interactive?: boolean;
}

export interface InitPaths {
	/** Verified legacy source for reads during re-init. Writes always go to the new layout. */
	legacyConfigPath?: string;
	persist: (config: Config, local: LocalConfig) => Promise<void>;
	baseDir: string;
	configPath: string;
	localPath: string;
	cyclePath: string;
	outputPath: string;
	envPath: string;
}

// Re-export common types used in init
export type { TaskSourceType };
