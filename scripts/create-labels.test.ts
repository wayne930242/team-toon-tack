import { test } from "bun:test";
import assert from "node:assert/strict";
import { resolveLabelIds } from "./create.js";
import type { SourceLabel } from "./lib/adapters/types.js";
import { TttError } from "./lib/machine/index.js";
import type { Config } from "./utils.js";

const config = {
	labels: {
		backend_v3: { id: "label-backend", name: "Backend-v3", color: "#eb5757" },
	},
} as unknown as Config;

const remoteLabels: SourceLabel[] = [
	{ id: "label-backend", name: "Backend-v3" },
	{ id: "label-bug", name: "Bug" },
];

test("labels known to config resolve without asking the source", async () => {
	let lookups = 0;

	const ids = await resolveLabelIds(config, "Backend-v3", async () => {
		lookups++;
		return remoteLabels;
	});

	assert.deepEqual(ids, ["label-backend"]);
	assert.equal(lookups, 0);
});

test("a label missing from config is resolved from the source by name", async () => {
	const ids = await resolveLabelIds(
		config,
		"Backend-v3,bug",
		async () => remoteLabels,
	);

	assert.deepEqual(ids, ["label-backend", "label-bug"]);
});

test("labels resolve from the source even when config has no labels at all", async () => {
	const ids = await resolveLabelIds(
		{} as Config,
		"Bug",
		async () => remoteLabels,
	);

	assert.deepEqual(ids, ["label-bug"]);
});

test("F004: a label found nowhere refuses the create, listing what exists", async () => {
	const failure = await resolveLabelIds(
		config,
		"Backend-v3,Nope",
		async () => remoteLabels,
	).then(
		() => undefined,
		(error: unknown) => error,
	);
	assert.ok(failure instanceof TttError, "resolveLabelIds did not throw");
	assert.equal(failure.errorCode, "not_found");
	assert.match(
		failure.message,
		/label "Nope" is not in config or in the source/,
	);
	assert.match(failure.message, /Backend-v3, Bug/);
});

test("F004: a failing source lookup refuses the create with the lookup's code", async () => {
	const down = Object.assign(new Error("socket hang up"), {
		code: "ECONNRESET",
	});
	const failure = await resolveLabelIds(config, "Bug", async () => {
		throw down;
	}).then(
		() => undefined,
		(error: unknown) => error,
	);
	assert.ok(failure instanceof TttError, "resolveLabelIds did not throw");
	assert.equal(failure.errorCode, "network");
	assert.match(failure.message, /label "Bug".*socket hang up/);
});
