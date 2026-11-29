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
