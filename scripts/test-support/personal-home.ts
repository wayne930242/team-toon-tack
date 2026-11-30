import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { workspaceFiles } from "../lib/personal-paths.js";

/** Every CLI subprocess in these fixtures uses a disposable personal root. */
const home = mkdtempSync(path.join(tmpdir(), "ttt-tests-home-"));
process.env.TTT_CONFIG_HOME = home;
process.on("exit", () => rmSync(home, { recursive: true, force: true }));
export function fixtureConfig(base: string) {
	return workspaceFiles(base).configPath;
}
export function fixtureLocal(base: string) {
	return workspaceFiles(base).localPath;
}
