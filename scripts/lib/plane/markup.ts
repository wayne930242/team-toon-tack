const entities: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
};

function escapeHtml(value: string): string {
	return value.replace(
		/[&<>"']/g,
		(c) =>
			({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
				c
			] ?? c,
	);
}

function decode(value: string): string {
	return value.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (entity, name: string) => {
		if (!name.startsWith("#"))
			return Object.hasOwn(entities, name) ? entities[name] : entity;
		const cp =
			name[1].toLowerCase() === "x"
				? Number.parseInt(name.slice(2), 16)
				: Number(name.slice(1));
		return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : entity;
	});
}

function safeUrl(value: string): boolean {
	if (/[<>()\\]/.test(value) || [...value].some((c) => c.charCodeAt(0) <= 32))
		return false;
	if (/^\/(?!\/)/.test(value)) return true;
	try {
		const url = new URL(value);
		return (
			(url.protocol === "https:" || url.protocol === "http:") &&
			!url.username &&
			!url.password
		);
	} catch {
		return false;
	}
}

function inline(line: string): string {
	let end = 0;
	let result = "";
	for (const part of line.matchAll(
		/(!?)\[([^\]\n]*)\]\(([^()\n]+)\)|`([^`\n]+)`|\*\*([^*\n]+)\*\*/g,
	)) {
		const [full, image, label, url, code, bold] = part;
		result += escapeHtml(line.slice(end, part.index));
		result +=
			code !== undefined
				? `<code>${escapeHtml(code)}</code>`
				: bold !== undefined
					? `<strong>${escapeHtml(bold)}</strong>`
					: safeUrl(url)
						? image
							? `<img src="${escapeHtml(url)}" alt="${escapeHtml(label)}">`
							: `<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>`
						: escapeHtml(full);
		end = (part.index ?? 0) + full.length;
	}
	return result + escapeHtml(line.slice(end));
}

const listItem = /^(\s*)([-*+]|\d+[.)])[ \t]+(.*)$/;
const fence = /^```([\w+-]*|toon ttt-(?:handoff|declaration))\s*$/;

/** Deliberately small Markdown subset. Raw HTML is always literal text. */
export function planeHtml(markdown: string): string {
	const blocks: string[] = [];
	const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const codeStart = fence.exec(line);
		if (codeStart) {
			// Encode both words of ttt's fenced comment markers in one language class.
			const info = codeStart[1].replace(" ", "+");
			const language = info ? ` class="language-${info}"` : "";
			const code: string[] = [];
			while (++i < lines.length && !/^```\s*$/.test(lines[i]))
				code.push(lines[i]);
			blocks.push(
				`<pre><code${language}>${escapeHtml(code.join("\n"))}</code></pre>`,
			);
			continue;
		}
		if (listItem.test(line)) {
			const stack: { indent: number; tag: "ol" | "ul" }[] = [];
			const closeList = () => {
				const list = stack.pop();
				if (list) blocks.push(`</li></${list.tag}>`);
			};
			while (i < lines.length) {
				const item = listItem.exec(lines[i]);
				if (!item) break;
				const indent = item[1].replace(/\t/g, "  ").length;
				const tag = /^\d/.test(item[2]) ? "ol" : "ul";
				while (stack.length) {
					const top = stack[stack.length - 1];
					if (indent > top.indent || (indent === top.indent && tag === top.tag))
						break;
					closeList();
				}
				if (stack[stack.length - 1]?.indent === indent) blocks.push("</li>");
				else {
					stack.push({ indent, tag });
					blocks.push(`<${tag}>`);
				}
				blocks.push(`<li>${inline(item[3])}`);
				i++;
			}
			while (stack.length) closeList();
			i--;
			continue;
		}
		const heading = /^(#{1,6}) (.+)$/.exec(line);
		const literal = line
			.replace(/^(\s*)\\([-*+])(?=\s)/, "$1$2")
			.replace(/^(\s*\d+)\\([.)])(?=\s)/, "$1$2");
		blocks.push(
			heading
				? `<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`
				: `<p>${inline(literal)}</p>`,
		);
	}
	return blocks.join("");
}

function attr(tag: string, name: string): string {
	const match = new RegExp(
		`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
		"i",
	).exec(tag);
	return decode(match?.[1] ?? match?.[2] ?? match?.[3] ?? "");
}

/** Render plain Markdown for the terminal/cache, never evaluate incoming HTML. */
export function planeMarkdown(html: string): string {
	const clean = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "");
	const links: (string | undefined)[] = [];
	const lists: { ordered: boolean; count: number }[] = [];
	let codeBlock = false;
	let fenceStarted = false;
	let language = "";
	const readLanguage = (tag: string) => {
		const info =
			/(?:^|\s)language-([\w+-]+)(?:\s|$)/.exec(attr(tag, "class"))?.[1] ?? "";
		return /^toon\+ttt-(?:handoff|declaration)$/.test(info)
			? info.replace("+", " ")
			: info;
	};
	let out = "";
	const lineBreak = () => {
		if (out && !out.endsWith("\n")) out += "\n";
	};
	const tokens =
		clean.match(
			/<!--[\s\S]*?-->|<\/?[a-z](?:"[^"]*"|'[^']*'|[^'">])*>|[^<]+|</gi,
		) ?? [];
	for (const token of tokens) {
		if (token.startsWith("<!--")) continue;
		const tag = /^<(\/?)([a-z\d]+)(?=[\s/>])/i.exec(token);
		if (!tag) {
			if (codeBlock && !fenceStarted) {
				out += `\`\`\`${language}\n`;
				fenceStarted = true;
			}
			let value = decode(token);
			if (!codeBlock && !lists.length && (!out || out.endsWith("\n"))) {
				value = value
					.replace(/^(\s*)([-*+])(?=\s)/, "$1\\$2")
					.replace(/^(\s*\d+)([.)])(?=\s)/, "$1\\$2");
			}
			out += value;
			continue;
		}
		const [, close, rawName] = tag;
		const name = rawName.toLowerCase();
		if (name === "a") {
			if (close) {
				const url = links.pop();
				if (url) out += `](${url})`;
			} else {
				const url = attr(token, "href");
				links.push(safeUrl(url) ? url : undefined);
				if (safeUrl(url)) out += "[";
			}
		} else if (name === "img") {
			const url = attr(token, "src");
			if (safeUrl(url))
				out += `![${attr(token, "alt").replace(/[[\]\r\n]/g, " ")}](${url})`;
		} else if (name === "pre") {
			if (close)
				out += fenceStarted ? "\n```\n" : `\`\`\`${language}\n\n\`\`\`\n`;
			else {
				lineBreak();
				language = readLanguage(token);
				fenceStarted = false;
			}
			codeBlock = !close;
		} else if (name === "code") {
			if (!codeBlock) out += "`";
			else if (!close && !fenceStarted) language ||= readLanguage(token);
		} else if (["strong", "b"].includes(name)) out += "**";
		else if (["em", "i"].includes(name)) out += "*";
		else if (/^h[1-6]$/.test(name))
			out += close ? "\n" : `${"#".repeat(Number(name[1]))} `;
		else if (name === "ul" || name === "ol") {
			lineBreak();
			if (close) lists.pop();
			else lists.push({ ordered: name === "ol", count: 0 });
		} else if (name === "li") {
			lineBreak();
			if (!close) {
				const list = lists[lists.length - 1];
				out += `${"  ".repeat(Math.max(0, lists.length - 1))}${list?.ordered ? `${++list.count}.` : "-"} `;
			}
		} else if (name === "br") {
			if (codeBlock && !fenceStarted) {
				out += `\`\`\`${language}\n`;
				fenceStarted = true;
			}
			out += "\n";
		} else if (close && ["p", "div", "blockquote", "tr"].includes(name)) {
			if (lists.length) lineBreak();
			else out += "\n";
		}
	}
	return out.trim();
}
