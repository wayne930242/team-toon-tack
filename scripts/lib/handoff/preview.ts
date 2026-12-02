import { encode } from "@toon-format/toon";
import { HandoffRefusal } from "./verify.js";

export interface PreviewArgs {
	dryRun: boolean;
	toon: boolean;
	digest?: string;
	at?: string;
}

export function checkPreviewArgs(args: PreviewArgs, command: string): void {
	if (args.toon && !args.dryRun)
		throw new HandoffRefusal("--toon is for the --dry-run preview.", "usage");
	if (args.dryRun && (args.digest || args.at))
		throw new HandoffRefusal(
			"--digest and --at are for the post, not the preview.",
			"usage",
		);
	if (!args.dryRun && (!args.digest || !args.at))
		throw new HandoffRefusal(
			`ttt ${command} posts only what was previewed: run it with --dry-run first, then again with its --digest and --at.`,
			"usage",
		);
}

export function printPreview(
	args: PreviewArgs,
	command: string,
	body: string,
	digest: string,
	at: string,
): void {
	// TOON 2.1 preserves arbitrary comment bodies in a table cell.
	if (args.toon) console.log(encode({ digest, at, comment: [{ body }] }));
	else
		console.log(
			`${body}\ndigest: ${digest}\nat: ${at}\n\nNothing posted. To post this: ttt ${command} ... --digest ${digest} --at ${at}`,
		);
}

export function checkDigest(
	expected: string | undefined,
	digest: string,
): void {
	if (expected !== digest)
		throw new HandoffRefusal(
			`the comment is not the one previewed (digest ${digest}, preview ${expected}): preview again with --dry-run.`,
			"conflict",
		);
}
