import { spawnSync } from "node:child_process";
import { existsSync, lstatSync } from "node:fs";
import path from "node:path";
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
		throw new Error("Refusing linked legacy personal files.");
	const run = (args: string[]) =>
		spawnSync("git", args, { cwd: p.baseDir, encoding: "utf8" });
	const root = run(["rev-parse", "--show-toplevel"]);
	if (root.status !== 0) {
		if (root.stderr?.includes("not a git repository")) return;
		throw new Error("Cannot verify legacy personal files with git.");
	}
	const tracked = run(["ls-files", "-z", "--", ...files]);
	if (tracked.status !== 0 || tracked.stdout)
		throw new Error(
			"Refusing tracked or unverifiable legacy personal files; personal configuration must not come from Git.",
		);
}
