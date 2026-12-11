import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

for (const suffix of ["", ".zh-TW"]) {
	test(`machine-interface${suffix} documents risk reads, confirmation, and the order snapshot`, () => {
		const text = readFileSync(
			new URL(`../docs/machine-interface${suffix}.md`, import.meta.url),
			"utf8",
		);
		const section = (name: string) =>
			text.split(`### \`${name}\`\n`)[1]?.split("\n### ")[0] ?? "";
		expect(section("declare")).toContain("--digest");
		expect(section("pickup")).toContain("--toon");
		expect(section("show")).toMatch(/FullTicket[^\n]*"risk"\?/);
		expect(section("show")).toMatch(/--remote --toon[^\n]*"risk"\?/);
		expect(section("order")).toContain("--cached-risk");
		expect(section("order")).toContain("results[].risk");
		expect(section("init")).toContain("`plane`");
		expect(text).toContain("`PLANE_API_KEY`");
		expect(text).toContain('"user","signer","cycle"');
	});
}
