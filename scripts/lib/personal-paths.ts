import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { gitChildEnv } from "./git-env.js";

export function configHome(
	platform: NodeJS.Platform = process.platform,
	env: NodeJS.ProcessEnv = process.env,
	home = os.homedir(),
) {
	const p = platform === "win32" ? path.win32 : path.posix;
	if (env.TTT_CONFIG_HOME) return p.resolve(env.TTT_CONFIG_HOME);
	return p.join(
		platform === "win32"
			? env.APPDATA || p.join(home, "AppData", "Roaming")
			: env.XDG_CONFIG_HOME || p.join(home, ".config"),
		"ttt",
	);
}

/** Share personal settings between registered worktrees only, never merely because a checkout points at another .git. */
function projectKey(base: string) {
	const root = path.basename(base) === ".ttt" ? path.dirname(base) : base;
	let identity: string;
	try {
		identity = realpathSync(root);
	} catch {
		identity = path.resolve(root);
	}
	const dot = path.join(identity, ".git");
	try {
		const link = readFileSync(dot, "utf8").trim();
		if (!link.startsWith("gitdir: ")) return identity;
		const dir = realpathSync(path.resolve(identity, link.slice(8)));
		if (path.basename(path.dirname(dir)) !== "worktrees") return identity;
		const common = realpathSync(
			path.resolve(
				dir,
				readFileSync(path.join(dir, "commondir"), "utf8").trim(),
			),
		);
		if (
			realpathSync(
				path.resolve(
					dir,
					readFileSync(path.join(dir, "gitdir"), "utf8").trim(),
				),
			) !== realpathSync(dot) ||
			path.dirname(path.dirname(dir)) !== common ||
			path.basename(common) !== ".git"
		)
			return identity;
		const main = path.dirname(common);
		const registered = execFileSync(
			"git",
			["-C", main, "worktree", "list", "--porcelain", "-z"],
			{
				encoding: "utf8",
				stdio: ["ignore", "pipe", "ignore"],
				env: gitChildEnv(),
			},
		).split("\0");
		if (
			registered.includes(`worktree ${identity}`) &&
			registered.includes(`worktree ${main}`)
		)
			return main;
	} catch {
		/* not a registered linked checkout */
	}
	return identity;
}
function canonical(p: string): string {
	try {
		return realpathSync(p);
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
		const parent = path.dirname(p);
		if (parent === p) throw e;
		return path.join(canonical(parent), path.basename(p));
	}
}
function checkout(start: string) {
	let dir = start;
	for (;;) {
		if (existsSync(path.join(dir, ".git"))) return canonical(dir);
		const parent = path.dirname(dir);
		if (parent === dir) return;
		dir = parent;
	}
}
export function personalDir(base: string, home = configHome()) {
	const key = projectKey(base);
	const dir = path.join(
		home,
		"projects",
		createHash("sha256").update(key).digest("hex"),
	);
	const destinations = [canonical(home), canonical(dir)];
	const root = path.basename(base) === ".ttt" ? path.dirname(base) : base;
	// A plain directory (including $HOME) is not a Git worktree boundary.
	const candidates = [checkout(root), checkout(process.cwd()), checkout(key)];
	for (const boundary of new Set(candidates)) {
		if (!boundary) continue;
		for (const dest of destinations) {
			const rel = path.relative(boundary, dest);
			if (
				!rel ||
				(!path.isAbsolute(rel) &&
					rel !== ".." &&
					!rel.startsWith(`..${path.sep}`))
			)
				throw new Error(
					"The personal config directory must be outside the checkout (check TTT_CONFIG_HOME, XDG_CONFIG_HOME or APPDATA).",
				);
		}
	}
	return dir;
}
export function ensurePersonalDir(dir: string) {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	if (process.platform !== "win32") chmodSync(dir, 0o700);
}
export function workspaceFiles(baseDir: string) {
	const personal = personalDir(baseDir),
		projectPath = path.join(baseDir, "project.toon");
	const homeConfig = path.join(personal, "config.toon"),
		homeLocal = path.join(personal, "local.toon");
	const modern =
		existsSync(homeLocal) || existsSync(homeConfig) || existsSync(projectPath);
	const legacy =
		!modern &&
		["config.toon", "local.toon", ".env"].some((name) =>
			existsSync(path.join(baseDir, name)),
		);
	const from = legacy ? baseDir : personal;
	return {
		personal,
		projectPath,
		configPath: path.join(from, "config.toon"),
		localPath: path.join(from, "local.toon"),
		envPath: path.join(from, ".env"),
	};
}
