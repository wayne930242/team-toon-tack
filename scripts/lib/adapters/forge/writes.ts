/**
 * What the forge adapters' writes share: a throw becomes the write's error,
 * the refusals for fields a forge issue lacks, the repo's own spelling of a
 * label (a label the repo lacks is refused: ttt never creates one), a
 * config user's login, and the label a status stands for.
 */
import type { UserConfig } from "../../../utils.js";
import { failedWrite, TttError } from "../../machine/index.js";
import type { SourceLabel, SourceWrite } from "../types.js";
import type { ForgeLabels } from "./status-map.js";
import type { ForgeRepo } from "./ticket-ref.js";

export type WriteResult = SourceWrite;

/** What every forge write reads from its adapter. */
export interface ForgeWriteBase {
	repo: ForgeRepo;
	labels: ForgeLabels;
	/** config.toon's users, to name an assignee id by its login */
	users: Record<string, UserConfig>;
	/** The repo's labels, read once per run */
	repoLabels(): Promise<SourceLabel[]>;
}

/** The forge's name in messages. */
export function forgeName(repo: ForgeRepo): "GitHub" | "GitLab" {
	return repo.provider === "gitlab" ? "GitLab" : "GitHub";
}

/** The config.toon block of the forge: source.github or source.gitlab. */
export function configKeyOf(repo: ForgeRepo): string {
	return `source.${repo.provider}`;
}

export const same = (a: string, b: string) =>
	a.toLowerCase() === b.toLowerCase();
export const reasonOf = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

/** Any throw becomes the result's error. */
export async function guarded<T extends WriteResult>(
	run: () => Promise<T>,
): Promise<T | WriteResult> {
	try {
		return await run();
	} catch (error) {
		return failedWrite(error);
	}
}

export const ticketOf = (repo: ForgeRepo, number: number) =>
	`${repo.key}-${number}`;

export const noPriority = (repo: ForgeRepo) =>
	`${forgeName(repo)} issues have no priority field; leave out --priority`;
export const noEstimate = (repo: ForgeRepo) =>
	`${forgeName(repo)} has no estimate field`;

/**
 * The repo's spelling of each label `names` names. A name the repo lacks
 * throws, listing the repo's labels: ttt never creates one.
 */
export async function existingLabels(
	ctx: ForgeWriteBase,
	names: string[],
	what = "label",
): Promise<string[]> {
	const repoLabels = await ctx.repoLabels();
	return names.map((name) => {
		const found = repoLabels.find((label) => same(label.name, name));
		if (!found) {
			const list = repoLabels.map((l) => `"${l.name}"`).join(", ") || "none";
			throw new TttError(
				"refused",
				`${what} "${name}" is not a label of ${ctx.repo.project}, and ticket commands do not create labels. Its labels: ${list}.`,
			);
		}
		return found.name;
	});
}

/** Label names for ids from config.toon or the repo (a name passes too). */
export async function labelNamesOf(
	ctx: ForgeWriteBase,
	labelIds: string[],
): Promise<string[]> {
	const repoLabels = await ctx.repoLabels();
	const names = labelIds.map(
		(id) => repoLabels.find((label) => label.id === id)?.name ?? id,
	);
	return existingLabels(ctx, names);
}

/** The login an assignee id stands for: a config user's id or login. */
export function loginOf(ctx: ForgeWriteBase, assigneeId: string): string {
	const users = Object.values(ctx.users);
	const user =
		users.find((u) => u.id === assigneeId) ??
		users.find((u) => u.login && same(u.login, assigneeId));
	return user?.login || assigneeId;
}

const STATUS_WORDS: Record<string, string> = {
	in_progress: "In Progress",
	in_review: "In Review",
	not_planned: "Canceled",
};

/**
 * The mapped label of status id `statusId`, when that status is a label:
 * in progress and in review, and on a forge without a close reason
 * (GitLab) canceled too. Throws naming the config key when it is unmapped.
 */
export function statusLabel(
	ctx: ForgeWriteBase,
	statusId: string,
	labelled: string[] = ["in_progress", "in_review"],
): string | undefined {
	if (!labelled.includes(statusId)) return undefined;
	const key = statusId === "not_planned" ? "canceled" : statusId;
	const label = ctx.labels[key as keyof ForgeLabels];
	if (!label) {
		throw new TttError(
			"refused",
			`no label stands for ${STATUS_WORDS[statusId]}: set ${configKeyOf(ctx.repo)}.labels.${key} in config.toon to one of the repo's labels`,
		);
	}
	return label;
}
