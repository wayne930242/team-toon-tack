/**
 * The prompts commands use, guarded: in `--json` mode, or when stdin is not
 * a terminal, a prompt never opens. The command exits with code 4
 * (needs_confirmation) and says in `details.prompt` what it would have
 * asked, so the caller can answer with the command's flag (`--yes`, an id,
 * a value) and run it again.
 */
import * as inquirer from "@inquirer/prompts";
import { canPrompt, fail } from "./index.js";

interface Choice {
	value?: unknown;
	name?: string;
}

interface PromptConfig {
	message: string;
	default?: unknown;
	choices?: readonly (Choice | string | { type: "separator" })[];
}

function choicesOf(config: PromptConfig) {
	return config.choices
		?.filter(
			(c): c is Choice | string =>
				typeof c === "string" || (c as { type?: string }).type !== "separator",
		)
		.map((c) =>
			typeof c === "string"
				? { value: c }
				: { value: c.value, ...(c.name ? { name: c.name } : {}) },
		);
}

/** Exit with code 4 when this run may not ask. */
export function needsAnswer(kind: string, config: PromptConfig): void {
	if (canPrompt()) return;
	const choices = choicesOf(config);
	const secret = kind === "password";
	fail(
		"needs_confirmation",
		`Needs an answer: ${config.message.trim()} (ttt does not ask with --json or without a terminal; pass the answer as an option, e.g. --yes, or run it in a terminal).`,
		{
			prompt: {
				kind,
				message: config.message.trim(),
				...(choices ? { choices } : {}),
				...(config.default !== undefined && !secret
					? { default: config.default }
					: {}),
			},
		},
	);
}

function guarded<F extends (config: never, ...rest: never[]) => unknown>(
	kind: string,
	prompt: F,
): F {
	return ((config: PromptConfig, ...rest: unknown[]) => {
		needsAnswer(kind, config);
		return (prompt as unknown as (...a: unknown[]) => unknown)(config, ...rest);
	}) as unknown as F;
}

export const confirm = guarded("confirm", inquirer.confirm);
export const input = guarded("input", inquirer.input);
export const password = guarded("password", inquirer.password);
export const select = guarded("select", inquirer.select);
export const checkbox = guarded("checkbox", inquirer.checkbox);
