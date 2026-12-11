import { expect, test } from "bun:test";
import {
	display,
	evidenceAdmissible,
	isStorageHost,
	normalizeHost,
	strict,
	urlPolicy,
	urlTokens,
} from "./urls.js";

const docs = "https://docs.example.test/f?tab=show#section";
const storage = "https://uploads.plane.so/private/INERT?access=INERT";
const gh = "https://github.com/acme/app/pull/1";
const neverTrusted = [
	"http://docs.example.test/f?q=x",
	"https://docs.example.test:8443/f?q=x",
	"https://u@docs.example.test/f?q=x",
	"https://@docs.example.test/f?q=x",
	"https://sub.docs.example.test/f?q=x",
	"https://docs.example.test.evil/f?q=x",
	"https://evil-docs.example.test/f?q=x",
];
const inadmissible = [
	"http://uploads.plane.so/",
	"https://Uploads.plane.so/",
	"https://uploads.plane.so",
	"https://uploads.plane.so:443/",
	"http://github.com/acme/app/pull/1",
	`${gh}?param=x`,
	docs,
];

test("Plane URL forms are independent, closed, and idempotent", () => {
	const policies = [
		urlPolicy(undefined),
		urlPolicy(["DOCS.example.test"]),
		urlPolicy(["uploads.plane.so", "docs.example.test"]),
	];
	for (const policy of policies) {
		for (const text of [
			docs,
			storage,
			gh,
			": https://host.test/path?q=x,",
			...neverTrusted,
			...inadmissible,
		]) {
			expect(display(display(text, policy), policy)).toBe(
				display(text, policy),
			);
			expect(strict(strict(text))).toBe(strict(text));
			expect(display(strict(text), policy)).toBe(strict(text));
		}
		for (const url of [
			"https://uploads.plane.so/",
			"https://docs.example.test/",
			gh,
		]) {
			expect(evidenceAdmissible(url)).toBe(true);
			expect(display(url, policy)).toBe(url);
		}
		for (const url of inadmissible) expect(evidenceAdmissible(url)).toBe(false);
		for (const url of neverTrusted)
			expect(display(url, policy)).not.toContain("?q=x");
		expect(display(storage, policy)).toBe("https://uploads.plane.so/");
	}
	expect(display(docs, policies[1])).toBe(docs);
	expect(display(docs, policies[0])).toBe("https://docs.example.test/f");
	expect(strict(gh)).toBe("https://github.com/");
	expect(urlTokens(`(${gh}), ${docs}.`)).toEqual([gh, docs]);
	expect(normalizeHost("BÜCHER.Example.")).toBe("xn--bcher-kva.example");
	expect(isStorageHost("a.s3.amazonaws.com")).toBe(true);
	expect(isStorageHost("evilamazonaws.com")).toBe(false);
	expect(isStorageHost("uploads.plane.so.evil")).toBe(false);
	for (const bad of [
		"docs.example.test",
		["https://example.test"],
		["*.example.test"],
		["example.test."],
		["x@example.test"],
		["example.test:443"],
		[null],
	]) {
		expect(() => urlPolicy(bad)).toThrow(/invalid config: plane_trusted_hosts/);
	}
});
