import { test } from "bun:test";
import assert from "node:assert/strict";
import { reviewPushed } from "./push.js";

test("reviewPushed: only a valid timestamp records a pushed review (A-F008)", () => {
	assert.equal(
		reviewPushed({ reviewPushedAt: "2026-11-29T12:00:00.000Z" }),
		true,
	);
	for (const at of [undefined, null, "", "not a time"]) {
		assert.equal(
			reviewPushed({ reviewPushedAt: at as unknown as string }),
			false,
			String(at),
		);
	}
});
