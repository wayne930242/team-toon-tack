#!/usr/bin/env bun

/**
 * ttt order - work orders: one file per train batch, from claim to Done.
 * The subcommands live in scripts/order/.
 */

import { reportError, result } from "./lib/machine/index.js";
import { OrderError } from "./lib/order/types.js";
import { refuseWithout } from "./lib/source-writes.js";
import {
	cmdList,
	cmdOpen,
	cmdReview,
	cmdSeal,
	cmdSet,
	cmdShow,
	cmdTrain,
} from "./order/batch.js";
import { cmdClose } from "./order/close.js";
import { HELP } from "./order/help.js";
import { cmdCarry, cmdDrop, cmdReturn, cmdRework } from "./order/leave.js";
import { cmdExport, cmdImport, cmdReclaim } from "./order/transfer.js";
import { loadConfig } from "./utils.js";

const COMMANDS: Record<string, (args: string[]) => Promise<void>> = {
	open: cmdOpen,
	list: cmdList,
	show: cmdShow,
	set: cmdSet,
	review: cmdReview,
	train: cmdTrain,
	seal: cmdSeal,
	drop: cmdDrop,
	rework: cmdRework,
	return: cmdReturn,
	carry: cmdCarry,
	export: cmdExport,
	import: cmdImport,
	reclaim: cmdReclaim,
	close: cmdClose,
};

/** Order steps that need a status the source may lack. */
const NEEDS: Record<string, "reviews" | "claims"> = {
	review: "reviews",
	rework: "claims",
};

async function order() {
	const [command, ...args] = process.argv.slice(2);

	if (
		!command ||
		command === "--help" ||
		command === "-h" ||
		command === "help"
	) {
		console.log(HELP);
		result({ help: HELP });
		return;
	}
	if (args.includes("--help") || args.includes("-h")) {
		console.log(HELP);
		result({ help: HELP });
		return;
	}

	const run = COMMANDS[command];
	if (!run) {
		throw new OrderError(
			`Unknown order command: ${command}. Run 'ttt order --help' for usage.`,
			"usage",
		);
	}
	const need = NEEDS[command];
	if (need) refuseWithout(await loadConfig(), need, `ttt order ${command}`);
	await run(args);
}

order().catch(reportError);
