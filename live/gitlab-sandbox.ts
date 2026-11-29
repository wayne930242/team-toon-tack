/**
 * Throwaway GitLab projects for the GitLab live check: private, named
 * <login>/ttt-live-<slice>-<yyyymmddHHMM> in the token owner's namespace,
 * seeded with glab (the harness may create labels; ttt never does), and
 * deleted in a finally, permanently where GitLab only marks a project for
 * deletion. The delete refuses any path outside <login>/ttt-live-.
 *
 * glab holds the login: GITLAB_TOKEN in the environment, or 'glab auth
 * login'. GITLAB_HOST picks a self-managed host (default gitlab.com).
 *
 *   bun live/gitlab-sandbox.ts --sweep   # delete ttt-live-* projects older than a day
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const GITLAB_HOST = process.env.GITLAB_HOST || "gitlab.com";

export interface GlabResult {
	status: number | null;
	stdout: string;
	stderr: string;
}

/** Run glab; `input` goes to stdin. Never prints a token: glab holds it. */
export function glab(args: string[], input?: string): GlabResult {
	const run = spawnSync("glab", args, { input, encoding: "utf8" });
	return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

/** `glab api` with a JSON body; the decoded answer, or a throw. */
export function api(method: string, endpoint: string, body?: unknown): unknown {
	const args = ["api", "--hostname", GITLAB_HOST, "-X", method, endpoint];
	if (body !== undefined) {
		args.push("-H", "Content-Type: application/json", "--input", "-");
	}
	const run = glab(args, body === undefined ? undefined : JSON.stringify(body));
	if (run.status !== 0) {
		throw new Error(
			`glab api -X ${method} ${endpoint} failed: ${run.stderr.trim()}`,
		);
	}
	return run.stdout.trim() ? JSON.parse(run.stdout) : null;
}

/** The token owner's username. */
export function owner(): string {
	return (api("GET", "user") as { username: string }).username;
}

const encode = (project: string) => encodeURIComponent(project);

function stamp(date = new Date()): string {
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}${pad(date.getHours())}${pad(date.getMinutes())}`;
}

export interface Sandbox {
	id: number;
	/** <login>/ttt-live-<slice>-<stamp> */
	path: string;
}

/** A new private sandbox project for `slice`, with a README on main. */
export function createSandbox(slice: string): Sandbox {
	const name = `ttt-live-${slice}-${stamp()}`;
	const project = api("POST", "projects", {
		name,
		path: name,
		visibility: "private",
		initialize_with_readme: true,
		description: "ttt live check sandbox; deleted when the check ends",
	}) as { id: number; path_with_namespace: string };
	return { id: project.id, path: project.path_with_namespace };
}

/**
 * Delete a sandbox, permanently; any project outside <login>/ttt-live- is
 * refused.
 */
export function deleteSandbox(sandbox: Sandbox, login = owner()): void {
	const prefix = `${login}/ttt-live-`;
	if (
		!sandbox.path.startsWith(prefix) ||
		sandbox.path.slice(prefix.length).includes("/")
	) {
		throw new Error(
			`Refusing to delete ${sandbox.path}: not a ${prefix}* sandbox.`,
		);
	}
	api("DELETE", `projects/${sandbox.id}`);
	// Where GitLab keeps a deleted project for a while, remove it for good
	const left = glab([
		"api",
		"--hostname",
		GITLAB_HOST,
		`projects/${sandbox.id}`,
	]);
	if (left.status === 0) {
		api(
			"DELETE",
			`projects/${sandbox.id}?permanently_remove=true&full_path=${encode(sandbox.path)}`,
		);
	}
}

interface ProjectRow {
	id: number;
	path_with_namespace: string;
	created_at: string;
	marked_for_deletion_on?: string | null;
	marked_for_deletion_at?: string | null;
}

/** The owner's ttt-live-* projects still on GitLab, not marked for deletion. */
export function liveProjects(login = owner()): ProjectRow[] {
	const rows = api(
		"GET",
		"projects?owned=true&search=ttt-live-&per_page=100",
	) as ProjectRow[];
	return rows.filter(
		(row) =>
			row.path_with_namespace.startsWith(`${login}/ttt-live-`) &&
			!row.marked_for_deletion_on &&
			!row.marked_for_deletion_at,
	);
}

/** Delete ttt-live-* projects older than one day. */
export function sweep(): string[] {
	const login = owner();
	const cutoff = Date.now() - 24 * 60 * 60 * 1000;
	const old = liveProjects(login).filter(
		(row) => Date.parse(row.created_at) < cutoff,
	);
	for (const row of old) {
		deleteSandbox({ id: row.id, path: row.path_with_namespace }, login);
	}
	return old.map((row) => row.path_with_namespace);
}

const isMain =
	!!process.argv[1] &&
	path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain && process.argv.includes("--sweep")) {
	const deleted = sweep();
	console.log(
		deleted.length > 0
			? `Deleted: ${deleted.join(", ")}`
			: "No ttt-live-* project older than a day.",
	);
}
