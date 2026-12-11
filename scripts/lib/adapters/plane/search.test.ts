import { expect, spyOn, test } from "bun:test";
import {
	ENG,
	ME,
	planeItem,
	planeStates,
	uuid,
} from "../../../test-support/plane-workspace.js";
import { PlaneAdapter } from "../plane-adapter.js";
import { searchPlaneText } from "./search.js";
import { PlaneTransport } from "./transport.js";

test("Plane offset search honors scan and result caps after substring filters", async () => {
	const calls: URL[] = [];
	const transport = new PlaneTransport(
		() => "test-key",
		async (input) => {
			const url = new URL(String(input));
			calls.push(url);
			if (url.pathname.endsWith("/members/"))
				return Response.json({
					data: [
						{
							id: uuid(50),
							member_id: ME,
							member: { email: "me@example.test", display_name: "Member" },
						},
					],
					has_more: false,
				});
			return Response.json({
				data: Array.from({ length: 200 }, (_, i) =>
					planeItem(i + Number(url.searchParams.get("offset")), {
						description_html:
							i === 0 ? "<p>no match</p>" : "<p>some Redirect &amp; Loop</p>",
						state: planeStates(ENG)[1],
						labels: [{ id: uuid(6), name: "Ship It" }],
					}),
				),
				next: Number(url.searchParams.get("offset")) + 200,
			});
		},
	);
	const warn = spyOn(console, "warn").mockImplementation(() => undefined);
	try {
		const adapter = new PlaneAdapter(
			"test",
			{ teams: { eng: { id: ENG, name: "Eng" } }, users: {} },
			transport,
		);
		const results = await searchPlaneText(
			{
				teamIds: [ENG],
				term: "redirect & loop",
				assignee: { kind: "match", needle: "mem" },
				creator: { emails: ["me@example.test"] },
				label: "HIP",
				status: "OD",
			},
			adapter,
		);
		expect(results).toHaveLength(500);
		expect(results[0].id).toBe("ENG-1");
		expect(calls).toHaveLength(11);
		expect(calls.slice(1).map((url) => url.searchParams.get("offset"))).toEqual(
			Array.from({ length: 10 }, (_, i) => String(i * 200)),
		);
		expect(warn).toHaveBeenCalledWith(
			expect.stringContaining("Searched the 2000"),
		);
	} finally {
		warn.mockRestore();
	}
});
