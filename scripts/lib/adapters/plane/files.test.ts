import { expect, test } from "bun:test";
import {
	makePlaneWorkspace,
	planeItem,
	readToon,
	runPlane,
	uuid,
} from "../../../test-support/plane-workspace.js";

test("Plane lists files past the download limits and never resolves external images", async () => {
	const rows = Array.from({ length: 11 }, (_, n) =>
		planeItem(n + 1, {
			description_html:
				'<img src="https://external.test/img.png?q=inert"><img src="https://external.test/img.png?q=another">',
		}),
	);
	const workspace = makePlaneWorkspace({
		rows,
		configure(state) {
			for (const [i, row] of rows.entries())
				state.attachments[row.id] = Array.from({ length: 22 }, (_, n) => ({
					id: uuid(800 + i * 30 + n),
					name: "file.png",
				}));
		},
	});
	const run = await runPlane(workspace, ["sync"]);
	expect(run.exitCode, run.stderr).toBe(0);
	expect(
		run.requests.filter(({ method }) => method === "STORAGE"),
	).toHaveLength(200);
	expect(
		run.requests.some(({ origin }) => origin === "https://external.test"),
	).toBe(false);
	expect(run.stderr).toContain("Plane file download limit reached");
	for (const task of readToon(workspace).tasks) {
		expect(task.attachments).toHaveLength(23);
		const linked = task.attachments?.filter(
			({ url }) => url === "https://external.test/img.png",
		);
		expect(linked).toHaveLength(1);
		expect(linked?.[0].localPath).toBeUndefined();
		expect(
			task.attachments?.filter(({ localPath }) => !!localPath).length,
		).toBeLessThanOrEqual(20);
	}
});
