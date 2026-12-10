import { expect, test } from "bun:test";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { decode } from "@toon-format/toon";
import { makeGitHubWorkspace } from "./test-support/github-workspace.js";
import {
	GITLAB_PROJECT,
	makeGitLabWorkspace,
} from "./test-support/gitlab-workspace.js";
import {
	type LinearWorkspace,
	makeLinearWorkspace,
	runCli,
} from "./test-support/linear-workspace.js";
import {
	makeLocalWorkspace,
	runLocal,
} from "./test-support/local-workspace.js";
import { makeTrelloWorkspace } from "./test-support/trello-workspace.js";

interface Files {
	attachments: {
		name: string;
		path: string;
		url: string;
		bytes: number;
		mime: string;
	}[];
	links: string[];
}
const cli = (ws: LinearWorkspace, args: string[]) =>
	runCli(ws, "../bin/cli.ts", args);
const outDir = () => mkdtempSync(path.join(tmpdir(), "ttt-output-"));
async function document(ws: LinearWorkspace, args: string[]) {
	const r = await cli(ws, [...args, "--toon"]);
	expect(r.exitCode, r.stderr).toBe(0);
	return decode(r.stdout) as unknown as Files;
}

// A second fake in front of the existing tracker: fixtures name every file request
// it may receive, and reject wrong credentials or unbounded/automatic redirects.
interface Route {
	auth?: string;
	status?: number;
	headers?: Record<string, string>;
	body?: string;
	largeStream?: boolean;
}
function files(ws: LinearWorkspace, routes: Record<string, Route>) {
	const calls = path.join(ws.dir, "file-calls");
	ws.env = {
		...ws.env,
		MOCK_FILE_CALLS: calls,
		MOCK_FILE_ROUTES: JSON.stringify(routes),
		MOCK_FILE_TRACKER:
			ws.preload ?? path.join(import.meta.dir, "test-support/linear-mock.ts"),
	};
	ws.preload = path.join(import.meta.dir, "test-support/attachment-preload.ts");
	return () =>
		existsSync(calls) ? readFileSync(calls, "utf8").trim().split("\n") : [];
}
function tokenMode(ws: LinearWorkspace) {
	const file = path.join(ws.dir, "local.toon");
	writeFileSync(
		file,
		`${readFileSync(file, "utf8")}\nauth: token\ntoken_env: FIXTURE_TOKEN\n`,
	);
	ws.env = {
		...ws.env,
		MOCK_FORGE_TOKEN_API: "1",
		FIXTURE_TOKEN: "fake-test-credential",
	};
}

test("local reads only regular workspace attachments; isolated comment dirs, no escaping or overwrite", async () => {
	const ws = await makeLocalWorkspace();
	const root = path.join(ws.project, "attachments");
	mkdirSync(root);
	writeFileSync(path.join(root, "note.txt"), "local");
	writeFileSync(path.join(root, "body.txt"), "ticket");
	writeFileSync(path.join(ws.dir, ".env"), "TEST_UNUSED=fixture\n");
	symlinkSync(path.join(ws.dir, ".env"), path.join(root, "outside.txt"));
	const refused = [
		"/outside/file",
		"attachments/../.ttt/.env",
		".ttt/.env",
		"attachments/outside.txt",
		"attachments/%2e%2e/.ttt/.env",
		"attachments/dir",
	];
	mkdirSync(path.join(root, "dir"));
	const body = [
		"[note](attachments/note.txt)",
		...refused.map((url) => `[other](${url})`),
		"../plain-reference.txt",
	].join("\n");
	expect(
		(
			await runLocal(ws, "../bin/cli.ts", [
				"create",
				"-t",
				"A",
				"-d",
				"[body](attachments/body.txt)",
			])
		).exitCode,
	).toBe(0);
	expect(
		(await runLocal(ws, "../bin/cli.ts", ["comment", "1", "-m", body]))
			.exitCode,
	).toBe(0);
	const out = outDir();
	const index = decode((await cli(ws, ["comments", "1", "--toon"])).stdout) as {
		comments: { id: string; attachments: number }[];
	};
	const id = index.comments[0].id;
	const doc = await document(ws, [
		"comments",
		"1",
		"--show",
		"last",
		"--attachments",
		out,
	]);
	expect(doc.attachments).toHaveLength(1);
	expect(doc.attachments[0]).toMatchObject({
		name: "note.txt",
		bytes: 5,
		path: path.join(out, id, "note.txt"),
	});
	expect(readFileSync(doc.attachments[0].path, "utf8")).toBe("local");
	expect(doc.links.sort()).toEqual(
		[...refused, "../plain-reference.txt"].sort(),
	);
	const all = await document(ws, ["attachments", "1", "--out", out]);
	expect(
		all.attachments.map((f) => readFileSync(f.path, "utf8")).sort(),
	).toEqual(["local", "ticket"]);
	expect(all.attachments.find((f) => f.name !== "body.txt")?.path).not.toBe(
		doc.attachments[0].path,
	);
	expect(
		(await document(ws, ["attachments", "1", "--comment", id, "--out", out]))
			.attachments,
	).toHaveLength(1);
	const linked = outDir();
	const elsewhere = outDir();
	symlinkSync(elsewhere, path.join(linked, id));
	expect(
		(await cli(ws, ["attachments", "1", "--comment", id, "--out", linked]))
			.exitCode,
	).not.toBe(0);
	expect(readdirSync(elsewhere)).toEqual([]);
});

test("private GitHub files: resolve markdown and HTML, use a credential only at the forge, deduplicate and sanitize names", async () => {
	const a = "https://github.com/user-attachments/assets/aaa",
		b = "https://github.com/user-attachments/files/9/picture.png",
		cdn =
			"https://private-user-images.githubusercontent.com/12/a.png?signature=fixture",
		external = "https://example.invalid/report.pdf";
	const ws = makeGitHubWorkspace({
		"3": {
			comments: [
				`![picture.png](${a}) ![again](${a}) <img src="${b}"> [outside](${external})`,
			],
		},
	});
	tokenMode(ws);
	const calls = files(ws, {
		[a]: {
			status: 302,
			auth: "Bearer fake-test-credential",
			headers: { location: cdn },
		},
		[cdn]: {
			headers: {
				"content-disposition": 'attachment; filename="../picture.png"',
				"content-type": "image/png",
			},
		},
		[b]: { auth: "Bearer fake-test-credential" },
		[external]: {},
	});
	const out = outDir();
	const index = decode((await cli(ws, ["comments", "3", "--toon"])).stdout) as {
		comments: { attachments: number }[];
	};
	expect(index.comments[0].attachments).toBe(2);
	expect(calls()).toEqual([]);
	const doc = await document(ws, [
		"comments",
		"3",
		"--show",
		"last",
		"--attachments",
		out,
	]);
	expect(doc.attachments).toHaveLength(2);
	expect(new Set(doc.attachments.map((f) => f.name)).size).toBe(2);
	for (const f of doc.attachments) {
		expect(path.dirname(f.path)).toBe(path.join(out, "1"));
		expect(readFileSync(f.path, "utf8")).toBe("file");
		expect(f.mime).toBe("image/png");
		expect(f.bytes).toBe(4);
	}
	expect(doc.links).toEqual([external]);
	expect(calls().sort()).toEqual([a, b, cdn].sort());
});

test("Linear upload, GitLab project-relative upload, and Trello card attachment use their configured credentials", async () => {
	const gitlab = "/uploads/0123456789abcdef0123456789abcdef/spec.pdf";
	const gl = makeGitLabWorkspace({
		"3": { comments: [`[spec.pdf](${gitlab})`] },
	});
	tokenMode(gl);
	const linear = "https://uploads.linear.app/id/img.png",
		trello =
			"https://api.trello.com/1/cards/card-abcdefgh/attachments/a/download/spec.pdf";
	const fixtures: [LinearWorkspace, string, string, string][] = [
		[
			makeLinearWorkspace({
				"MP-1": { state: "s-todo", comments: [`![shot](${linear})`] },
			}),
			"MP-1",
			linear,
			"test-key",
		],
		[
			gl,
			"3",
			`https://gitlab.com/api/v4/projects/${encodeURIComponent(GITLAB_PROJECT)}${gitlab}`,
			"Bearer fake-test-credential",
		],
		[
			makeTrelloWorkspace({
				abcdefgh: {
					list: "list-todo",
					comments: [
						`[spec](https://trello.com/1/cards/card-abcdefgh/attachments/a/download/spec.pdf)`,
					],
				},
			}),
			"abcdefgh",
			trello,
			'OAuth oauth_consumer_key="test-key", oauth_token="test-token"',
		],
	];
	for (const [ws, ticket, url, auth] of fixtures) {
		files(ws, { [url]: { auth } });
		const doc = await document(ws, ["attachments", ticket, "--out", outDir()]);
		expect(doc.attachments[0].bytes).toBe(4);
	}
});

test("CLI-mode attachments use the selected host's gh or glab login, not the token-mode variable", async () => {
	const upload = "/uploads/0123456789abcdef0123456789abcdef/report.pdf";
	for (const provider of ["github", "gitlab"] as const) {
		const gh = provider === "github",
			exe = gh ? "gh" : "glab",
			host = gh ? "github.com" : "gitlab.com",
			link = gh ? "https://github.com/user-attachments/assets/123" : upload;
		const ws = (gh ? makeGitHubWorkspace : makeGitLabWorkspace)({
			"3": { comments: [`[report.pdf](${link})`] },
		});
		const file = path.join(ws.dir, "local.toon");
		writeFileSync(
			file,
			`${readFileSync(file, "utf8")}\ntoken_env: UNUSED_FILE_TOKEN\n`,
		);
		const bin = outDir();
		const original = path.join(import.meta.dir, "test-support/bin", exe);
		writeFileSync(
			path.join(bin, exe),
			`#!/usr/bin/env bun\nconst args=process.argv.slice(2);if(args[0]==='auth'){if(process.env.UNUSED_FILE_TOKEN || JSON.stringify(args)!==${JSON.stringify(JSON.stringify(gh ? ["auth", "token", "--hostname", host] : ["auth", "git-credential", "get"]))})process.exit(3);${gh ? "" : "if(!(await Bun.stdin.text()).includes('host=gitlab.com\\n'))process.exit(4);"}console.log(${JSON.stringify(gh ? "fixture-cli-token" : "username=fake\npassword=fixture-cli-token")});}else{process.exit(Bun.spawnSync([${JSON.stringify(original)},...args],{stdin:'inherit',stdout:'inherit',stderr:'inherit'}).exitCode);}`,
			{ mode: 0o755 },
		);
		ws.env = {
			...ws.env,
			PATH: `${bin}${path.delimiter}${ws.env?.PATH}`,
			UNUSED_FILE_TOKEN: "not-the-cli-token",
		};
		const url = gh
			? link
			: `https://gitlab.com/api/v4/projects/${encodeURIComponent(GITLAB_PROJECT)}${upload}`;
		files(ws, { [url]: { auth: "Bearer fixture-cli-token" } });
		expect(
			(await document(ws, ["attachments", "3", "--out", outDir()]))
				.attachments[0].bytes,
		).toBe(4);
	}
});

test("the source attachment list is read even without body links; external Trello links stay links and Linear reads page two", async () => {
	const recorded = "https://uploads.linear.app/project/receipt.pdf",
		external = "https://example.invalid/manual";
	const linear = makeLinearWorkspace({
		"MP-1": {
			state: "s-todo",
			attachments: [
				...Array.from({ length: 100 }, (_, i) => ({
					id: `a${i}`,
					title: "link",
					url: `${external}/${i}`,
				})),
				{ id: "receipt", title: "receipt.pdf", url: recorded },
			],
		},
	});
	files(linear, { [recorded]: { auth: "test-key" } });
	const page = await document(linear, [
		"attachments",
		"MP-1",
		"--out",
		outDir(),
	]);
	expect(page.links).toHaveLength(100);
	expect(page.attachments.map((a) => a.name)).toEqual(["receipt.pdf"]);
	const target =
		"https://api.trello.com/1/cards/card-abcdefgh/attachments/id/download/design.pdf";
	const trello = makeTrelloWorkspace({
		abcdefgh: {
			list: "list-todo",
			attachments: [
				{ id: "id", name: "design.pdf", url: target },
				{ id: "link", name: "link", url: external },
			],
		},
	});
	const calls = files(trello, {
		[target]: {
			auth: 'OAuth oauth_consumer_key="test-key", oauth_token="test-token"',
		},
		[external]: {},
	});
	const doc = await document(trello, [
		"attachments",
		"abcdefgh",
		"--out",
		outDir(),
	]);
	expect(doc.attachments.map((a) => a.name)).toEqual(["design.pdf"]);
	expect(doc.links).toEqual([external]);
	expect(calls()).toEqual([target]);
});

test("wrong-host redirects, HTTP errors and oversized files fail without creating a file or leaking the credential", async () => {
	const url = "https://github.com/user-attachments/assets/f",
		external = "https://example.invalid/x.png";
	for (const route of [
		{ status: 302, headers: { location: external } },
		{ status: 401, body: "fake-test-credential" },
		{ headers: { "content-length": "100000000" } },
		{ largeStream: true },
	]) {
		const ws = makeGitHubWorkspace({ "3": { comments: [url] } });
		tokenMode(ws);
		const calls = files(ws, {
			[url]: { ...route, auth: "Bearer fake-test-credential" },
			[external]: {},
		});
		const out = outDir();
		const r = await cli(ws, ["attachments", "3", "--out", out, "--toon"]);
		expect(r.exitCode).not.toBe(0);
		expect(r.stdout + r.stderr).not.toContain("fake-test-credential");
		expect(calls()).toEqual([url]);
		expect(
			readdirSync(out, { recursive: true, withFileTypes: true }).filter((p) =>
				p.isFile(),
			),
		).toEqual([]);
	}
});
