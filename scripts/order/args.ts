/**
 * Argument parsing shared by the `ttt order` subcommands.
 */
import fs from "node:fs/promises";
import { parseOrderId } from "../lib/order/model.js";
import { OrderError } from "../lib/order/types.js";
import { resolveTicketInputs } from "../lib/ticket-input.js";
import { loadConfig } from "../utils.js";

export type FlagKind = "value" | "list" | "switch";

export interface ParsedArgs {
	positional: string[];
	values: Record<string, string | undefined>;
	lists: Record<string, string[]>;
	switches: Set<string>;
}

/** Split args by `spec`; an unknown flag or a missing value is an error. */
export function parseFlags(
	args: string[],
	spec: Record<string, FlagKind>,
): ParsedArgs {
	const parsed: ParsedArgs = {
		positional: [],
		values: {},
		lists: {},
		switches: new Set(),
	};
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		// Only `-` alone (stdin) is a positional that starts with a dash
		if (arg === "-" || !arg.startsWith("-")) {
			parsed.positional.push(arg);
			continue;
		}
		const kind = spec[arg];
		if (!kind) {
			throw new OrderError(
				`Unknown option ${arg}. Run 'ttt order --help' for usage.`,
				"usage",
			);
		}
		if (kind === "switch") {
			parsed.switches.add(arg);
			continue;
		}
		const value = args[++i];
		if (value === undefined || value in spec) {
			throw new OrderError(`${arg} requires a value.`, "usage");
		}
		if (kind === "list") {
			parsed.lists[arg] = [...(parsed.lists[arg] ?? []), value];
		} else {
			parsed.values[arg] = value;
		}
	}
	return parsed;
}

export function requireId(parsed: ParsedArgs, usage: string): string {
	const id = parsed.positional[0];
	if (!id) throw new OrderError(`Usage: ttt order ${usage}`, "usage");
	parseOrderId(id);
	return id;
}

export async function readText(source: string): Promise<string> {
	if (source !== "-") return fs.readFile(source, "utf8");
	const chunks: Buffer[] = [];
	for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
	return Buffer.concat(chunks).toString("utf8");
}

/**
 * Ticket arguments read as every command reads them (the source's
 * parseTicketInput): `mp-1` is MP-1, and another repo's id is refused.
 */
export async function ticketArgs(inputs: string[]): Promise<string[]> {
	return resolveTicketInputs(await loadConfig(), inputs);
}
