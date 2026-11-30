/**
 * Prompts for a forge source's init: the repo and its status labels.
 */

import {
	type ForgeLabel,
	type ForgeLabelApi,
	findLabel,
	NEUTRAL_COLOR,
} from "../adapters/forge/labels.js";
import {
	type LabelRole,
	requireDistinctRoleLabels,
} from "../adapters/forge/status-map.js";
import { exitAs } from "../machine/index.js";
import { input, select } from "../machine/prompt.js";
import { remoteProject } from "./git-remote.js";
import type { InitOptions } from "./types.js";

const REPO = /^[\w.-]+\/[\w.-]+$/;

/** owner/name from --repo, or asked for; a bad one stops init. */
export async function forgeRepoArg(
	options: InitOptions,
	host: string,
): Promise<string> {
	const inferred = remoteProject(host);
	let repo = options.repo;
	if (!repo && !options.interactive) repo = inferred;
	if (!repo && options.interactive) {
		repo = await input({
			message: "GitHub repository (owner/name):",
			default: inferred,
			validate: (value) => REPO.test(value.trim()) || "Use owner/name",
		});
	}
	repo = repo?.trim();
	if (!repo) {
		console.error(
			`Error: --source github needs --repo <owner/name> (the one repository whose issues this workspace takes); the git remote origin is not on ${host}.`,
		);
		exitAs("usage");
	}
	if (!REPO.test(repo)) {
		console.error(`Error: --repo takes owner/name, not "${repo}".`);
		exitAs("usage");
	}
	return repo;
}

const PROJECT = /^[\w.-]+(?:\/[\w.-]+)+$/;

/** The GitLab project path from --project, or asked for; a bad one stops init. */
export async function forgeProjectArg(
	options: InitOptions,
	host: string,
): Promise<string> {
	const inferred = remoteProject(host);
	let project = options.project;
	if (!project && !options.interactive) project = inferred;
	if (!project && options.interactive) {
		project = await input({
			message: "GitLab project (group/name, nested groups too):",
			default: inferred,
			validate: (value) =>
				PROJECT.test(value.trim()) || "Use group/name or group/sub/name",
		});
	}
	project = project?.trim().replace(/^\/+|\/+$/g, "");
	if (!project) {
		console.error(
			`Error: --source gitlab needs --project <group/name> (the one project whose issues this workspace takes); the git remote origin is not on ${host}.`,
		);
		exitAs("usage");
	}
	if (!PROJECT.test(project)) {
		console.error(
			`Error: --project takes the project path (group/name), not "${project}".`,
		);
		exitAs("usage");
	}
	return project;
}

/** A ticket key: letters and digits, upper-cased. */
export function forgeKeyArg(key: string): string {
	const upper = key.trim().toUpperCase();
	if (!/^[A-Z0-9]+$/.test(upper)) {
		console.error(
			`Error: --key takes letters and digits (tickets are KEY-<number>), not "${key}".`,
		);
		exitAs("usage");
	}
	return upper;
}

const titles = {
	in_progress: "In Progress",
	in_review: "In Review",
	canceled: "Canceled",
};
const custom = Symbol("custom label");

async function selectForgeLabel(
	labels: ForgeLabel[],
	status: LabelRole,
	value: string | undefined,
	options: InitOptions,
): Promise<string | null> {
	const title = titles[status];
	const suggested =
		status === "canceled" ? undefined : `status: ${title.toLowerCase()}`;
	if (value !== undefined) {
		const found = findLabel(labels, value);
		if (found) return found.name;
		if (suggested && options.createLabels) return value;
		const names = labels.map((l) => JSON.stringify(l.name)).join(", ");
		throw new Error(
			`Error: --${status.replace("_", "-")}-label ${JSON.stringify(value)} is not a label of this repo. ${suggested ? "Use --create-labels to create it. " : ""}Its labels: ${names || "(none)"}.`,
		);
	}
	const preferred =
		suggested && (findLabel(labels, suggested)?.name ?? suggested);
	if (!options.interactive || options.portable)
		return options.createLabels && preferred ? preferred : null;
	if (!suggested && !labels.length) return null;
	const picked = await select<string | typeof custom>({
		message: `Label for "${title}":`,
		choices: [
			{ name: "(none)", value: "" },
			...labels.map((l) => ({ name: l.name, value: l.name })),
			...(suggested && !findLabel(labels, suggested)
				? [{ name: `Create «${suggested}»`, value: suggested }]
				: []),
			...(suggested
				? [
						{
							name: "Create a label with another name…",
							value: custom as typeof custom,
						},
					]
				: []),
		],
		default: options.createLabels && preferred ? preferred : "",
	});
	return picked === custom
		? (
				await input({
					message: "New label name:",
					validate: (s) => Boolean(s.trim()) || "Enter a name",
				})
			).trim()
		: picked || null;
}

type LabelResult =
	| { name: string; action: "bound" }
	| { name: string; action: "created"; color: string; description: string }
	| null;

/** Resolve and validate every role before the first remote or local write. */
export async function initLabelBindings(
	api: ForgeLabelApi,
	labels: ForgeLabel[],
	options: InitOptions,
	gitlab: boolean,
) {
	const choices: [LabelRole, string | null][] = [
		[
			"in_progress",
			await selectForgeLabel(
				labels,
				"in_progress",
				options.inProgressLabel,
				options,
			),
		],
		[
			"in_review",
			await selectForgeLabel(
				labels,
				"in_review",
				options.inReviewLabel,
				options,
			),
		],
	];
	if (gitlab)
		choices.push([
			"canceled",
			await selectForgeLabel(
				labels,
				"canceled",
				options.canceledLabel,
				options,
			),
		]);
	requireDistinctRoleLabels(Object.fromEntries(choices));
	const result: {
		in_progress: LabelResult;
		in_review: LabelResult;
		canceled?: LabelResult;
	} = { in_progress: null, in_review: null };
	for (const [status, value] of choices) {
		if (!value) {
			result[status] = null;
			continue;
		}
		const found = findLabel(labels, value);
		if (found) {
			result[status] = { name: found.name, action: "bound" };
			continue;
		}
		const label = await api.create(
			value,
			options.labelColor ?? NEUTRAL_COLOR,
			options.labelDescription ?? `Issues ${titles[status].toLowerCase()}.`,
		);
		labels.push(label);
		result[status] = {
			name: label.name,
			action: "created",
			color: label.color,
			description: label.description,
		};
	}
	return result;
}
