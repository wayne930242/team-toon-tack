import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { encode } from "@toon-format/toon";
import { enterCommand, takesLease } from "./command-entry.js";
import { leasesDir, liveLeases } from "./command-lease.js";
import { MigrationInProgressError } from "./migration-marker.js";

const tttDir = () => {
	const dir = path.join(mkdtempSync(path.join(tmpdir(), "ttt-entry-")), ".ttt");
	mkdirSync(dir);
	return dir;
};

describe("takesLease", () => {
	test.each([
		["show", ["MP-1"], false],
		["skill", ["managing-linear-tasks"], false],
		["migrate", ["--to", "linear"], false],
		["status", [], false],
		["status", ["MP-1"], false],
		["status", ["MP-1", "--set", "done"], true],
		["status", ["-s", "+1"], true],
		["config", [], false],
		["config", ["show"], false],
		["config", ["teams"], true],
		["order", [], false],
		["order", ["list"], false],
		["order", ["show", "app/2026-11-12-a"], false],
		["order", ["close", "app/2026-11-12-a"], true],
		["order", ["export", "app/2026-11-12-a"], true],
		["order", ["train"], true],
		["init", ["--force"], true],
		["sync", [], true],
		["claim", ["MP-1"], true],
		["cancel", ["MP-1"], true],
		["a-command-added-later", [], true],
		["claim", ["--help"], false],
		["init", ["-h"], false],
		["order", ["close", "app/2026-11-12-a", "--help"], false],
		["status", ["--set", "done", "-h"], false],
	] as [string, string[], boolean][])("%s %j → %p", (command, args, leased) => {
		expect(takesLease(command, args)).toBe(leased);
	});
});

describe("enterCommand", () => {
	test("takes its lease before it checks the marker, and refuses while the marker exists", () => {
		const dir = tttDir();
		writeFileSync(path.join(dir, "migration.toon"), "to: linear\n");
		expect(() => enterCommand(dir, "claim", ["MP-1"])).toThrow(
			MigrationInProgressError,
		);
		// The lease stays until the process exits: a migrate meanwhile sees it
		expect(liveLeases(dir).map((l) => l.command)).toEqual(["claim"]);
	});

	test("a lease names the command and a known subcommand, never an argument, and is private (R9C-F002)", () => {
		const dir = tttDir();
		enterCommand(dir, "init", ["--api-key=lin_api_SECRET", "--force"]);
		enterCommand(dir, "claim", ["MP-1"]);
		enterCommand(dir, "order", [
			"close",
			"app/2026-11-12-a",
			"--merged",
			"abc1234",
		]);
		enterCommand(dir, "config", ["teams"]);
		const files = readdirSync(leasesDir(dir)).map((name) =>
			path.join(leasesDir(dir), name),
		);
		const text = files.map((file) => readFileSync(file, "utf8")).join("\n");
		for (const value of [
			"lin_api_SECRET",
			"MP-1",
			"app/2026-11-12-a",
			"abc1234",
		]) {
			expect(text).not.toContain(value);
		}
		expect(
			liveLeases(dir)
				.map((l) => l.command)
				.sort(),
		).toEqual(["claim", "config teams", "init", "order close"]);
		for (const file of files) {
			expect((statSync(file).mode & 0o777).toString(8)).toBe("600");
		}
	});

	test("a reading command takes no lease and passes the marker", () => {
		const dir = tttDir();
		writeFileSync(path.join(dir, "migration.toon"), "to: linear\n");
		enterCommand(dir, "show", ["MP-1"]);
		expect(existsSync(leasesDir(dir))).toBe(false);
	});

	test("no .ttt yet: no lease and no directory made for one", () => {
		const dir = path.join(
			mkdtempSync(path.join(tmpdir(), "ttt-entry-")),
			".ttt",
		);
		enterCommand(dir, "init", []);
		expect(existsSync(dir)).toBe(false);
	});
});

describe("liveLeases", () => {
	test("a lease of a process gone from this host is removed; others count", () => {
		const dir = tttDir();
		mkdirSync(leasesDir(dir));
		const lease = (name: string, pid: number, host: string) =>
			writeFileSync(
				path.join(leasesDir(dir), `${name}.toon`),
				encode({
					pid,
					host,
					command: name,
					started_at: "2026-11-30T00:00:00Z",
				}),
			);
		lease("dead", spawnSync("true").pid as number, hostname());
		lease("live", process.pid, hostname());
		lease("elsewhere", 1, "another-host");
		expect(
			liveLeases(dir)
				.map((l) => l.command)
				.sort(),
		).toEqual(["elsewhere", "live"]);
		expect(readdirSync(leasesDir(dir)).sort()).toEqual([
			"elsewhere.toon",
			"live.toon",
		]);
	});
});
