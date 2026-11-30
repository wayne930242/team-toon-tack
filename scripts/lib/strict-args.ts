/**
 * The one argument parser of the commands that write tickets: it checks
 * the arguments against the command's options and hands on exactly what it
 * checked, so a command never reads an argument the parser did not accept.
 * An unknown option, a value on a switch, a missing value, or more ticket
 * ids than the command takes is a usage error (exit 2), thrown before the
 * command reads or writes anything.
 */
import { TttError } from "./machine/index.js";

/** An option's spellings: one name, or several (`["-m", "--message"]`). */
export type OptionName = string | readonly string[];

export interface OptionSpec {
	/** Options that take no value */
	switches?: readonly OptionName[];
	/** Options whose value is the next argument, or `--name=value` */
	values?: readonly OptionName[];
	/** The most positionals the command takes; any number when absent */
	maxPositionals?: number;
}

/** One option as given, under its first spelling. */
export interface GivenOption {
	name: string;
	value?: string;
}

export interface ParsedArgs {
	positionals: string[];
	/** Every option in the order given */
	options: GivenOption[];
	/** Whether a switch was given, by any of its spellings */
	has(name: string): boolean;
	/** The last value given for an option, by any of its spellings */
	value(name: string): string | undefined;
	/** Every value given for an option, in order */
	all(name: string): string[];
}

const HELP: OptionName = ["--help", "-h"];

/**
 * Parse `args` by `spec`. `--` ends the options; `-` alone is a positional
 * (stdin). A value option takes the next argument whatever it holds.
 */
export function parseCommandArgs(
	command: string,
	args: readonly string[],
	spec: OptionSpec,
): ParsedArgs {
	// Each spelling, to the option's first spelling and its kind
	const known = new Map<string, { name: string; takesValue: boolean }>();
	const add = (option: OptionName, takesValue: boolean) => {
		const spellings = typeof option === "string" ? [option] : [...option];
		for (const spelling of spellings) {
			known.set(spelling, { name: spellings[0], takesValue });
		}
	};
	for (const option of [...(spec.switches ?? []), HELP]) add(option, false);
	for (const option of spec.values ?? []) add(option, true);

	const usage = (message: string) =>
		new TttError(
			"usage",
			`${message} Run 'ttt ${command} --help' for usage. Nothing changed.`,
			{ args: [...args] },
		);
	const positionals: string[] = [];
	const options: GivenOption[] = [];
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
		const eq = arg.startsWith("--") ? arg.indexOf("=") : -1;
		const spelling = eq > 0 ? arg.slice(0, eq) : arg;
		const option = known.get(spelling);
		if (!option) throw usage(`Unknown option ${arg} for 'ttt ${command}'.`);
		if (!option.takesValue) {
			if (eq > 0) throw usage(`${spelling} takes no value.`);
			options.push({ name: option.name });
			continue;
		}
		if (eq > 0) {
			options.push({ name: option.name, value: arg.slice(eq + 1) });
			continue;
		}
		if (i + 1 >= args.length) throw usage(`${spelling} requires a value.`);
		options.push({ name: option.name, value: args[++i] });
	}
	if (
		spec.maxPositionals !== undefined &&
		positionals.length > spec.maxPositionals
	) {
		throw usage(
			spec.maxPositionals === 0
				? `'ttt ${command}' takes no arguments; got ${positionals.join(", ")}.`
				: spec.maxPositionals === 1
					? `'ttt ${command}' takes one ticket id; got ${positionals.join(", ")}.`
					: `'ttt ${command}' takes at most ${spec.maxPositionals} arguments; got ${positionals.join(", ")}.`,
		);
	}

	const nameOf = (spelling: string) => {
		const option = known.get(spelling);
		// A command asking for an option it did not declare is a bug here
		if (!option) throw new Error(`ttt ${command} has no option ${spelling}`);
		return option.name;
	};
	const all = (spelling: string) => {
		const name = nameOf(spelling);
		return options
			.filter((o) => o.name === name && o.value !== undefined)
			.map((o) => o.value as string);
	};
	return {
		positionals,
		options,
		has: (spelling) => {
			const name = nameOf(spelling);
			return options.some((o) => o.name === name);
		},
		value: (spelling) => all(spelling).at(-1),
		all,
	};
}
