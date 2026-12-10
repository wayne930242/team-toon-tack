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
	links: { url: string; reason: string }[];
	comment?: { body: string };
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
	timeout?: boolean;
	accept?: string;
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
	expect(doc.links.map((link) => link.url).sort()).toEqual(
		[...refused, "../plain-reference.txt"].sort(),
	);
	const all = await document(ws, ["attachments", "1", "--out", out]);
	expect(
		all.attachments.map((f) => readFileSync(f.path, "utf8")).sort(),
	).toEqual(["local", "ticket"]);
	expect(all.attachments.find((f) => f.name !== "body.txt")?.path).toBe(
		doc.attachments[0].path,
	);
	expect(
		(await document(ws, ["attachments", "1", "--comment", id, "--out", out]))
			.attachments,
	).toHaveLength(1);
	const linked = outDir();
	const elsewhere = outDir();
	symlinkSync(elsewhere, path.join(linked, id));
	const refusedGroup = await document(ws, [
		"attachments",
		"1",
		"--comment",
		id,
		"--out",
		linked,
	]);
	expect(refusedGroup.attachments).toEqual([]);
	expect(refusedGroup.links.some((x) => x.reason.includes("directory"))).toBe(
		true,
	);
	expect(readdirSync(elsewhere)).toEqual([]);
});

test("local attachment cache follows source content changes without replacing earlier copies", async () => {
	const ws = await makeLocalWorkspace();
	const root = path.join(ws.project, "attachments");
	mkdirSync(root);
	const source = path.join(root, "plan.txt");
	writeFileSync(source, "v1");
	expect(
		(
			await runLocal(ws, "../bin/cli.ts", [
				"create",
				"-t",
				"Plan",
				"-d",
				"[Plan](attachments/plan.txt)",
			])
		).exitCode,
	).toBe(0);
	const args = ["attachments", "1", "--out", outDir()];
	const read = async () => (await document(ws, args)).attachments[0];
	const first = await read();
	expect(readFileSync(first.path, "utf8")).toBe("v1");
	writeFileSync(source, "v2-updated");
	const second = await read();
	expect(readFileSync(second.path, "utf8")).toBe("v2-updated");
	expect(second.name).toBe("plan-2.txt");
	expect(readFileSync(first.path, "utf8")).toBe("v1");
	writeFileSync(source, "v3-updated"); // Same byte count; only the hash differs.
	const third = await read();
	expect(third.name).toBe("plan-3.txt");
	expect(readFileSync(third.path, "utf8")).toBe("v3-updated");
	expect(readFileSync(second.path, "utf8")).toBe("v2-updated");
	expect(await read()).toEqual(third);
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
	expect(doc.links).toEqual([{ url: external, reason: expect.any(String) }]);
	expect(calls().sort()).toEqual([a, b, cdn].sort());
	const again = await document(ws, [
		"attachments",
		"3",
		"--comment",
		"1",
		"--out",
		out,
	]);
	expect(again.attachments).toEqual(doc.attachments);
	expect(calls().sort()).toEqual([a, b, cdn].sort());
	const manifest = readFileSync(
		path.join(out, "1", ".ttt-attachments.json"),
		"utf8",
	);
	expect(manifest).toContain(a);
	expect(manifest).not.toContain("signature=fixture");
	writeFileSync(doc.attachments[0].path, "edit");
	const repaired = await document(ws, [
		"attachments",
		"3",
		"--comment",
		"1",
		"--out",
		out,
	]);
	expect(readFileSync(doc.attachments[0].path, "utf8")).toBe("edit");
	expect(repaired.attachments[0].path).not.toBe(doc.attachments[0].path);
});

test("same URL is fetched once across CLI invocations; an unrelated pre-existing file is preserved", async () => {
	const url = "https://github.com/user-attachments/files/10/report.pdf",
		ws = makeGitHubWorkspace({ "3": { comments: [url] } });
	tokenMode(ws);
	const calls = files(ws, { [url]: { auth: "Bearer fake-test-credential" } }),
		out = outDir();
	mkdirSync(path.join(out, "1"));
	writeFileSync(path.join(out, "1", "report.pdf"), "existing");
	const args = ["attachments", "3", "--out", out];
	const first = await document(ws, args);
	const second = await document(ws, args);
	expect(second.attachments).toEqual(first.attachments);
	expect(calls()).toEqual([url]);
	expect(first.attachments[0].name).toBe("report-2.pdf");
	expect(readFileSync(path.join(out, "1", "report.pdf"), "utf8")).toBe(
		"existing",
	);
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

test("private GitHub image fallback uses only the exact source comment's full representation; a failed file does not hide later images or the comment", async () => {
	const original = "https://github.com/user-attachments/assets/asset-a",
		missing = "https://github.com/user-attachments/assets/asset-b",
		file = "https://github.com/user-attachments/files/7/report.pdf";
	const signed =
			"https://private-user-images.githubusercontent.com/owner/a.png?jwt=signed-fixture",
		unrelated = signed.replace("a.png", "b.png");
	const endpoint =
			"https://api.github.com/repos/wayne930242/skald/issues/comments/1",
		issueUrl = "https://api.github.com/repos/wayne930242/skald/issues/3",
		auth = "Bearer fake-test-credential";
	const body = `[file](${file}) ![a](${original}) ![b](${missing})`;
	const ws = makeGitHubWorkspace({ "3": { comments: [body] } });
	tokenMode(ws);
	const calls = files(ws, {
		[original]: { status: 404, auth },
		[missing]: {
			status: 302,
			headers: { location: "https://github.com/login" },
			auth,
		},
		[file]: { status: 404, auth },
		[endpoint]: {
			auth,
			accept: "application/vnd.github.full+json",
			body: JSON.stringify({
				id: 1,
				issue_url: issueUrl,
				body_html: `<img src="${unrelated}"><a href="${original}"><img src="${signed}"></a>`,
			}),
		},
		[signed]: {},
		[unrelated]: {},
	});
	const doc = await document(ws, [
		"comments",
		"3",
		"--show",
		"last",
		"--attachments",
		outDir(),
	]);
	expect(doc.comment?.body).toBe(body);
	expect(doc.attachments.map((a) => a.url)).toEqual([original]);
	expect(doc.links.map((x) => x.url)).toEqual([file, missing]);
	expect(doc.links[0].reason).toContain("404");
	expect(calls().filter((u) => u === endpoint)).toHaveLength(1);
	expect(calls()).not.toContain(unrelated);
	expect(JSON.stringify(doc)).not.toContain("signed-fixture");
});

test("a login redirect may use the issue body's matching image; a rendering for a different issue supplies nothing", async () => {
	const uuid = "ad399a73-b4c1-4eda-894d-a416f1c54188",
		raw = `https://github.com/user-attachments/assets/${uuid}`,
		signed = `https://private-user-images.githubusercontent.com/100/22-${uuid}.png?jwt=only-for-this-ticket`,
		endpoint = "https://api.github.com/repos/wayne930242/skald/issues/3",
		auth = "Bearer fake-test-credential";
	for (const n of [3, 4]) {
		const ws = makeGitHubWorkspace({ "3": { body: `![proof](${raw})` } });
		tokenMode(ws);
		const calls = files(ws, {
			[raw]: {
				auth,
				status: 302,
				headers: { location: "/login?return_to=asset" },
			},
			[endpoint]: {
				auth,
				accept: "application/vnd.github.full+json",
				body: JSON.stringify({
					number: n,
					url: endpoint,
					body_html: `<img src="${signed}">`,
				}),
			},
			[signed]: {},
		});
		const doc = await document(ws, ["attachments", "3", "--out", outDir()]);
		expect(doc.attachments).toHaveLength(n === 3 ? 1 : 0);
		expect(doc.links).toHaveLength(n === 3 ? 0 : 1);
		expect(calls().includes(signed)).toBe(n === 3);
	}
});

test("GitLab reports 401/403/404 individually; provider storage redirects carry no token and HTTP is never fetched", async () => {
	const base = "/uploads/0123456789abcdef0123456789abcdef/",
		api = `https://gitlab.com/api/v4/projects/${encodeURIComponent(GITLAB_PROJECT)}${base}`;
	const storage =
			"https://files.objectstore.example.invalid/private/report.pdf",
		cleartext = storage.replace("https:", "http:"),
		auth = "Bearer fake-test-credential";
	const names = ["401", "403", "404", "ok", "insecure"];
	const ws = makeGitLabWorkspace({
		"3": { comments: [names.map((n) => `[${n}](${base}${n}.pdf)`).join(" ")] },
	});
	tokenMode(ws);
	const calls = files(ws, {
		...Object.fromEntries(
			[401, 403, 404].map((status) => [
				`${api}${status}.pdf`,
				{ status, auth },
			]),
		),
		[`${api}ok.pdf`]: { auth, status: 302, headers: { location: storage } },
		[`${api}insecure.pdf`]: {
			auth,
			status: 302,
			headers: { location: cleartext },
		},
		[storage]: {},
		[cleartext]: {},
	});
	const doc = await document(ws, ["attachments", "3", "--out", outDir()]);
	expect(doc.attachments.map((a) => a.name)).toEqual(["ok.pdf"]);
	for (const s of [401, 403, 404])
		expect(doc.links.find((l) => l.url.endsWith(`${s}.pdf`))?.reason).toContain(
			String(s),
		);
	expect(doc.links).toHaveLength(4);
	expect(calls()).not.toContain(cleartext);
	const gh = makeGitHubWorkspace({
		"3": { comments: ["https://github.com/user-attachments/files/7/a.pdf"] },
	});
	tokenMode(gh);
	files(gh, {
		"https://github.com/user-attachments/files/7/a.pdf": {
			auth,
			status: 302,
			headers: {
				location: "https://example-bucket.s3.eu-west-1.amazonaws.com/a.pdf",
			},
		},
		"https://example-bucket.s3.eu-west-1.amazonaws.com/a.pdf": {},
	});
	expect(
		(await document(gh, ["attachments", "3", "--out", outDir()])).attachments,
	).toHaveLength(1);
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
	expect(doc.links).toEqual([{ url: external, reason: expect.any(String) }]);
	expect(calls()).toEqual([target]);
});

test("wrong-host redirects, HTTP errors and oversized files leave a reason, not a failed command or a leaked credential", async () => {
	const url = "https://github.com/user-attachments/assets/f",
		external = "https://example.invalid/x.png";
	for (const route of [
		{ status: 302, headers: { location: external } },
		{ status: 401, body: "fake-test-credential" },
		{ headers: { "content-length": "100000000" } },
		{ largeStream: true },
		{ timeout: true },
	]) {
		const ws = makeGitHubWorkspace({ "3": { comments: [url] } });
		tokenMode(ws);
		const calls = files(ws, {
			[url]: { ...route, auth: "Bearer fake-test-credential" },
			[external]: {},
		});
		const out = outDir();
		const r = await cli(ws, ["attachments", "3", "--out", out, "--toon"]);
		expect(r.exitCode, r.stderr).toBe(0);
		expect(decode(r.stdout)).toMatchObject({
			attachments: [],
			links: [{ url, reason: expect.any(String) }],
		});
		expect(r.stdout + r.stderr).not.toContain("fake-test-credential");
		expect(calls()).toEqual([url]);
		expect(
			readdirSync(out, { recursive: true, withFileTypes: true }).filter((p) =>
				p.isFile(),
			),
		).toEqual([]);
	}
});
