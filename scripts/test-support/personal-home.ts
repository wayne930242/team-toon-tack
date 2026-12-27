import { workspaceFiles } from "../lib/personal-paths.js";

export function fixtureConfig(base: string) {
	return workspaceFiles(base).configPath;
}
export function fixtureLocal(base: string) {
	return workspaceFiles(base).localPath;
}
