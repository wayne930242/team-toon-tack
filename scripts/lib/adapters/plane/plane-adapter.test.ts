import { expect, test } from "bun:test";
import {
	ENG,
	eng,
	item,
	planeItem,
	planeStates,
	QA,
	qa,
	uuid,
} from "../../../test-support/plane-workspace.js";
import { PlaneAdapter } from "../plane-adapter.js";
import { wireId } from "./ids.js";
import { PlaneTransport } from "./transport.js";

const config = {
	teams: {
		eng: { id: ENG, name: "Engineering" },
		qa: { id: QA, name: "Quality" },
	},
	users: {},
};

test("all Plane composite-id boundaries refuse invalid components before API I/O", async () => {
	const transport = new PlaneTransport(
		() => "test-key",
		async () => {
			throw new Error("unexpected API call");
		},
		async () => undefined,
	);
	const adapter = new PlaneAdapter("test", config, transport);
	const good = wireId(ENG, item(42));
	for (const bad of [
		ENG,
		`${ENG}:../unrelated`,
		`bad:${item(42)}`,
		`${good}:extra`,
	]) {
		await expect(adapter.getIssue(bad)).rejects.toMatchObject({
			errorCode: "not_found",
		});
		expect(() => adapter.childrenComplete(bad)).toThrow("run 'ttt sync <id>'");
		for (const write of [
			adapter.updateIssue(bad, {}),
			adapter.cancelIssue(bad),
			adapter.addComment(bad, "body"),
			adapter.updateIssueStatus(bad, eng(2)),
			adapter.createIssue({ teamId: ENG, title: "New", parentIssueId: bad }),
			adapter.addRelation(bad, "blocks", good),
			adapter.addRelation(good, "related", bad),
		]) {
			await expect(write).resolves.toMatchObject({
				success: false,
				errorCode: "not_found",
			});
		}
	}
});

test("Plane verifies same-group status translation, and cold cancel uses its item's project", async () => {
	const writes: Record<string, unknown>[] = [];
	const transport = new PlaneTransport(
		() => "test-key",
		async (input, init) => {
			const url = new URL(String(input));
			const project = url.pathname.includes(ENG) ? ENG : QA;
			if (url.pathname.endsWith("/states/")) {
				const states = planeStates(project);
				if (project === QA) states[2].group = "cancelled";
				return Response.json({ data: states, has_more: false });
			}
			if (url.pathname.endsWith("/labels/"))
				return Response.json({
					data: [
						{ id: project === ENG ? uuid(6) : uuid(800), name: "Ship it" },
					],
					has_more: false,
				});
			writes.push(JSON.parse(String(init?.body)));
			return new Response(null, { status: 204 });
		},
	);
	const adapter = new PlaneAdapter("test", config, transport);
	const foreign = wireId(QA, item(7));
	await expect(
		adapter.updateIssueStatus(foreign, eng(2)),
	).resolves.toMatchObject({ success: false, errorCode: "refused" });
	expect(writes).toEqual([]);
	await expect(
		adapter.updateIssue(foreign, { statusId: eng(4), labelIds: [uuid(6)] }),
	).resolves.toEqual({ success: true });
	await expect(adapter.cancelIssue(foreign)).resolves.toEqual({
		success: true,
	});
	expect(writes).toEqual([
		{ state_id: qa(4), label_ids: [uuid(800)] },
		{ state_id: qa(2) },
	]);
});

test("Plane searchIssue never serves pre-write state as a getIssue detail", async () => {
	let stage = 1;
	const transport = new PlaneTransport(
		() => "test-key",
		async (input, init) => {
			const url = new URL(String(input));
			if (init?.method === "PATCH") {
				stage = 2;
				return new Response(null, { status: 204 });
			}
			if (url.pathname.endsWith("/states/"))
				return Response.json({ data: planeStates(ENG), has_more: false });
			if (url.pathname.endsWith("/comments/"))
				return Response.json({ data: [], has_more: false });
			return Response.json(
				planeItem(1, { state_id: eng(stage), state: planeStates(ENG)[stage] }),
			);
		},
	);
	const adapter = new PlaneAdapter("test", config, transport);
	const pre = await adapter.searchIssue(" eng-1 ");
	expect(pre?.status).toBe("Todo");
	await expect(
		adapter.updateIssueStatus(wireId(ENG, item(1)), eng(2)),
	).resolves.toEqual({ success: true });
	await expect(adapter.getIssue(wireId(ENG, item(1)))).resolves.toMatchObject({
		status: "In Progress",
		statusType: "started",
	});
});
