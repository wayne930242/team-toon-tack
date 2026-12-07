/**
 * Opt-in end-to-end test against a real Plane workspace. Skipped unless
 * TTT_PLANE_E2E=1. It writes to Plane: it creates one work item in the
 * project, claims it, and posts one handoff comment. Use an empty project
 * made for testing; the work item is left there for inspection.
 *
 * Load PLANE_API_KEY into the environment using your secret manager, then run:
 *   TTT_PLANE_E2E=1 TTT_PLANE_E2E_WORKSPACE=lab TTT_PLANE_E2E_PROJECT=TEST \
 *     bun test scripts/plane-live.test.ts
 * The project value must be its Plane identifier, not its display name.
 */
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { UUID } from "./lib/plane/http.js";

const enabled = process.env.TTT_PLANE_E2E === "1";
const key = process.env.PLANE_API_KEY ?? "";
const workspace = process.env.TTT_PLANE_E2E_WORKSPACE ?? "";
const project = process.env.TTT_PLANE_E2E_PROJECT ?? "";
const baseUrl = "https://api.plane.so";
const CLI = path.join(import.meta.dir, "../bin/cli.ts");

async function plane(method: string, route: string, body?: unknown) {
	const response = await fetch(
		`${baseUrl}/api/v1/workspaces/${workspace}/${route}`,
		{
			method,
			headers: {
				"X-API-Key": key,
				...(body ? { "Content-Type": "application/json" } : {}),
			},
			body: body ? JSON.stringify(body) : undefined,
			redirect: "error",
			signal: AbortSignal.timeout(30_000),
		},
	);
	if (!response.ok)
		throw new Error(`Plane ${method} failed (HTTP ${response.status}).`);
	return (await response.json()) as Record<string, unknown>;
}

async function sh(cwd: string, cmd: string[], env: Record<string, string>) {
	const child = Bun.spawn(cmd, {
		cwd,
		env,
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
	});
	const [stdout, stderr, code] = await Promise.all([
		new Response(child.stdout).text(),
		new Response(child.stderr).text(),
		child.exited,
	]);
	// Assertion failures must not print a credential as actual or expected.
	if (key && (stdout + stderr).includes(key))
		throw new Error(
			"A subprocess emitted credential material; output withheld.",
		);
	return { code, stdout, stderr };
}

test.skipIf(!enabled)(
	"live Plane: init, show, claim, dry-run handoff, one approved post, replay",
	async () => {
		if (
			!key ||
			!/^[a-z\d][a-z\d_-]*$/i.test(workspace) ||
			!/^[a-z\d][a-z\d_]*$/i.test(project)
		)
			throw new Error(
				"Set PLANE_API_KEY and valid TTT_PLANE_E2E_WORKSPACE and TTT_PLANE_E2E_PROJECT values.",
			);
		const root = mkdtempSync(path.join(tmpdir(), "ttt-plane-live-"));
		try {
			const cwd = path.join(root, "work");
			mkdirSync(cwd);
			const env = {
				HOME: root,
				PATH: process.env.PATH ?? "",
				NO_COLOR: "1",
				GIT_CONFIG_GLOBAL: "/dev/null",
				GIT_CONFIG_NOSYSTEM: "1",
			};
			const ttt = (args: string[]) =>
				sh(cwd, [process.execPath, CLI, ...args], {
					...env,
					PLANE_API_KEY: key,
				});
			const git = async (args: string[]) => {
				const r = await sh(cwd, ["git", ...args], env);
				expect(r.code, r.stderr).toBe(0);
				return r.stdout.trim();
			};

			// A Git checkout with an origin, so handoff can verify the head.
			const origin = path.join(root, "origin.git");
			await git(["init", "--quiet", "--bare", origin]);
			await git(["init", "--quiet", "-b", "e2e-demo"]);
			await git([
				"-c",
				"user.name=ttt e2e",
				"-c",
				"user.email=e2e@example.invalid",
				"-c",
				"commit.gpgsign=false",
				"commit",
				"--quiet",
				"--allow-empty",
				"-m",
				"e2e fixture",
			]);
			await git(["remote", "add", "origin", origin]);
			await git(["push", "--quiet", "origin", "e2e-demo"]);
			const head = await git(["rev-parse", "HEAD"]);

			const init = await ttt([
				"init",
				"--source",
				"plane",
				"--workspace",
				workspace,
				"--project",
				project,
				"--base-url",
				baseUrl,
				"-y",
			]);
			expect(init.code, init.stderr).toBe(0);

			// The project's own identifier, as Plane numbers its work items.
			const projects = (await plane("GET", "projects/")) as {
				results?: { id: string; identifier: string; name: string }[];
			};
			const matches = projects.results?.filter((p) => p.identifier === project);
			const target = matches?.[0];
			if (matches?.length !== 1 || !target || !UUID.test(target.id))
				throw new Error(
					"Expected exactly one Plane project with the requested identifier.",
				);
			const projectId = target.id;
			const created = await plane("POST", `projects/${projectId}/work-items/`, {
				name: `ttt live e2e ${new Date().toISOString()}`,
				description_html: "<p>Created by scripts/plane-live.test.ts.</p>",
			});
			if (
				typeof created.id !== "string" ||
				!UUID.test(created.id) ||
				typeof created.sequence_id !== "number" ||
				!Number.isSafeInteger(created.sequence_id) ||
				created.sequence_id < 1
			)
				throw new Error(
					"Plane did not return a valid work item ID; check the test project before rerunning.",
				);
			const ticket = `${target.identifier}-${created.sequence_id}`;
			const itemPath = `projects/${projectId}/work-items/${created.id}/`;
			const comments = async () =>
				((await plane("GET", `${itemPath}comments/`)).results as unknown[])
					.length;

			const shown = await ttt(["show", ticket, "--remote", "--toon"]);
			expect(shown.code, shown.stderr).toBe(0);
			expect(shown.stdout).toContain(`id: ${ticket}`);

			const synced = await ttt(["sync"]);
			expect(synced.code, synced.stderr).toBe(0);
			const claimed = await ttt(["claim", ticket]);
			expect(claimed.code, claimed.stderr).toBe(0);
			const item = await plane("GET", itemPath);
			expect((item.assignees as unknown[]).length).toBe(1);
			const assigned = await ttt(["show", ticket, "--remote", "--toon"]);
			expect(assigned.code, assigned.stderr).toBe(0);
			expect(assigned.stdout).toContain("status: In Progress");

			const handoff = [
				"handoff",
				ticket,
				"--branch",
				"e2e-demo",
				"--head",
				head,
				"--next",
				"Verify the Plane handoff readback.",
			];
			const preview = await ttt([...handoff, "--dry-run"]);
			expect(preview.code, preview.stderr).toBe(0);
			expect(await comments()).toBe(0);
			const digest = preview.stdout.match(/^digest: (\S+)$/m)?.[1] ?? "";
			// The summary line, not the quoted `at:` inside the TOON block.
			const at = preview.stdout.match(/^at: ([^"\s]+)$/m)?.[1] ?? "";
			expect(digest && at).toBeTruthy();

			const posted = await ttt([...handoff, "--digest", digest, "--at", at]);
			expect(posted.code, posted.stderr).toBe(0);
			expect(await comments()).toBe(1);
			const replay = await ttt([...handoff, "--digest", digest, "--at", at]);
			expect(replay.code, replay.stderr).toBe(0);
			expect(replay.stdout + replay.stderr).toContain("posted already");
			expect(await comments()).toBe(1);

			const readback = await ttt(["show", ticket, "--remote", "--toon"]);
			expect(readback.code, readback.stderr).toBe(0);
			expect(readback.stdout).toContain(`head: ${head}`);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	},
	180_000,
);
