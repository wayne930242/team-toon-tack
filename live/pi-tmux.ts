/**
 * The acceptance scenario's machines and the pi sessions it drives. A
 * machine is a folder in the scratch dir with its own HOME, a fresh clone
 * of the sandbox inside that HOME, and a bin dir that puts this checkout's
 * ttt and a logging gh first on PATH. A pi session runs in tmux on a socket
 * of its own, from `env -i` (no sb, no PI_SUBAGENT_* or HERDR_* variables,
 * no session file), with pi-team-work and the observing recorder as its
 * only extensions; the harness answers each confirm the session opens with
 * tmux send-keys.
 *
 * Model credentials come from the real pi agent dir (`--agent-dir`): pi
 * keeps no transcript there with --no-session, and copying OAuth
 * credentials into a scratch HOME would fork their refresh tokens.
 */
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fail, type Run } from "./harness.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const cli = path.join(here, "..", "bin", "cli.ts");
const recorder = path.join(here, "acceptance-recorder.ts");
const SOCKET = `ttt-acc-${process.pid}`;

export const PACKAGE_DIR =
	process.env.PI_TEAM_WORK_DIR ??
	path.join(homedir(), "projects", "pi-team-work");
export const PI_MODEL = process.env.ACC_PI_MODEL ?? "openai/gpt-6-luna";

function which(program: string): string {
	const found = spawnSync("which", [program], { encoding: "utf8" }).stdout;
	if (!found.trim()) fail(`${program} is not on PATH`);
	return found.trim();
}

export interface Machine {
	name: string;
	home: string;
	/** The clone, inside HOME, so ttt's .ttt search stops at HOME. */
	dir: string;
	ghLog: string;
	env: Record<string, string>;
	run(program: string, ...args: string[]): Run;
	ttt(...args: string[]): Run;
	/** The logged gh calls from line `from` on that wrote (any method but GET). */
	ghWrites(from: number, to?: number): string[];
}

/**
 * A simulated machine: its own HOME, a bin dir (this checkout's ttt, a gh
 * that logs every call), and a fresh clone of `repo` that pushes through
 * gh's git credential helper. `token` reaches the children through their
 * environment only.
 */
export function machine(
	scratch: string,
	name: string,
	repo: string,
	token: string,
): Machine {
	const root = path.join(scratch, name);
	const home = path.join(root, "home");
	const bin = path.join(root, "bin");
	mkdirSync(home, { recursive: true });
	mkdirSync(bin, { recursive: true });
	const ghLog = path.join(root, "gh-calls.log");
	writeFileSync(ghLog, "");
	writeFileSync(
		path.join(bin, "ttt"),
		`#!/bin/sh\nexec "${which("bun")}" "${cli}" "$@"\n`,
	);
	writeFileSync(
		path.join(bin, "gh"),
		`#!/bin/sh\necho "$*" >> "${ghLog}"\nexec "${which("gh")}" "$@"\n`,
	);
	chmodSync(path.join(bin, "ttt"), 0o755);
	chmodSync(path.join(bin, "gh"), 0o755);

	const env: Record<string, string> = {
		HOME: home,
		PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
		GH_TOKEN: token,
		TERM: "xterm-256color",
		LANG: "en_US.UTF-8",
		USER: process.env.USER ?? "",
		LOGNAME: process.env.LOGNAME ?? process.env.USER ?? "",
		TMPDIR: process.env.TMPDIR ?? "/tmp",
		SHELL: "/bin/bash",
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_TERMINAL_PROMPT: "0",
	};
	const dir = path.join(home, "work", repo.split("/")[1] ?? "repo");
	const run = (program: string, ...args: string[]): Run => {
		const result = spawnSync(program, args, {
			cwd: existsSync(dir) ? dir : home,
			env,
			stdio: ["ignore", "pipe", "pipe"],
			timeout: 180_000,
		});
		return {
			status: result.status,
			stdout: Buffer.from(result.stdout ?? []).toString("utf8"),
			stderr: Buffer.from(result.stderr ?? []).toString("utf8"),
		};
	};
	const helper = "credential.helper=!gh auth git-credential";
	const clone = run(
		"git",
		"-c",
		"credential.helper=",
		"-c",
		helper,
		"clone",
		"--quiet",
		`https://github.com/${repo}.git`,
		dir,
	);
	if (clone.status !== 0)
		fail(`machine ${name}: git clone failed\n${clone.stderr}`);
	run("git", "config", "user.name", `ttt acceptance ${name}`);
	run("git", "config", "user.email", `ttt-acceptance-${name}@example.com`);
	run("git", "config", "--add", "credential.helper", "");
	run("git", "config", "--add", "credential.helper", "!gh auth git-credential");

	const lines = () => readFileSync(ghLog, "utf8").split("\n").filter(Boolean);
	return {
		name,
		home,
		dir,
		ghLog,
		env,
		run,
		ttt: (...args) => run("ttt", ...args),
		ghWrites: (from, to) =>
			lines()
				.slice(from, to)
				.filter((line) => / -X (?!GET\b)\S+/.test(line)),
	};
}

export interface ToolRecord {
	e: "tool";
	tool: string;
	args: Record<string, unknown>;
	isError: boolean;
	text: string;
	details: Record<string, unknown> | null;
	ghBefore: number;
	ghAfter: number;
}

type Entry =
	| ToolRecord
	| { e: "prompt"; kind: string; title: string }
	| { e: "settled"; aborted: boolean }
	| { e: "session"; home: string; sbVariables: string[] };

export interface PiSession {
	tools: ToolRecord[];
	/** The pane text at each confirm, with the answer given. */
	confirms: { title: string; pane: string; answer: boolean }[];
	session: { home: string; sbVariables: string[] } | undefined;
	/** team_work calls with the given action, in order. */
	calls(action: string): ToolRecord[];
}

function tmux(...args: string[]): Run {
	const run = spawnSync("tmux", ["-L", SOCKET, ...args], { encoding: "utf8" });
	return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

/** Kills the tmux server of this run's socket and every pi in it. */
export function killTmux(): void {
	tmux("kill-server");
	const uid = process.getuid?.() ?? 0;
	rmSync(path.join(process.env.TMUX_TMPDIR ?? "/tmp", `tmux-${uid}`, SOCKET), {
		force: true,
	});
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function sh(value: string): string {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Runs one pi session on `m` with `prompt` as its first message, answers
 * each confirm with `answer(title)`, and returns once the agent settled.
 */
export async function runPi(
	m: Machine,
	session: string,
	prompt: string,
	answer: (title: string) => boolean,
	timeoutMs = 15 * 60_000,
): Promise<PiSession> {
	const base = path.join(path.dirname(m.home), session);
	const record = `${base}.jsonl`;
	const promptFile = `${base}.prompt.md`;
	writeFileSync(record, "");
	writeFileSync(promptFile, prompt);
	const env = { ...m.env, ACC_RECORD: record, ACC_GH_LOG: m.ghLog };
	delete (env as Record<string, string | undefined>).GH_TOKEN;
	const assignments = Object.entries(env)
		.map(([k, v]) => `${k}=${sh(v)}`)
		.join(" ");
	const piArgs = [
		"--agent-dir",
		path.join(homedir(), ".pi", "agent"),
		"--no-session",
		"-ne",
		"-ns",
		"-nc",
		"-np",
		"-na",
		"--no-mcp",
		"-e",
		path.join(PACKAGE_DIR, "src", "index.ts"),
		"-e",
		recorder,
		"--skill",
		path.join(PACKAGE_DIR, "skills", "team-work"),
		"--model",
		PI_MODEL,
		"--thinking",
		"low",
	]
		.map(sh)
		.join(" ");
	const launcher = `${base}.sh`;
	// The token is read here, from the real gh login, and lives only in pi's environment
	writeFileSync(
		launcher,
		`#!/bin/sh
token="$(gh auth token)" || { echo "gh auth token failed" >&2; sleep 30; exit 1; }
cd ${sh(m.dir)} || exit 1
exec env -i ${assignments} GH_TOKEN="$token" ${sh(which("pi"))} ${piArgs} "$(cat ${sh(promptFile)})"
`,
	);
	chmodSync(launcher, 0o700);
	const started = tmux(
		"new-session",
		"-d",
		"-s",
		session,
		"-x",
		"220",
		"-y",
		"120",
		launcher,
	);
	if (started.status !== 0) fail(`tmux new-session failed: ${started.stderr}`);
	console.log(
		`  pi session ${session} on machine ${m.name} (tmux -L ${SOCKET})`,
	);

	const confirms: PiSession["confirms"] = [];
	const deadline = Date.now() + timeoutMs;
	let seenPrompts = 0;
	let entries: Entry[] = [];
	const pane = () => tmux("capture-pane", "-p", "-t", session).stdout;
	for (;;) {
		if (Date.now() > deadline) {
			fail(`pi session ${session} did not settle in time\n--- pane\n${pane()}`);
		}
		entries = readFileSync(record, "utf8")
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line) as Entry);
		const prompts = entries.filter(
			(e): e is Extract<Entry, { e: "prompt" }> => e.e === "prompt",
		);
		if (prompts.length > seenPrompts) {
			const next = prompts[seenPrompts];
			seenPrompts++;
			if (next.kind !== "confirm") {
				fail(
					`pi session ${session} opened a ${next.kind} prompt: ${next.title}`,
				);
			}
			let text = "";
			for (let i = 0; i < 30; i++) {
				text = pane();
				if (text.includes(next.title) && text.includes("→ Yes")) break;
				await sleep(500);
			}
			if (!text.includes("→ Yes")) {
				fail(
					`the confirm ${next.title} did not show its Yes\n--- pane\n${text}`,
				);
			}
			const yes = answer(next.title);
			confirms.push({ title: next.title, pane: text, answer: yes });
			if (yes) tmux("send-keys", "-t", session, "Enter");
			else tmux("send-keys", "-t", session, "Down", "Enter");
			continue;
		}
		if (entries.some((e) => e.e === "settled")) break;
		if (tmux("has-session", "-t", session).status !== 0) {
			fail(`pi session ${session} ended before it settled`);
		}
		await sleep(1000);
	}
	tmux("kill-session", "-t", session);
	const tools = entries.filter((e): e is ToolRecord => e.e === "tool");
	const info = entries.find(
		(e): e is Extract<Entry, { e: "session" }> => e.e === "session",
	);
	return {
		tools,
		confirms,
		session: info
			? { home: info.home, sbVariables: info.sbVariables }
			: undefined,
		calls: (action) =>
			tools.filter((t) => t.tool === "team_work" && t.args?.action === action),
	};
}
