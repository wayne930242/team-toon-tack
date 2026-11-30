/**
 * Strict options for the commands that write tickets: only the options a
 * command names, and no more ticket ids than it takes. Anything else is a
 * usage error (exit 2) thrown before the command reads or writes, so a typo
 * such as `--MP-1` is never taken for "no ticket named".
 */
import { TttError } from "./machine/index.js";

export interface OptionSpec {
	/** Options that take no value */
	switches?: readonly string[];
	/** Options whose value is the next argument (or `--name=value`) */
	values?: readonly string[];
	/** The most positionals the command takes; any number when absent */
	maxPositionals?: number;
}

const HELP = ["--help", "-h"];

/**
 * Check `args` against `spec` and return the positionals. `--` ends the
 * options; `-` alone is a positional (stdin). A value option takes the next
 * argument whatever it holds.
 */
export function checkArgs(
	command: string,
	args: readonly string[],
	spec: OptionSpec,
): string[] {
	const switches = new Set([...(spec.switches ?? []), ...HELP]);
	const values = new Set(spec.values ?? []);
	const positionals: string[] = [];
	const usage = (message: string) =>
		new TttError(
			"usage",
			`${message} Run 'ttt ${command} --help' for usage. Nothing changed.`,
			{ args: [...args] },
		);
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--") {
			positionals.push(...args.slice(i + 1));
			break;
		}
		if (arg === "-" || !arg.startsWith("-")) {
			positionals.push(arg);
			continue;
		}
		const eq = arg.indexOf("=");
		const name = eq > 0 && arg.startsWith("--") ? arg.slice(0, eq) : arg;
		if (values.has(name)) {
			if (name === arg && i + 1 >= args.length) {
				throw usage(`${name} requires a value.`);
			}
			if (name === arg) i++;
			continue;
		}
		if (switches.has(name)) {
			if (name !== arg) throw usage(`${name} takes no value.`);
			continue;
		}
		throw usage(`Unknown option ${arg} for 'ttt ${command}'.`);
	}
	if (
		spec.maxPositionals !== undefined &&
		positionals.length > spec.maxPositionals
	) {
		throw usage(
			spec.maxPositionals === 1
				? `'ttt ${command}' takes one ticket id; got ${positionals.join(", ")}.`
				: `'ttt ${command}' takes at most ${spec.maxPositionals} arguments; got ${positionals.join(", ")}.`,
		);
	}
	return positionals;
}
