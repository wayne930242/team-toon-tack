import { expect, spyOn, test } from "bun:test";
import dns from "node:dns/promises";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { fetchStorage, globallyRoutable } from "./net.js";

test("Plane storage permits global unicast only, with no embedded IPv4", () => {
	for (const refused of [
		"0.0.0.1",
		"127.0.0.1",
		"10.0.0.5",
		"192.168.0.10",
		"172.31.0.3",
		"169.254.169.254",
		"100.64.0.1",
		"198.18.0.11",
		"192.0.2.1",
		"198.51.100.2",
		"203.0.113.3",
		"240.0.0.1",
		"255.255.255.255",
		"224.0.0.1",
		"::",
		"::1",
		"fd00::1",
		"fe80::1",
		"ff02::1",
		"::ffff:10.0.0.5",
		"64:ff9b::a00:5",
		"2002:a00:5::",
		"2001:0:1:2::1",
		"2001:db8::1",
	])
		expect(globallyRoutable(refused), refused).toBe(false);
	for (const publicAddress of ["142.250.1.1", "2606:4700::1111"])
		expect(globallyRoutable(publicAddress)).toBe(true);
});

test("Plane refuses an unlisted host before lookup and times out during a listed lookup", async () => {
	const lookup = spyOn(dns, "lookup").mockImplementation(async () => {
		await setTimeout(50);
		return [{ address: "10.0.0.5", family: 4 }];
	});
	try {
		const target = path.join(
			mkdtempSync(path.join(os.tmpdir(), "ttt-plane-net-")),
			"image.png",
		);
		await expect(
			fetchStorage("https://unlisted.test/file?q=INERT", target),
		).resolves.toEqual({
			ok: false,
			reason: "storage host is not a known Plane Cloud host",
		});
		expect(lookup).not.toHaveBeenCalled();
		await expect(
			fetchStorage("https://uploads.plane.so/file?q=INERT", target, 5),
		).resolves.toEqual({ ok: false, reason: "storage download timed out" });
		expect(lookup).toHaveBeenCalledTimes(1);
		await setTimeout(60);
	} finally {
		lookup.mockRestore();
	}
});
