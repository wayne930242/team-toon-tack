import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { decode } from "@toon-format/toon";
import type {
	Config,
	LocalConfig,
	SourceConfig,
	StatusTransitions,
} from "../utils.js";
import { itsaplanBaseUrl } from "./adapters/itsaplan-client.js";
import { bearerValue, credentialNames } from "./credential-names.js";
import { parseEnv } from "./env.js";
import { TttError } from "./machine/index.js";
import { getPaths } from "./paths.js";

export interface ProjectSettings {
	version: 1;
	source: SourceConfig;
	teams: Config["teams"];
	team: string;
	status_transitions?: StatusTransitions;
	completion_mode?: LocalConfig["completion_mode"];
	status_source?: LocalConfig["status_source"];
	dev_testing_status?: string;
	qa_pm_teams?: LocalConfig["qa_pm_teams"];
	/** Local-board workflow definitions, not its issues, users or label IDs. */
	statuses?: Config["statuses"];
}
const invalid = () =>
	new TttError(
		"refused",
		"Invalid project settings; expected only project fields, without credentials or personal data.",
	);
function text(v: unknown): string {
	if (
		typeof v !== "string" ||
		v.length > 2048 ||
		Array.from(v).some(
			(c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127,
		) ||
		/[^\s@]+@[^\s@]+|(?:gh[pousr]_|github_pat_|glpat-|lin_api_|sk-[A-Za-z0-9]{12})/i.test(
			v,
		) ||
		["__proto__", "constructor", "prototype"].includes(v)
	)
		throw invalid();
	return v;
}
function sourceFields(s: SourceConfig): SourceConfig {
	const type = s.type;
	if (type === "linear" || type === "trello" || type === "local")
		return { type };
	if (type === "itsaplan") return itsaplanFields(s);
	if (type !== "github" && type !== "gitlab") throw invalid();
	const data = s[type];
	if (!data) throw invalid();
	const host = text(
		data.host ?? (type === "github" ? "github.com" : "gitlab.com"),
	).toLowerCase();
	if (!/^[a-z\d](?:[a-z\d.-]*[a-z\d])?(?::\d{1,5})?$/.test(host))
		throw invalid();
	const target = text(type === "github" ? s.github?.repo : s.gitlab?.project);
	if (
		!/^[\w.-]+(?:\/[\w.-]+)+$/.test(target) ||
		target.split("/").some((v) => v === "." || v === "..") ||
		(type === "github" && target.split("/").length !== 2)
	)
		throw invalid();
	const labels = Object.fromEntries(
		(type === "github"
			? (["in_progress", "in_review"] as const)
			: (["in_progress", "in_review", "canceled"] as const)
		).flatMap((k) => {
			const v = (data.labels as Record<string, unknown> | undefined)?.[k];
			return v === undefined ? [] : [[k, text(v)]];
		}),
	);
	const common = { host, ...(data.key ? { key: text(data.key) } : {}), labels };
	return type === "github"
		? { type, github: { ...common, repo: target } }
		: { type, gitlab: { ...common, project: target } };
}
/** An API root or web origin exactly as itsaplanBaseUrl writes it. */
function itsaplanUrl(value: unknown): string {
	const url = text(value);
	try {
		if (itsaplanBaseUrl(url) === url) return url;
	} catch {
		// refused below
	}
	throw invalid();
}
/** It's a Plan: the instance and project, without the key's variable. */
function itsaplanFields(s: SourceConfig): SourceConfig {
	const data = s.itsaplan;
	if (!data) throw invalid();
	const project = text(data.project);
	if (!/^[\w-]+(?:\.[\w-]+)+$/.test(project)) throw invalid();
	const key = data.key === undefined ? undefined : text(data.key);
	if (key !== undefined && !/^[A-Z][A-Z0-9]*$/.test(key)) throw invalid();
	return {
		type: "itsaplan",
		itsaplan: {
			base_url: itsaplanUrl(data.base_url),
			project,
			...(key ? { key } : {}),
			...(data.web_url === undefined
				? {}
				: { web_url: itsaplanUrl(data.web_url) }),
		},
	};
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
/** Construct from individual allowed fields. Never spread a user, auth or team cache into the portable file. */
export function projectSettings(
	config: Config,
	local: LocalConfig,
): ProjectSettings {
	const source = sourceFields(config.source ?? { type: "linear" });
	const team = text(
		local.team ?? local.teams?.[0] ?? Object.keys(config.teams)[0],
	);
	const qa = local.qa_pm_teams?.map((q) => ({
		team: text(q.team),
		testing_status: text(q.testing_status),
	}));
	const teams = Object.fromEntries(
		[team, ...(qa ?? []).map((q) => q.team)].map((k) => {
			const t = config.teams[k];
			if (!t) throw invalid();
			return [k, { id: text(t.id), name: text(t.name) }];
		}),
	);
	const st = config.status_transitions;
	const transitions = st
		? {
				todo: Array.isArray(st.todo) ? st.todo.map(text) : text(st.todo),
				in_progress: text(st.in_progress),
				done: text(st.done),
				...(st.testing === undefined ? {} : { testing: text(st.testing) }),
				...(st.blocked === undefined ? {} : { blocked: text(st.blocked) }),
			}
		: undefined;
	if (
		local.completion_mode &&
		![
			"simple",
			"strict_review",
			"upstream_strict",
			"upstream_not_strict",
		].includes(local.completion_mode)
	)
		throw invalid();
	if (local.status_source && !["remote", "local"].includes(local.status_source))
		throw invalid();
	const p: ProjectSettings = clone({
		version: 1,
		source,
		team,
		teams,
		status_transitions: transitions,
		completion_mode: local.completion_mode,
		status_source: local.status_source,
		dev_testing_status:
			local.dev_testing_status === undefined
				? undefined
				: text(local.dev_testing_status),
		qa_pm_teams: qa,
		statuses:
			source.type === "local" && config.statuses
				? Object.fromEntries(
						Object.entries(config.statuses).map(([k, s]) => [
							text(k),
							{ name: text(s.name), type: text(s.type) },
						]),
					)
				: undefined,
	});
	return p;
}
export function readProject(file: string): ProjectSettings | undefined {
	let stat: ReturnType<typeof lstatSync>;
	try {
		stat = lstatSync(file);
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
		throw e;
	}
	if (!stat.isFile() || stat.size > 128 * 1024) throw invalid();
	const raw = decode(readFileSync(file, "utf8")) as unknown as ProjectSettings;
	try {
		const safe = projectSettings(
			{
				source: raw.source,
				teams: raw.teams,
				users: {},
				status_transitions: raw.status_transitions,
				statuses: raw.statuses,
			},
			{ ...raw, teams: undefined, current_user: [] },
		);
		if (!isDeepStrictEqual(clone(raw), safe)) throw invalid();
		return safe;
	} catch {
		throw invalid();
	}
}
export function targetDescription(p: ProjectSettings) {
	const plan = p.source.itsaplan;
	if (plan) return `${p.source.type} ${plan.base_url} ${plan.project}`;
	const forge = p.source.github || p.source.gitlab;
	if (forge)
		return `${p.source.type} ${forge.host}/${"repo" in forge ? forge.repo : forge.project}`;
	return `${p.source.type} ${[p.team, ...(p.qa_pm_teams ?? []).map((q) => q.team)].map((k) => `${k} (${p.teams[k].id})`).join(", ")}`;
}
export const targetPin = (p: ProjectSettings) =>
	createHash("sha256")
		.update(
			JSON.stringify(
				p.source.itsaplan
					? // The key goes to base_url: a changed one is a new target
						[
							p.source.type,
							p.source.itsaplan.base_url,
							p.source.itsaplan.project,
						]
					: p.source.github || p.source.gitlab
						? [
								p.source.type,
								p.source.github?.host ?? p.source.gitlab?.host,
								p.source.github?.repo ?? p.source.gitlab?.project,
							]
						: [
								p.source.type,
								p.teams[p.team].id,
								(p.qa_pm_teams ?? []).map((q) => p.teams[q.team].id).sort(),
							],
			),
		)
		.digest("hex");
export function checkPin(
	project: ProjectSettings | undefined,
	local: Partial<LocalConfig> | undefined,
) {
	if (
		project
			? local?.project_target !== targetPin(project)
			: local?.project_target !== undefined
	)
		throw new TttError(
			"refused",
			"Project target is new, changed or missing. Confirm the target with ttt init before using personal credentials.",
		);
}
export function projectConfig(
	p: ProjectSettings,
	privateConfig: Config,
): Config {
	const source = clone(p.source);
	if (source.github && privateConfig.source?.github?.app_slug)
		source.github.app_slug = privateConfig.source.github.app_slug;
	if (
		source.gitlab &&
		privateConfig.source?.gitlab?.multi_assignee !== undefined
	)
		source.gitlab.multi_assignee = privateConfig.source.gitlab.multi_assignee;
	if (source.type === "trello" && privateConfig.source?.trello)
		source.trello = privateConfig.source.trello;
	return {
		...privateConfig,
		source,
		teams: { ...privateConfig.teams, ...p.teams },
		status_transitions: p.status_transitions,
		...(p.statuses ? { statuses: p.statuses } : {}),
	};
}
export function privateConfig(config: Config, p: ProjectSettings) {
	const { source, teams, status_transitions: _, ...rest } = config;
	const extra = source?.github?.app_slug
		? { github: { app_slug: source.github.app_slug } }
		: source?.gitlab?.multi_assignee !== undefined
			? { gitlab: { multi_assignee: source.gitlab.multi_assignee } }
			: source?.trello
				? { trello: source.trello }
				: undefined;
	return {
		...rest,
		...(p.statuses ? { statuses: undefined } : {}),
		source: extra,
		teams: Object.fromEntries(
			Object.entries(teams).filter(([k]) => !Object.hasOwn(p.teams, k)),
		),
	};
}
export function privateLocal(l: LocalConfig, p: ProjectSettings) {
	const {
		team: _,
		teams: __,
		dev_testing_status: ___,
		qa_pm_teams: ____,
		completion_mode: _____,
		status_source: ______,
		...rest
	} = l;
	return { ...rest, project_target: targetPin(p), share_project: true };
}
export function projectLocal(p: ProjectSettings, l: LocalConfig): LocalConfig {
	return {
		...l,
		team: p.team,
		dev_testing_status: p.dev_testing_status,
		qa_pm_teams: p.qa_pm_teams,
		completion_mode: p.completion_mode,
		status_source: p.status_source,
	};
}

export function verifyPublishable(
	p: ProjectSettings,
	config: Config,
	local: LocalConfig,
) {
	const strings = (v: unknown): string[] =>
		typeof v === "string"
			? [v]
			: v && typeof v === "object"
				? Object.entries(v).flatMap(([k, val]) => [k, ...strings(val)])
				: [];
	const values = strings(p);
	const ids = new Set(Object.values(config.users ?? {}).map((u) => u.id));
	let file: Record<string, string> = {};
	try {
		file = parseEnv(readFileSync(getPaths().envPath, "utf8"));
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
	}
	const names = credentialNames(
		local.token_env,
		local.linear_api_key_env,
		local.itsaplan_api_key_env,
	);
	const secrets = [
		...names.flatMap((name) => [process.env[name], file[name]]),
		config.source?.trello?.token,
		config.source?.trello?.apiKey,
	]
		.flatMap((v) => [v, bearerValue(v)])
		.filter((v): v is string => !!v);
	const freeText = [
		...Object.values(p.teams).map((t) => t.name),
		...Object.values(p.source.github?.labels ?? p.source.gitlab?.labels ?? {}),
		...Object.values(p.status_transitions ?? {}).flat(),
		...Object.values(p.statuses ?? {}).map((s) => s.name),
		...(p.qa_pm_teams ?? []).map((q) => q.testing_status),
		p.dev_testing_status ?? "",
	];
	if (
		freeText.some((v) => Array.from(ids).some((id) => id && v.includes(id))) ||
		values.some((v) => ids.has(v) || secrets.some((s) => v.includes(s)))
	)
		throw new TttError(
			"refused",
			"Refusing to share a project field containing a personal ID or credential.",
		);
}
