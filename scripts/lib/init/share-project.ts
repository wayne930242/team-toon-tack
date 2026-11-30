import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { confirm, input, select } from "@inquirer/prompts";
import type { LocalConfig } from "../../utils.js";
import { writeFileAtomic } from "../atomic-file.js";
import {
	type ProjectSettings,
	targetDescription,
	targetPin,
} from "../project-settings.js";
import type { InitOptions } from "./types.js";

/** Never remove ignore rules for sibling projects. Only this directory is reopened, then every child is ignored by default. */
export async function projectIgnore(base: string, share: boolean) {
	const parent = path.dirname(base),
		name = path.basename(base);
	// Do not rewrite an unrelated parent .gitignore for an explicitly external --dir.
	if (name !== ".ttt" && !insideGit(parent)) {
		if (share)
			throw new Error(
				"Sharing needs a .ttt directory or a configuration directory inside a Git checkout.",
			);
		return;
	}
	if (!/^[A-Za-z0-9_.-]+$/.test(name))
		throw new Error("Unsupported configuration directory name for .gitignore.");
	const file = path.join(parent, ".gitignore");
	let before = "";
	try {
		const st = await fs.lstat(file);
		if (!st.isFile()) throw new Error("Refusing a non-regular .gitignore.");
		before = await fs.readFile(file, "utf8");
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
	}
	const header = `# ttt: ${name} project settings`,
		end = "# end ttt settings";
	const lines = before.split(/\r?\n/);
	const start = lines.indexOf(header);
	if (start >= 0) {
		const last = lines.indexOf(end, start + 1);
		if (last < 0) throw new Error("Incomplete ttt block in .gitignore.");
		lines.splice(start, last - start + 1);
	}
	while (lines.at(-1) === "") lines.pop();
	lines.push(
		header,
		`!/${name}/`,
		`/${name}/*`,
		...(share ? [`!/${name}/project.toon`] : []),
		".env",
		end,
		"",
	);
	const text = lines.join("\n");
	if (text !== before) await writeFileAtomic(file, text);
}
function insideGit(cwd: string) {
	try {
		return (
			execFileSync("git", ["rev-parse", "--is-inside-work-tree"], {
				cwd,
				encoding: "utf8",
				stdio: ["ignore", "pipe", "ignore"],
			}).trim() === "true"
		);
	} catch {
		return false;
	}
}
function knownPrivate(cwd: string) {
	try {
		const origin = execFileSync("git", ["remote", "get-url", "origin"], {
			cwd,
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim();
		const m =
			/^(?:https:\/\/|git@)(github\.com|gitlab\.com)[:/]([\w./-]+?)(?:\.git)?$/.exec(
				origin,
			);
		if (!m) return false;
		const [cli, args] =
			m[1] === "github.com"
				? ([
						"gh",
						[
							"repo",
							"view",
							`${m[1]}/${m[2]}`,
							"--json",
							"visibility",
							"--jq",
							".visibility",
						],
					] as const)
				: ([
						"glab",
						[
							"api",
							"--hostname",
							"gitlab.com",
							`projects/${encodeURIComponent(m[2])}`,
							"--jq",
							".visibility",
						],
					] as const);
		return (
			execFileSync(cli, args, {
				cwd,
				timeout: 3000,
				stdio: ["ignore", "pipe", "ignore"],
				encoding: "utf8",
				env: {
					...process.env,
					GH_PROMPT_DISABLED: "1",
					GIT_TERMINAL_PROMPT: "0",
				},
			})
				.trim()
				.toLowerCase() === "private"
		);
	} catch {
		return false;
	}
}
export async function decideShare(
	options: InitOptions,
	source: string,
	root: string,
	previous?: boolean,
) {
	const warn =
		(source === "linear" || source === "trello") &&
		(options.shareProject === true ||
			(options.interactive &&
				options.shareProject === undefined &&
				previous === undefined)) &&
		!knownPrivate(root);
	if (warn)
		console.error(
			"Privacy: this repository is public or its visibility is unknown. Committing project.toon can make your Linear team or Trello board IDs public.",
		);
	return (
		options.shareProject ??
		previous ??
		(options.interactive
			? await confirm({
					message:
						"Make .ttt/project.toon available to commit? (Recommended; personal settings stay in your home directory.)",
					default: true,
				})
			: false)
	);
}
/** Personal setup consumes a checked project snapshot, not unconfirmed CLI overrides. */
export async function personalOptions(
	o: InitOptions,
	p: ProjectSettings,
	prior?: LocalConfig,
): Promise<InitOptions> {
	const target = targetDescription(p);
	if (o.source && o.source !== p.source.type)
		throw new Error("Requested source differs from project.toon.");
	if (o.createLabels || o.inProgressLabel || o.inReviewLabel || o.canceledLabel)
		throw new Error("Personal init cannot change project label mappings.");
	const f = p.source.github ?? p.source.gitlab;
	const host = f?.host;
	const repo = p.source.github?.repo,
		project = p.source.gitlab?.project;
	const changed =
		prior?.project_target && prior.project_target !== targetPin(p);
	if (
		f &&
		((o.host !== undefined && o.host !== host) ||
			(!o.interactive &&
				host !== (repo ? "github.com" : "gitlab.com") &&
				o.host !== host))
	)
		throw new Error(
			"Confirm the custom forge with a matching --host before authentication.",
		);
	if (
		(o.repo !== undefined && o.repo !== repo) ||
		(o.project !== undefined && o.project !== project)
	)
		throw new Error(
			"Requested repository or project differs from project.toon.",
		);
	if (
		!o.interactive &&
		changed &&
		(!o.force ||
			(repo
				? o.repo !== repo
				: project
					? o.project !== project
					: p.source.type === "trello"
						? o.teamId !== p.teams[p.team].id
						: o.team !== p.teams[p.team].id))
	)
		throw new Error(
			"Project target changed. Reconfirm with ttt init --force and a matching --repo, --project, --team-id (Trello), or --team.",
		);
	console.error(`Personal credentials will be used for: ${target}`);
	if (
		o.interactive &&
		!(await confirm({
			message: `Use your personal credentials for ${target}?`,
			default: false,
		}))
	)
		throw new Error("Target was not confirmed.");
	const auth =
		f && o.interactive && !o.auth
			? await select<"cli" | "token">({
					message: "Authenticate with:",
					choices: [
						{ name: "Logged-in CLI", value: "cli" },
						{ name: "Token from environment", value: "token" },
					],
				})
			: (o.auth ?? prior?.auth);
	const user =
		f && o.interactive && !o.user
			? (await input({
					message: "Your login (leave blank for the authenticated login):",
				})) || undefined
			: o.user;
	return {
		...o,
		source: p.source.type,
		portable: p,
		host,
		repo,
		project,
		key: f?.key,
		auth,
		tokenEnv: o.tokenEnv ?? (auth === "token" ? prior?.token_env : undefined),
		user,
		team: p.source.type === "local" ? p.teams[p.team].id : undefined,
		teamId: p.source.type === "trello" ? p.teams[p.team].id : undefined,
		teamName: p.teams[p.team].name,
		members: [],
		labels: [],
		statuses: p.statuses
			? Object.values(p.statuses)
					.map((s) => `${s.name}:${s.type}`)
					.join(",")
			: undefined,
		inProgressLabel: f?.labels?.in_progress,
		inReviewLabel: f?.labels?.in_review,
		canceledLabel: p.source.gitlab?.labels?.canceled,
	};
}
