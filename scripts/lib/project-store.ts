import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { decode, encode } from "@toon-format/toon";
import type { Config, LocalConfig } from "../utils.js";
import { writeFileAtomic } from "./atomic-file.js";
import { TttError } from "./machine/index.js";
import { getPaths } from "./paths.js";
import {
	checkPin,
	type ProjectSettings,
	privateConfig,
	privateLocal,
	projectConfig,
	projectLocal,
	projectSettings,
	readProject,
	targetPin,
	verifyPublishable,
} from "./project-settings.js";

export function storedLocal(file: string): LocalConfig | undefined {
	try {
		return decode(readFileSync(file, "utf8"), {
			strict: false,
		}) as unknown as LocalConfig;
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
		throw e;
	}
}
export function checkedProject(paths: ReturnType<typeof getPaths>) {
	const p = readProject(paths.projectPath);
	// An ignored repo-local file is readable for legacy setups, but can never authorize a portable destination.
	const trusted = storedLocal(path.join(paths.personal, "local.toon"));
	checkPin(p, trusted);
	return p;
}
export function effectiveConfig(
	config: Config,
	paths: ReturnType<typeof getPaths>,
) {
	const p = checkedProject(paths);
	if (paths.configPath === path.join(paths.personal, "config.toon")) {
		try {
			const cache = decode(
				readFileSync(path.join(paths.baseDir, "cache.toon"), "utf8"),
				{ strict: false },
			) as unknown as Pick<Config, "labels">;
			config = { ...config, labels: cache.labels ?? config.labels };
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
		}
	}
	return p ? projectConfig(p, config) : config;
}
export function effectiveLocal(
	local: LocalConfig,
	paths: ReturnType<typeof getPaths>,
) {
	const p = checkedProject(paths);
	return p ? projectLocal(p, local) : local;
}
const write = (file: string, value: unknown) =>
	writeFileAtomic(file, encode(JSON.parse(JSON.stringify(value))), {
		newFileMode: 0o600,
		privateFile: ["config.toon", "local.toon"].includes(path.basename(file)),
	});
export async function writeSettings(
	paths: {
		baseDir: string;
		configPath: string;
		localPath: string;
		projectPath: string;
	},
	config: Config,
	local: LocalConfig,
	project?: ProjectSettings,
) {
	// Write the official project description before the pin. A failed write cannot authorize a different target.
	const { labels, ...withoutLabels } = config;
	await write(path.join(paths.baseDir, "cache.toon"), { labels });
	if (project) {
		await write(paths.configPath, privateConfig(withoutLabels, project));
		if (!readProject(paths.projectPath))
			await write(paths.projectPath, project);
		await write(paths.localPath, privateLocal(local, project));
	} else {
		const { project_target: _, ...rest } = local;
		await write(paths.configPath, withoutLabels);
		await write(paths.localPath, { ...rest, share_project: false });
	}
}
export async function saveConfigParts(config: Config) {
	const paths = getPaths(),
		p = checkedProject(paths);
	if (paths.configPath === path.join(paths.personal, "config.toon")) {
		const { labels, ...rest } = config;
		await write(path.join(paths.baseDir, "cache.toon"), { labels });
		config = rest;
	}
	if (!p) {
		await write(paths.configPath, config);
		return;
	}
	const stored = storedLocal(paths.localPath);
	if (!stored)
		throw new TttError(
			"not_found",
			"Missing personal configuration; run ttt init.",
		);
	const local = projectLocal(p, stored);
	const next = projectSettings(config, local);
	verifyPublishable(next, config, local);
	if (targetPin(next) !== targetPin(p))
		throw new TttError(
			"refused",
			"Project target changed; use ttt init to confirm it.",
		);
	await write(paths.configPath, privateConfig(config, next));
	if (encode(p) !== encode(next)) await write(paths.projectPath, next);
}
export async function saveLocalParts(local: LocalConfig) {
	const paths = getPaths(),
		p = checkedProject(paths);
	if (!p) {
		await write(paths.localPath, local);
		return;
	}
	const config = projectConfig(
		p,
		decode(await fs.readFile(paths.configPath, "utf8"), {
			strict: false,
		}) as unknown as Config,
	);
	const next = projectSettings(config, local);
	verifyPublishable(next, config, local);
	if (targetPin(next) !== targetPin(p))
		throw new TttError(
			"refused",
			"Project target changed; update project.toon and confirm it with ttt init.",
		);
	await write(paths.projectPath, next);
	await write(paths.localPath, privateLocal(local, next));
}
