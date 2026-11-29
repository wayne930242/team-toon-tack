/**
 * The token transport's API roots and its token hiding, and init's reading
 * of a git remote: what a headless forge init rests on.
 */
import { expect, test } from "bun:test";
import { projectOfRemote } from "../../init/git-remote.js";
import { apiRoot, hideToken, TokenTransport } from "./token-transport.js";

test("the API root of each forge host", () => {
	expect(apiRoot("github", "github.com")).toBe("https://api.github.com");
	expect(apiRoot("github", "ghe.example.com")).toBe(
		"https://ghe.example.com/api/v3",
	);
	expect(apiRoot("gitlab", "gitlab.com")).toBe("https://gitlab.com/api/v4");
});

test("a token is hidden wherever it appears", () => {
	expect(hideToken("a tok b tok", "tok")).toBe(
		"a [token hidden] b [token hidden]",
	);
	expect(hideToken("nothing", "")).toBe("nothing");
});

test("an empty variable fails naming it, before any request", async () => {
	const transport = new TokenTransport(
		"github",
		"github.com",
		"MY_TOKEN",
		() => "",
	);
	await expect(transport.request("GET", "user")).rejects.toThrow(
		"MY_TOKEN is empty",
	);
});

test("a remote's project on the host, from scp, ssh, and https forms", () => {
	expect(projectOfRemote("git@github.com:o/r.git", "github.com")).toBe("o/r");
	expect(
		projectOfRemote("ssh://git@gitlab.com:22/g/s/p.git", "gitlab.com"),
	).toBe("g/s/p");
	expect(projectOfRemote("https://GitHub.com/o/r\n", "github.com")).toBe("o/r");
	expect(
		projectOfRemote("https://gitlab.com/o/r.git", "github.com"),
	).toBeUndefined();
	expect(projectOfRemote("/local/path/repo", "github.com")).toBeUndefined();
});

test("a GitHub Enterprise Cloud host (*.ghe.com) has its API at api.<host>", () => {
	expect(apiRoot("github", "acme.ghe.com")).toBe("https://api.acme.ghe.com");
	expect(apiRoot("github", "ACME.GHE.COM")).toBe("https://api.acme.ghe.com");
});

test("a remote in scp form without a user, a trailing slash, and an https port", () => {
	expect(projectOfRemote("github.com:o/r.git", "github.com")).toBe("o/r");
	expect(projectOfRemote("https://github.com/o/r.git/", "github.com")).toBe(
		"o/r",
	);
	expect(
		projectOfRemote(
			"https://git.example.com:8443/g/p.git",
			"git.example.com:8443",
		),
	).toBe("g/p");
	expect(
		projectOfRemote("https://git.example.com:8443/g/p.git", "git.example.com"),
	).toBeUndefined();
	expect(
		projectOfRemote("https://git.example.com/g/p.git", "git.example.com:8443"),
	).toBeUndefined();
	// An ssh port is not the web host's port: the host name is compared
	expect(
		projectOfRemote(
			"ssh://git@git.example.com:2222/g/p.git",
			"git.example.com",
		),
	).toBe("g/p");
});
