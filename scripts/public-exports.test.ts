/**
 * The package's public API, `team-toon-tack` and `team-toon-tack/utils`,
 * keeps every value v3.17.0 exported: a program importing one of them by
 * name must still load after an upgrade. Types are checked at compile time
 * by scripts/test-support/public-api.types.ts.
 */
import { test } from "bun:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

/** Every value export of v3.17.0's scripts/utils.ts, the root and ./utils entry. */
const V3_17_0_VALUES = [
	"DEFAULT_PRIORITY_ORDER",
	"PRIORITY_NAMES",
	"appActorUserEmails",
	"fileExists",
	"findAncestorWithTtt",
	"findTaskByIssueId",
	"getCurrentUserKeys",
	"getDefaultTeamKey",
	"getLinearClient",
	"getPaths",
	"getPrioritySortIndex",
	"getSourceName",
	"getSourceType",
	"getTaskSourceId",
	"getTeamId",
	"getUserEmail",
	"getUserEmails",
	"loadConfig",
	"loadCycleData",
	"loadLocalConfig",
	"preserveLocalTaskFields",
	"removeTaskFromCycleData",
	"saveConfig",
	"saveCycleData",
	"saveLocalConfig",
	"sourceIssueToTask",
	"upsertTaskInCycleData",
	"withRetry",
];

const root = path.join(import.meta.dirname, "..");
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));

for (const entry of [".", "./utils"]) {
	test(`package entry "${entry}" keeps every v3.17.0 export (B-F001)`, async () => {
		const target: string = pkg.exports[entry];
		assert.match(target, /^\.\/dist\/.+\.js$/, `${entry} maps to ${target}`);
		// The built file comes from the source of the same path under scripts/
		const source = path.join(
			root,
			target.replace(/^\.\/dist\//, "").replace(/\.js$/, ".ts"),
		);
		const mod = await import(source);
		const missing = V3_17_0_VALUES.filter((name) => mod[name] === undefined);
		assert.deepEqual(missing, [], `${entry} lost ${missing.join(", ")}`);
	});
}
