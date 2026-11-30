/**
 * The Linear team a board migrates into, and how local states, users, and
 * estimates map onto it.
 */
import type { LinearClient } from "@linear/sdk";
import { type Config, withRetry } from "../../utils.js";
import type { LocalStatusDef } from "../local/types.js";
import { MigrateError, mappingPath } from "./mapping.js";

export interface Estimation {
	type: string;
	extended: boolean;
	allowZero: boolean;
}

/** Points of each scale; the last two only with the extended setting. */
const ESTIMATE_SCALES: Record<string, number[]> = {
	exponential: [1, 2, 4, 8, 16, 32, 64],
	fibonacci: [1, 2, 3, 5, 8, 13, 21],
	linear: [1, 2, 3, 4, 5, 6, 7],
	// T-shirt sizes XS..XXXL, stored as Fibonacci points
	tShirt: [1, 2, 3, 5, 8, 13, 21],
};

/**
 * Estimates the team takes: none when it does not use them, undefined for
 * a scale this version does not know (Linear then decides).
 */
export function allowedEstimates(estimation: Estimation): number[] | undefined {
	if (estimation.type === "notUsed") return [];
	const scale = ESTIMATE_SCALES[estimation.type];
	if (!scale) return undefined;
	const points = scale.slice(0, estimation.extended ? 7 : 5);
	return estimation.allowZero ? [0, ...points] : points;
}

export interface LinearTarget {
	team: {
		id: string;
		name: string;
		key: string;
		icon?: string;
		estimation: Estimation;
	};
	states: { id: string; name: string; type: string }[];
	labels: { id: string; name: string; color?: string }[];
	users: {
		id: string;
		email?: string;
		name?: string;
		displayName?: string;
	}[];
}

export async function loadTarget(
	client: LinearClient,
	teamArg: string | undefined,
	knownTeamId: string | undefined,
): Promise<LinearTarget> {
	const teams = (await withRetry(() => client.teams({ first: 250 }))).nodes;
	const wanted = teamArg?.toLowerCase();
	const matches = teams.filter((t) =>
		wanted
			? [t.id, t.key, t.name].some((v) => v?.toLowerCase() === wanted)
			: knownTeamId
				? t.id === knownTeamId
				: true,
	);
	if (matches.length !== 1) {
		const list = teams.map((t) => `${t.key} (${t.name})`).join(", ");
		throw new MigrateError(
			teamArg
				? `No single Linear team matches "${teamArg}". Teams: ${list}`
				: `Pick the Linear team with --team <key>. Teams: ${list}`,
			teamArg ? "not_found" : "usage",
		);
	}
	const team = matches[0];
	if (knownTeamId && team.id !== knownTeamId) {
		throw new MigrateError(
			`An earlier run migrated into team ${knownTeamId} (${mappingPath()}); continue there or remove the mapping file.`,
		);
	}
	const [states, labels, users] = await Promise.all([
		withRetry(() =>
			client.workflowStates({ filter: { team: { id: { eq: team.id } } } }),
		),
		withRetry(() =>
			client.issueLabels({
				filter: {
					or: [{ team: { id: { eq: team.id } } }, { team: { null: true } }],
				},
				first: 250,
			}),
		),
		withRetry(() => client.users({ first: 250 })),
	]);
	return {
		team: {
			id: team.id,
			name: team.name,
			key: team.key,
			icon: team.icon ?? undefined,
			estimation: {
				type: team.issueEstimationType,
				extended: Boolean(team.issueEstimationExtended),
				allowZero: Boolean(team.issueEstimationAllowZero),
			},
		},
		states: states.nodes.map((s) => ({ id: s.id, name: s.name, type: s.type })),
		labels: labels.nodes.map((l) => ({
			id: l.id,
			name: l.name,
			color: l.color ?? undefined,
		})),
		users: users.nodes.map((u) => ({
			id: u.id,
			email: u.email ?? undefined,
			name: u.name ?? undefined,
			displayName: u.displayName ?? undefined,
		})),
	};
}

/** Local status name → Linear state: same name, else the first of its type. */
export function mapStates(
	statuses: LocalStatusDef[],
	target: LinearTarget,
): Map<string, { id: string; name: string }> {
	const map = new Map<string, { id: string; name: string }>();
	const missing: string[] = [];
	for (const status of statuses) {
		const state =
			target.states.find(
				(s) => s.name.toLowerCase() === status.name.toLowerCase(),
			) ?? target.states.find((s) => s.type === status.type);
		if (state) map.set(status.name, state);
		else missing.push(`${status.name} (${status.type})`);
	}
	if (missing.length > 0) {
		throw new MigrateError(
			`Linear team ${target.team.key} has no state for ${missing.join(", ")}. Add one in Linear, or rename the local status.`,
		);
	}
	return map;
}

/**
 * Local user id → Linear user: same email, else the one user of the same
 * name. A name several Linear users share matches none of them.
 */
export function mapUsers(
	config: Config,
	target: LinearTarget,
): { map: Map<string, string>; unmatched: string[]; ambiguous: string[] } {
	const map = new Map<string, string>();
	const unmatched: string[] = [];
	const ambiguous: string[] = [];
	for (const [key, user] of Object.entries(config.users ?? {})) {
		const email = user.email?.toLowerCase();
		const name = user.displayName.toLowerCase();
		const byEmail =
			email && !email.endsWith("@local")
				? target.users.find((u) => u.email?.toLowerCase() === email)
				: undefined;
		const byName = target.users.filter(
			(u) =>
				u.name?.toLowerCase() === name || u.displayName?.toLowerCase() === name,
		);
		if (byEmail) {
			map.set(user.id, byEmail.id);
		} else if (byName.length === 1) {
			map.set(user.id, byName[0].id);
		} else if (byName.length > 1) {
			ambiguous.push(
				`${user.displayName} (${key}) matches ${byName.map((u) => `${u.name ?? u.displayName} <${u.email ?? u.id}>`).join(", ")}`,
			);
		} else {
			unmatched.push(`${user.displayName} (${key})`);
		}
	}
	return { map, unmatched, ambiguous };
}
