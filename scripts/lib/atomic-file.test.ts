import { test } from "bun:test";
import assert from "node:assert/strict";
import {
	chmodSync,
	mkdtempSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { writeFileAtomic } from "./atomic-file.js";

const modeOf = (file: string) => statSync(file).mode & 0o777;

test("writeFileAtomic keeps an existing file's mode, 0600 included (A-F012)", async () => {
	const dir = mkdtempSync(path.join(tmpdir(), "ttt-atomic-"));
	const secret = path.join(dir, "config.toon");
	writeFileSync(secret, "old");
	chmodSync(secret, 0o600);
	await writeFileAtomic(secret, "new");
	assert.equal(readFileSync(secret, "utf8"), "new");
	assert.equal(modeOf(secret), 0o600);

	const shared = path.join(dir, "cycle.toon");
	writeFileSync(shared, "old");
	chmodSync(shared, 0o640);
	await writeFileAtomic(shared, "new");
	assert.equal(modeOf(shared), 0o640);
});

test("writeFileAtomic creates a new file with the mode asked for (A-F012)", async () => {
	const dir = mkdtempSync(path.join(tmpdir(), "ttt-atomic-"));
	const file = path.join(dir, "local.toon");
	await writeFileAtomic(file, "x", { newFileMode: 0o600 });
	assert.equal(modeOf(file), 0o600);
});
