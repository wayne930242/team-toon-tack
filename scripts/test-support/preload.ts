import { afterAll } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * One folder holds everything a `bun test` run writes to the temp directory:
 * a test makes its folders under `tmpdir()` and leaves them, and this removes
 * the whole after the last test, passed or failed. `bun test` fires no
 * process "exit" event, and `--bail` skips `afterAll` too.
 */
const root = mkdtempSync(path.join(tmpdir(), "ttt-test-run-"));
process.env.TMPDIR = root;
afterAll(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));

/** Every CLI subprocess in these fixtures uses a disposable personal root. */
const home = path.join(root, "home");
mkdirSync(home);
process.env.TTT_CONFIG_HOME = home;
