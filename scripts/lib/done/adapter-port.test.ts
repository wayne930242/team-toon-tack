import { expect, test } from "bun:test";
import {
	ENG,
	eng,
	makePlaneWorkspace,
	planeItem,
	planeTask,
	QA,
	qa,
	readToon,
	runPlane,
} from "../../test-support/plane-workspace.js";
import type { CompletionMode } from "../../utils.js";

test("completion port preserves each Linear mode, strict failure ordering and per-mode reruns on Plane", async () => {
	const parent = planeItem(7, {
		project_id: QA,
		identifier: "QA-7",
		state_id: qa(1),
	});
	const child = planeItem(1, {
		state_id: eng(2),
		parent_id: parent.id,
		parent: { id: parent.id, sequence_id: 7 },
	});
	const cases: {
		mode: CompletionMode;
		fallback?: boolean;
		failDone?: boolean;
		testing?: boolean;
		writes: string[];
		rerun: number;
	}[] = [
		{ mode: "simple", writes: [eng(4), qa(4)], rerun: 0 },
		{ mode: "strict_review", writes: [eng(3), qa(3)], rerun: 0 },
		{ mode: "upstream_not_strict", writes: [eng(4), qa(3)], rerun: 0 },
		{ mode: "upstream_strict", writes: [eng(4), qa(3)], rerun: 0 },
		{
			mode: "upstream_strict",
			fallback: true,
			writes: [eng(4), eng(3)],
			rerun: 3,
		},
		{
			mode: "upstream_strict",
			failDone: true,
			fallback: true,
			writes: [eng(4), eng(3)],
			rerun: 3,
		},
	];
	for (const c of cases) {
		const ws = makePlaneWorkspace({
			rows: [child, parent],
			cache: [planeTask(child, { parentIssueId: "QA-7" })],
			local: {
				completion_mode: c.mode,
				qa_pm_teams: [{ team: "qa", testing_status: "In Review" }],
				dev_testing_status: "In Review",
			},
		});
		const done = await runPlane(ws, ["done", "ENG-1"], {
			...(c.fallback ? { MOCK_PLANE_RELATION: "member" } : {}),
			...(c.failDone ? { MOCK_PLANE_FAIL_PATCH: eng(4) } : {}),
		});
		expect(done.exitCode, `${JSON.stringify(c)}\n${done.stderr}`).toBe(0);
		expect(
			done.requests
				.filter(({ method }) => method === "PATCH")
				.map(({ body }) => body?.state_id),
		).toEqual(c.writes);
		expect(readToon(ws).tasks[0].localStatus).toBe(
			c.mode === "strict_review" || c.fallback ? "in-review" : "completed",
		);
		const rerun = await runPlane(ws, ["done", "ENG-1"]);
		expect(rerun.exitCode, rerun.stderr).toBe(c.rerun);
		expect(rerun.requests.some(({ method }) => method === "PATCH")).toBe(false);
	}
	const qaChild = planeItem(2, {
		identifier: "QA-2",
		project_id: QA,
		state_id: qa(2),
	});
	const ws = makePlaneWorkspace({
		rows: [qaChild],
		local: { team: "qa", completion_mode: "simple" },
	});
	const done = await runPlane(ws, ["done", "QA-2"]);
	expect(done.exitCode, done.stderr).toBe(0);
	expect(done.requests[0].path).toContain(`/projects/${QA}/states/`);
	expect(done.requests[0].path).not.toContain(ENG);
	expect(done.requests.find(({ method }) => method === "PATCH")?.body).toEqual({
		state_id: qa(4),
	});
});
