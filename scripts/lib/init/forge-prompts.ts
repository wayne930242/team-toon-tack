/**
 * Prompts for a forge source's init: the repo, and the existing labels that
 * stand for statuses. ttt never creates a label: a flag naming one the repo
 * lacks stops init, listing the repo's labels.
 */
import { input, select } from "@inquirer/prompts";
import type { SourceLabel } from "../adapters/types.js";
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
		process.exit(1);
	}
	if (!REPO.test(repo)) {
		console.error(`Error: --repo takes owner/name, not "${repo}".`);
		process.exit(1);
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
		process.exit(1);
	}
	if (!PROJECT.test(project)) {
		console.error(
			`Error: --project takes the project path (group/name), not "${project}".`,
		);
		process.exit(1);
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
		process.exit(1);
	}
	return upper;
}

/**
 * The existing label that stands for `status`: the flag's (which must
 * exist), one picked from the repo's labels, or none.
 */
export async function selectForgeLabel(
	labels: SourceLabel[],
	flag: { name: string; value: string | undefined },
	status: string,
	options: InitOptions,
): Promise<string | undefined> {
	if (flag.value !== undefined) {
		const found = labels.find(
			(l) => l.name.toLowerCase() === flag.value?.toLowerCase(),
		);
		if (!found) {
			const names = labels.map((l) => `"${l.name}"`).join(", ");
			console.error(
				`Error: ${flag.name} "${flag.value}" is not a label of this repo, and ttt never creates labels. Its labels: ${names || "(none)"}.`,
			);
			process.exit(1);
		}
		return found.name;
	}
	if (!options.interactive || labels.length === 0) return undefined;
	const picked = await select({
		message: `Existing label for "${status}" (claims need one; ttt creates none):`,
		choices: [
			{ name: "(none)", value: "" },
			...labels.map((l) => ({ name: l.name, value: l.name })),
		],
		default: "",
	});
	return picked || undefined;
}
