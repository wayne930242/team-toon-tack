import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	applyLocalStatus,
	findTransition,
	LOCAL_STATUS_EVENTS,
	LOCAL_STATUSES,
	type LocalStatus,
	LocalStatusError,
	renderLocalStatusChart,
	resolvePull,
	stepLocalStatus,
	TRANSITIONS,
} from "./local-status.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const scriptsDir = path.join(here, "..");
const chartPath = path.join(
	scriptsDir,
	"..",
	"docs",
	"state-models",
	"ticket",
	"flow.mmd",
);

for (const t of TRANSITIONS) {
	const named = t.to === "*" ? "blocked" : t.to;
	test(`${t.event} takes ${t.from} to ${t.to === "*" ? "the named status" : t.to}`, () => {
		const task = { id: "MP-1", localStatus: t.from };
		expect(applyLocalStatus(task, t.event, named)).toBe(named);
		expect(task.localStatus).toBe(named);
	});
}

test("an unregistered event changes nothing and throws", () => {
	for (const from of LOCAL_STATUSES) {
		for (const event of LOCAL_STATUS_EVENTS) {
			if (findTransition(from, event)) continue;
			const task = { id: "MP-1", localStatus: from };
			expect(() => applyLocalStatus(task, event, "completed")).toThrow(
				LocalStatusError,
			);
			expect(task.localStatus).toBe(from);
		}
	}
});

test("set and pull need a status to name", () => {
	const task = { id: "MP-1", localStatus: "pending" as LocalStatus };
	expect(() => applyLocalStatus(task, "set")).toThrow(LocalStatusError);
	expect(task.localStatus).toBe("pending");
});

test("steps walk the table: +2 from pending is completed, -2 from blocked is in-progress", () => {
	expect(stepLocalStatus("pending", 2)).toBe("completed");
	expect(stepLocalStatus("blocked", -2)).toBe("in-progress");
	expect(stepLocalStatus("blocked", 1)).toBe("blocked");
	expect(stepLocalStatus("pending", -1)).toBe("pending");
});

test("a step from in-review goes forward to completed and back to in-progress", () => {
	expect(stepLocalStatus("in-review", 1)).toBe("completed");
	expect(stepLocalStatus("in-review", -1)).toBe("in-progress");
});

test("flow.mmd is the chart of the table", () => {
	expect(readFileSync(chartPath, "utf8")).toBe(renderLocalStatusChart());
});

function sources(dir: string): string[] {
	return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) return sources(full);
		return /\.ts$/.test(entry.name) && !/\.(test|cases)\.ts$/.test(entry.name)
			? [full]
			: [];
	});
}

test("only lib/local-status.ts writes localStatus", () => {
	const writes = sources(scriptsDir).flatMap((file) => {
		const relative = path.relative(scriptsDir, file).split(path.sep).join("/");
		if (relative === "lib/local-status.ts") return [];
		if (relative.startsWith("test-support/")) return [];
		return readFileSync(file, "utf8")
			.split("\n")
			.flatMap((line, index) =>
				/\blocalStatus\s*=(?!=)/.test(line)
					? [`${relative}:${index + 1}: ${line.trim()}`]
					: [],
			);
	});
	expect(writes).toEqual([]);
});

const transitions = {
	todo: "Todo",
	in_progress: "In Progress",
	done: "Done",
	testing: "In Review",
};

test("pull in remote mode: the source status wins", () => {
	expect(
		resolvePull("in-progress", "Todo", transitions, undefined, {
			mode: "remote",
			seenStatus: "Todo",
		}),
	).toBe("pending");
	expect(
		resolvePull("pending", "In Review", transitions, undefined, {
			mode: "remote",
		}),
	).toBe("in-review");
});

test("pull in local mode: an unpushed local status wins until the source moves", () => {
	const local = { mode: "local" as const, seenStatus: "In Progress" };
	expect(
		resolvePull("in-review", "In Progress", transitions, undefined, local),
	).toBe("in-review");
	expect(
		resolvePull("completed", "In Progress", transitions, undefined, local),
	).toBe("completed");
	// Someone moved it at the source since this cache saw it
	expect(resolvePull("in-review", "Todo", transitions, undefined, local)).toBe(
		"pending",
	);
	expect(resolvePull(undefined, "Done", transitions, undefined, local)).toBe(
		"completed",
	);
});
