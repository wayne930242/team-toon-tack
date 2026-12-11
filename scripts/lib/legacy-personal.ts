import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { gitChildEnv } from "./git-env.js";
import { TttError } from "./machine/index.js";
import type { getPaths } from "./paths.js";

/** A checkout may supply project settings, not personal settings for import. */
export function checkLegacyPersonal(p: ReturnType<typeof getPaths>) {
	if (path.dirname(p.configPath) !== p.baseDir) return;
	const files = ["config.toon", "local.toon", ".env"];
	if (
		lstatSync(p.baseDir).isSymbolicLink() ||
		files.some(
			(f) =>
				existsSync(path.join(p.baseDir, f)) &&
				!lstatSync(path.join(p.baseDir, f)).isFile(),
		)
	)
		throw new TttError("refused", "Refusing linked legacy personal files.");
	const run = (args: string[]) =>
		spawnSync("git", args, {
			cwd: p.baseDir,
			encoding: "utf8",
			env: gitChildEnv(),
		});
	const root = run(["rev-parse", "--show-toplevel"]);
	if (root.status !== 0) {
		if (root.stderr?.includes("not a git repository")) return;
		throw new TttError(
			"refused",
			"Cannot verify legacy personal files with git.",
		);
	}
	// Match the entire repository-relative path, not a case-sensitive prefix
	// for the cwd. Limit Git's output to the three files even in a large repo.
	const top = root.stdout.replace(/\r?\n$/, "");
	const prefix = path
		.relative(realpathSync(top), realpathSync(p.baseDir))
		.split(path.sep)
		.join("/");
	const tracked = spawnSync(
		"git",
		[
			"ls-files",
			"-z",
			"--",
			...files.map(
				(name) => `:(top,icase,literal)${path.posix.join(prefix, name)}`,
			),
		],
		{
			cwd: top,
			encoding: "utf8",
			env: {
				...gitChildEnv(),
				GIT_LITERAL_PATHSPECS: "0",
				GIT_GLOB_PATHSPECS: "0",
				GIT_NOGLOB_PATHSPECS: "0",
				GIT_ICASE_PATHSPECS: "0",
			},
		},
	);
	if (tracked.status !== 0 || tracked.stdout)
		throw new TttError(
			"refused",
			"Refusing tracked or unverifiable legacy personal files; personal configuration must not come from Git.",
		);
}
