import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	linkSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	unlinkSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { projectRoot, storeKey } from "@weihung1017/work-store";

export function configHome(
	platform: NodeJS.Platform = process.platform,
	env: NodeJS.ProcessEnv = process.env,
	home = os.homedir(),
) {
	const p = platform === "win32" ? path.win32 : path.posix;
	if (env.TTT_CONFIG_HOME) return p.resolve(env.TTT_CONFIG_HOME);
	// A test file that would read or write the real config folder (and its
	// work store) stops here: scripts/test-support/preload.ts sets a
	// disposable one, and bunfig.toml preloads it from the repo root. Only
	// the test runner's own process: a CLI a test spawns, or ttt run with
	// NODE_ENV=test, is not a test file
	if (
		env === process.env &&
		env.NODE_ENV === "test" &&
		/\.test\.[cm]?[jt]sx?$/.test(process.argv[1] ?? "")
	) {
		throw new Error(
			"TTT_CONFIG_HOME is unset under bun test: run it from the repo root, where bunfig.toml preloads scripts/test-support/preload.ts, so the test never touches the real config folder.",
		);
	}
	return p.join(
		platform === "win32"
			? env.APPDATA || p.join(home, "AppData", "Roaming")
			: env.XDG_CONFIG_HOME || p.join(home, ".config"),
		"ttt",
	);
}

const rootOf = (base: string) =>
	path.basename(base) === ".ttt" ? path.dirname(base) : base;

/**
 * The project a workspace belongs to, as the work store keys it: the main
 * checkout of a linked worktree, the superproject of a submodule checkout
 * (unless the submodule's main checkout holds its own .ttt: a separate
 * workspace keeps its own settings and store), else the folder itself.
 * Read from files only, no process spawned.
 */
function projectKey(base: string) {
	return projectRoot(rootOf(base)).root;
}

/**
 * How ttt 3 keyed the same workspace: the typed-case real path, shared only
 * by a registered linked worktree of a main checkout. Read once, to move a
 * personal folder kept under it.
 */
function legacyProjectKey(base: string) {
	const root = rootOf(base);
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
		return path.dirname(common);
	} catch {
		return identity;
	}
}
const PERSONAL_FILES = ["config.toon", "local.toon", ".env"];
/**
 * ttt 4 keys the personal folder by the store's project root. Each settings
 * file the new folder lacks and the folder ttt 3 used has moves, one by
 * one: a hard link then the old name's removal, so a file the new folder
 * has is never overwritten (EEXIST) and a move a crash cut short finishes
 * on the next run.
 */
function moveLegacyPersonal(base: string, home: string, dir: string) {
	const missing = PERSONAL_FILES.filter(
		(name) => !existsSync(path.join(dir, name)),
	);
	if (missing.length === 0) return;
	const old = path.join(home, "projects", keyOf(legacyProjectKey(base)));
	if (old === dir) return;
	const moving = missing.filter((name) => existsSync(path.join(old, name)));
	if (moving.length === 0) return;
	ensurePersonalDir(dir);
	for (const name of moving) {
		const from = path.join(old, name);
		try {
			linkSync(from, path.join(dir, name));
		} catch (e) {
			const code = (e as NodeJS.ErrnoException).code;
			// Another run moved it, or wrote one meanwhile: keep that one
			if (code === "EEXIST" || code === "ENOENT") continue;
			throw e;
		}
		try {
			unlinkSync(from);
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
		}
	}
}
const keyOf = (root: string) => createHash("sha256").update(root).digest("hex");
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
	const dir = path.join(home, "projects", storeKey(key));
	const destinations = [canonical(home), canonical(dir)];
	const root = rootOf(base);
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
/** The work store's folder for this workspace: `work/` in its personal folder. */
export function storeDir(base: string, home = configHome()) {
	return path.join(personalDir(base, home), "work");
}
export function workspaceFiles(baseDir: string, home = configHome()) {
	const personal = personalDir(baseDir, home);
	moveLegacyPersonal(baseDir, home, personal);
	const projectPath = path.join(baseDir, "project.toon");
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
