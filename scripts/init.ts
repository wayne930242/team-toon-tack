#!/usr/bin/env bun
import fs from "node:fs/promises";
import path from "node:path";
import { decode } from "@toon-format/toon";
import { SOURCES } from "./lib/adapters/registry.js";
import { isResolveInit } from "./lib/command-entry.js";
import { parseEnv, writeDotEnv } from "./lib/env.js";
import {
	type InitPaths,
	parseArgs,
	printHelp,
	selectTaskSource,
} from "./lib/init/index.js";
import {
	decideShare,
	personalOptions,
	projectIgnore,
} from "./lib/init/share-project.js";
import { checkLegacyPersonal } from "./lib/legacy-personal.js";
import {
	classify,
	isJsonMode,
	legacyResult,
	markFailed,
	reportError,
	result,
	TttError,
} from "./lib/machine/index.js";
import { confirm } from "./lib/machine/prompt.js";
import { refuseDuringMigration } from "./lib/migration-marker.js";
import { ensurePersonalDir } from "./lib/personal-paths.js";
import {
	projectSettings,
	readProject,
	targetDescription,
	targetPin,
	verifyPublishable,
} from "./lib/project-settings.js";
import {
	checkedProject,
	effectiveConfig,
	storedLocal,
	writeSettings,
} from "./lib/project-store.js";
import {
	type Config,
	fileExists,
	getPaths,
	type LocalConfig,
} from "./utils.js";

async function init() {
	const args = process.argv.slice(2);
	if (args.includes("--help") || args.includes("-h")) {
		printHelp();
		return;
	}
	let options = parseArgs(args);
	if (options.source && SOURCES[options.source].standalone)
		await SOURCES[options.source].loadInit();
	const paths = getPaths({ search: false });
	if (isResolveInit("init", args)) {
		checkedProject(paths);
		const { resolveTrello } = await import("./lib/init/trello-selection.js");
		legacyResult(await resolveTrello(options));
		return;
	}
	await refuseDuringMigration(paths.baseDir);
	checkLegacyPersonal(paths);
	const original = readProject(paths.projectPath);
	const prior = storedLocal(paths.localPath);
	const requestedPrivate =
		options.source && SOURCES[options.source].privateSettings;
	if (requestedPrivate && (options.shareProject || original))
		throw new TttError(
			"refused",
			"This source requires private settings; shared project settings are not supported.",
		);
	if (!original && prior?.project_target)
		throw new TttError(
			"not_found",
			"Confirmed project.toon is missing; restore it before personal init.",
		);
	const existing = await fileExists(paths.configPath);
	const log = options.json ? console.error : console.log;
	const migration =
		existing && !original && options.shareProject === true && !options.force;
	if ((existing || prior) && !options.force && !migration && !original) {
		if (!options.interactive)
			throw new TttError(
				"needs_confirmation",
				"Existing configuration found. Use --force to overwrite existing files.",
				{
					prompt: {
						kind: "confirm",
						message: "Update existing configuration?",
						default: true,
					},
					flag: "--force",
				},
			);
		if (
			!(await confirm({
				message: "Update existing configuration?",
				default: true,
			}))
		) {
			result({ initialized: false, aborted: true });
			return;
		}
	}
	if (original) {
		if (options.shareProject === false)
			throw new TttError(
				"refused",
				"A shared project already exists. Remove it from version control deliberately; --no-share-project does not untrack files.",
			);
		options = await personalOptions(options, original, prior);
	}
	const personal = paths.personal;
	const out = {
		...paths,
		configPath: path.join(personal, "config.toon"),
		localPath: path.join(personal, "local.toon"),
		envPath: path.join(personal, ".env"),
	};
	const legacy = paths.configPath !== out.configPath;
	const mergeLegacyEnv = async () => {
		if (!legacy || !(await fileExists(paths.envPath))) return;
		const old = parseEnv(await fs.readFile(paths.envPath, "utf8"));
		const saved = (await fileExists(out.envPath))
			? parseEnv(await fs.readFile(out.envPath, "utf8"))
			: {};
		await writeDotEnv(out.envPath, { ...old, ...saved });
	};
	const persist = async (config: Config, local: LocalConfig) => {
		if (legacy && !migration && existing && prior) {
			const old = decode(await fs.readFile(paths.configPath, "utf8"), {
				strict: false,
			}) as unknown as Config;
			if (
				(old.source?.type ?? "linear") === (config.source?.type ?? "linear") &&
				old.teams[prior.team]?.id === config.teams[local.team]?.id
			) {
				config.cycle_history = old.cycle_history ?? config.cycle_history;
				config.current_cycle ??= old.current_cycle;
				config.priority_order = old.priority_order ?? config.priority_order;
				local.exclude_labels ??= prior.exclude_labels;
				local.labels ??= prior.labels;
			}
		}
		await refuseDuringMigration(paths.baseDir);
		const now = readProject(paths.projectPath);
		if (JSON.stringify(now) !== JSON.stringify(original))
			throw new TttError(
				"conflict",
				"project.toon changed during init. Retry and confirm the new target.",
			);
		const share =
			original !== undefined ||
			(await decideShare(
				options,
				config.source?.type ?? "linear",
				path.dirname(paths.baseDir),
				prior?.share_project,
			));
		const project = share
			? (original ?? projectSettings(config, local))
			: undefined;
		if (project) {
			verifyPublishable(project, config, local);
			if (
				original &&
				targetPin(projectSettings(config, local)) !== targetPin(original)
			)
				throw new TttError(
					"refused",
					"Authenticated source did not confirm the expected project target. No personal configuration saved.",
				);
		}
		await projectIgnore(paths.baseDir, share);
		await fs.mkdir(paths.baseDir, { recursive: true });
		ensurePersonalDir(personal);
		if (migration) await mergeLegacyEnv();
		await writeSettings(out, config, local, project);
		result({
			initialized: true,
			source: config.source?.type ?? "linear",
			team: local.team,
			user: local.current_user,
			shared: share,
			personal: share && original !== undefined,
			paths: {
				config: out.configPath,
				local: out.localPath,
				env: out.envPath,
				project: share ? paths.projectPath : null,
			},
		});
		log(
			share
				? `Project settings: ${paths.projectPath} (not staged).`
				: "Project settings are private.",
		);
	};
	if (migration) {
		if (!prior) {
			throw new TttError("not_found", "No personal configuration to migrate.");
		}
		const c = decode(await fs.readFile(paths.configPath, "utf8"), {
			strict: false,
		}) as unknown as Config;
		const config = effectiveConfig(c, paths);
		if (paths.configPath !== out.configPath) {
			const p = projectSettings(config, prior);
			const f = p.source.github ?? p.source.gitlab;
			const ok = options.interactive
				? await confirm({
						message: `Use personal credentials for ${targetDescription(p)}?`,
						default: false,
					})
				: (p.source.github
						? options.repo === p.source.github.repo
						: p.source.gitlab
							? options.project === p.source.gitlab.project
							: p.source.type === "trello"
								? options.teamId === p.teams[p.team].id
								: options.team === p.teams[p.team].id) &&
					(!f ||
						options.host === f.host ||
						(!options.host &&
							f.host === (p.source.github ? "github.com" : "gitlab.com")));
			if (!ok)
				throw new TttError(
					options.interactive ? "refused" : "needs_confirmation",
					"Confirm the legacy target with --repo, --project, --team or --source trello --team-id and, for a custom forge, a matching --host.",
					options.interactive
						? undefined
						: {
								prompt: {
									kind: "confirm",
									message: `Use personal credentials for ${targetDescription(p)}?`,
									default: false,
								},
							},
				);
		}
		await persist(config, prior);
		return;
	}
	const source = await selectTaskSource(options);
	const entry = SOURCES[source];
	if (entry.privateSettings) {
		if (options.shareProject || original)
			throw new TttError(
				"refused",
				"This source requires private settings; shared project settings are not supported.",
			);
		options.shareProject = false;
	} else if (options.workspace !== undefined || options.baseUrl !== undefined) {
		throw new TttError(
			"usage",
			"--workspace and --base-url require a source that uses them (Plane).",
		);
	}
	if (
		((options.json && !isJsonMode()) ||
			options.createLabels ||
			options.labelColor !== undefined ||
			options.labelDescription !== undefined) &&
		source !== "github" &&
		source !== "gitlab"
	)
		throw new TttError(
			"usage",
			"--json and label creation options require --source github or --source gitlab.",
		);
	const flow = await entry.loadInit();
	ensurePersonalDir(personal);
	if (!entry.privateSettings) await mergeLegacyEnv();
	const initPaths: InitPaths = {
		...out,
		persist,
		legacyConfigPath: legacy ? paths.configPath : undefined,
	};
	await flow(options, initPaths);
}
// A plain error init throws refuses an option or a setting: usage
init().catch((error) => {
	const { code } = classify(error);
	if (code !== "internal") return reportError(error);
	console.error(error instanceof Error ? error.message : error);
	markFailed("usage", error instanceof Error ? error.message : String(error));
});
