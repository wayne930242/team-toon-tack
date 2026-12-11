import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { projectRoot, storeKey } from "@weihung1017/work-store";
import {
	configHome,
	personalDir,
	storeDir,
	workspaceFiles,
} from "./personal-paths.js";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/**
 * A superproject S (its own .git folder) with a submodule checkout
 * S/apps/sub; `ttt` gives the submodule its own .ttt workspace, as mosahill's
 * frontend-client has.
 */
function superproject(o: { ttt?: boolean } = {}) {
	const top = realpathSync.native(mkdtempSync(path.join(tmpdir(), "ttt-pp-")));
	const s = path.join(top, "S");
	const modules = path.join(s, ".git", "modules", "apps", "sub");
	mkdirSync(modules, { recursive: true });
	writeFileSync(
		path.join(s, ".gitmodules"),
		'[submodule "apps/sub"]\n\tpath = apps/sub\n',
	);
	const sub = path.join(s, "apps", "sub");
	mkdirSync(sub, { recursive: true });
	if (o.ttt) mkdirSync(path.join(sub, ".ttt"));
	writeFileSync(
		path.join(sub, ".git"),
		"gitdir: ../../.git/modules/apps/sub\n",
	);
	const home = mkdtempSync(path.join(tmpdir(), "ttt-pp-home-"));
	return { top, s, sub, modules, home };
}

/** A linked worktree W of the submodule (no .ttt of its own). */
function submoduleWorktree(top: string, modules: string) {
	const w = path.join(top, "W");
	const g = path.join(modules, "worktrees", "w");
	mkdirSync(g, { recursive: true });
	mkdirSync(w);
	writeFileSync(path.join(w, ".git"), `gitdir: ${g}\n`);
	writeFileSync(path.join(g, "gitdir"), `${path.join(w, ".git")}\n`);
	writeFileSync(path.join(g, "commondir"), "../..\n");
	return w;
}

describe("personal folder key", () => {
	test("is the work store's key of the project root (no git spawn)", () => {
		const { s, sub, home } = superproject();
		const dir = personalDir(path.join(sub, ".ttt"), home);
		expect(dir).toBe(path.join(home, "projects", storeKey(s)));
		expect(projectRoot(sub).root).toBe(s);
		expect(storeDir(path.join(sub, ".ttt"), home)).toBe(path.join(dir, "work"));
	});

	test("a submodule with its own .ttt keeps its own personal folder and store (mosahill)", () => {
		const { s, sub, home } = superproject({ ttt: true });
		mkdirSync(path.join(s, ".ttt"));
		// The superproject still keeps its settings in the checkout (ttt 3)
		writeFileSync(path.join(s, ".ttt", "config.toon"), "board A\n");
		const mine = personalDir(path.join(sub, ".ttt"), home);
		const theirs = personalDir(path.join(s, ".ttt"), home);
		expect(mine).toBe(path.join(home, "projects", storeKey(sub)));
		expect(theirs).toBe(path.join(home, "projects", storeKey(s)));
		expect(storeDir(path.join(sub, ".ttt"), home)).not.toBe(
			storeDir(path.join(s, ".ttt"), home),
		);
		// ttt init in the submodule writes its personal settings
		mkdirSync(mine, { recursive: true });
		writeFileSync(path.join(mine, "config.toon"), "board B\n");
		const files = workspaceFiles(path.join(s, ".ttt"), home);
		expect(readFileSync(files.configPath, "utf8")).toBe("board A\n");
	});

	test("config.toon and local.toon move once from the old key's folder", () => {
		const { top, sub, modules, home } = superproject({ ttt: true });
		const w = submoduleWorktree(top, modules);
		const base = path.join(w, ".ttt");
		expect(projectRoot(w).root).toBe(sub);
		// ttt 3 keyed a submodule's linked worktree by its own path
		const old = path.join(home, "projects", sha(w));
		mkdirSync(old, { recursive: true });
		writeFileSync(path.join(old, "config.toon"), "source:\n  type: local\n");
		writeFileSync(path.join(old, "local.toon"), "current_user: a\n");

		const files = workspaceFiles(base, home);

		const fresh = path.join(home, "projects", storeKey(sub));
		expect(files.configPath).toBe(path.join(fresh, "config.toon"));
		expect(readFileSync(files.configPath, "utf8")).toContain("local");
		expect(readFileSync(files.localPath, "utf8")).toContain("current_user");
		expect(existsSync(path.join(old, "config.toon"))).toBe(false);
		// A second read finds the new folder and moves nothing
		writeFileSync(path.join(old, "config.toon"), "stale\n");
		expect(
			readFileSync(workspaceFiles(base, home).configPath, "utf8"),
		).not.toBe("stale\n");
	});

	test("the move goes file by file and never overwrites one the new folder has", () => {
		const { top, sub, modules, home } = superproject({ ttt: true });
		const w = submoduleWorktree(top, modules);
		const base = path.join(w, ".ttt");
		const old = path.join(home, "projects", sha(w));
		mkdirSync(old, { recursive: true });
		writeFileSync(path.join(old, "config.toon"), "old config\n");
		writeFileSync(path.join(old, "local.toon"), "old local\n");
		writeFileSync(path.join(old, ".env"), "TOKEN_VAR=x\n");
		// A run stopped after config.toon moved, and a new config was written
		const fresh = path.join(home, "projects", storeKey(sub));
		mkdirSync(fresh, { recursive: true });
		writeFileSync(path.join(fresh, "config.toon"), "new config\n");

		workspaceFiles(base, home);

		expect(readFileSync(path.join(fresh, "config.toon"), "utf8")).toBe(
			"new config\n",
		);
		expect(readFileSync(path.join(fresh, "local.toon"), "utf8")).toBe(
			"old local\n",
		);
		expect(readFileSync(path.join(fresh, ".env"), "utf8")).toBe(
			"TOKEN_VAR=x\n",
		);
		expect(existsSync(path.join(old, "local.toon"))).toBe(false);
		// The one the new folder had stays where it was
		expect(readFileSync(path.join(old, "config.toon"), "utf8")).toBe(
			"old config\n",
		);
	});

	test("under bun test, a config home that falls back to the real one throws", () => {
		const saved = process.env.TTT_CONFIG_HOME;
		delete process.env.TTT_CONFIG_HOME;
		try {
			expect(() => configHome()).toThrow("TTT_CONFIG_HOME");
		} finally {
			process.env.TTT_CONFIG_HOME = saved;
		}
		// An explicit environment, as the configHome table tests pass, is asked for
		expect(configHome("linux", {}, "/home/a")).toBe("/home/a/.config/ttt");
	});
});
