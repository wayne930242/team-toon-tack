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

/** A superproject S with a submodule checkout S/apps/sub, each with a .ttt. */
function superproject() {
	const top = realpathSync.native(mkdtempSync(path.join(tmpdir(), "ttt-pp-")));
	const s = path.join(top, "S");
	mkdirSync(path.join(s, ".git", "modules", "apps", "sub"), {
		recursive: true,
	});
	const sub = path.join(s, "apps", "sub");
	mkdirSync(path.join(sub, ".ttt"), { recursive: true });
	writeFileSync(
		path.join(sub, ".git"),
		"gitdir: ../../.git/modules/apps/sub\n",
	);
	const home = mkdtempSync(path.join(tmpdir(), "ttt-pp-home-"));
	return { s, sub, home };
}

describe("personal folder key", () => {
	test("is the work store's key of the project root (no git spawn)", () => {
		const { s, sub, home } = superproject();
		const dir = personalDir(path.join(sub, ".ttt"), home);
		expect(dir).toBe(path.join(home, "projects", storeKey(s)));
		expect(projectRoot(sub).root).toBe(s);
		expect(storeDir(path.join(sub, ".ttt"), home)).toBe(path.join(dir, "work"));
	});

	test("config.toon and local.toon move once from the old key's folder", () => {
		const { s, sub, home } = superproject();
		const base = path.join(sub, ".ttt");
		// ttt 3 keyed this checkout by its own path
		const old = path.join(home, "projects", sha(sub));
		mkdirSync(old, { recursive: true });
		writeFileSync(path.join(old, "config.toon"), "source:\n  type: local\n");
		writeFileSync(path.join(old, "local.toon"), "current_user: a\n");

		const files = workspaceFiles(base, home);

		const fresh = path.join(home, "projects", storeKey(s));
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
		const { s, sub, home } = superproject();
		const base = path.join(sub, ".ttt");
		const old = path.join(home, "projects", sha(sub));
		mkdirSync(old, { recursive: true });
		writeFileSync(path.join(old, "config.toon"), "old config\n");
		writeFileSync(path.join(old, "local.toon"), "old local\n");
		writeFileSync(path.join(old, ".env"), "TOKEN_VAR=x\n");
		// A run stopped after config.toon moved, and a new config was written
		const fresh = path.join(home, "projects", storeKey(s));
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
