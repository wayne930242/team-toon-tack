/**
 * The gh transport decodes gh's output once, whole: a multibyte character
 * split across two pipe chunks (outputs past 64 KB, such as a page of 100
 * CJK issues) stays intact instead of becoming U+FFFD (rv1-F001).
 */
import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { GhCliTransport } from "./transport.js";

const originalPath = process.env.PATH;
const dirs: string[] = [];
afterEach(() => {
	process.env.PATH = originalPath;
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

/**
 * A gh on PATH that answers every call with `body` after `gh api --include`
 * headers (none when `body` is null), and `stderr`.
 */
function fakeGh(body: string | null, stderr = ""): void {
	const dir = mkdtempSync(path.join(tmpdir(), "ttt-gh-utf8-"));
	dirs.push(dir);
	writeFileSync(path.join(dir, "body"), body ?? "");
	writeFileSync(path.join(dir, "err"), stderr);
	writeFileSync(
		path.join(dir, "gh"),
		`#!/bin/sh\n${body === null ? "" : "printf 'HTTP/2.0 200 OK\\r\\nContent-Type: application/json\\r\\n\\r\\n'\n"}cat "${dir}/body"\ncat "${dir}/err" >&2\n${body === null ? "exit 1\n" : ""}`,
	);
	chmodSync(path.join(dir, "gh"), 0o755);
	process.env.PATH = `${dir}${path.delimiter}${originalPath ?? ""}`;
}

test("a CJK answer past 64 KB is decoded intact", async () => {
	// One ASCII lead keeps the 3-byte characters off the chunk boundaries
	const titles = Array.from(
		{ length: 100 },
		(_, i) => `x${"訪客在頁面按建立不再被導去登入".repeat(60)}${i}`,
	);
	const body = JSON.stringify(titles.map((title) => ({ title })));
	expect(Buffer.byteLength(body)).toBeGreaterThan(200_000);
	fakeGh(body);
	const response = await new GhCliTransport("github.com").request(
		"GET",
		"repos/o/r/issues",
	);
	expect(response.status).toBe(200);
	const read = (response.body as { title: string }[]).map((i) => i.title);
	expect(read.join("").includes("�")).toBe(false);
	expect(read).toEqual(titles);
});

test("a gh failure whose stderr runs past 64 KB is reported intact", async () => {
	const err = `x${"連線失敗".repeat(30_000)}`;
	fakeGh(null, err);
	const failed = new GhCliTransport("github.com").request("GET", "user");
	await expect(failed).rejects.toThrow(`gh api failed (exit 1): ${err}`);
});
