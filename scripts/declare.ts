import { parseArgs } from "node:util";
import { createAdapter, sourceOf } from "./lib/adapters/index.js";
import { commentAuthor } from "./lib/handoff/author.js";
import { digestOf, localTimestamp, signedBy } from "./lib/handoff/block.js";
import {
	declarationBody,
	parseDeclaration,
} from "./lib/handoff/declaration.js";
import { requireAdmissible, requirePrincipal } from "./lib/handoff/evidence.js";
import {
	checkDigest,
	checkPreviewArgs,
	printPreview,
} from "./lib/handoff/preview.js";
import { checkRisk } from "./lib/handoff/risk.js";
import { HandoffRefusal } from "./lib/handoff/verify.js";
import { reportError, result, writeErrorCode } from "./lib/machine/index.js";
import { recordPostedRisk } from "./lib/order/risk.js";
import { resolveTicketInput } from "./lib/ticket-input.js";
import { getUserIdentities, loadConfig, loadLocalConfig } from "./utils.js";

const HELP =
	'Usage: ttt declare <ticket> --risk "<light|medium|heavy> @ <sha40> | scope: … | signals: …" (--dry-run [--toon] | --digest <digest> --at <time>)';
async function declare(argv: string[]) {
	if (argv.includes("--help") || argv.includes("-h")) return console.log(HELP);
	const parse = () =>
		parseArgs({
			args: argv,
			allowPositionals: true,
			options: {
				risk: { type: "string" },
				"dry-run": { type: "boolean" },
				toon: { type: "boolean" },
				digest: { type: "string" },
				at: { type: "string" },
			},
		});
	let parsed: ReturnType<typeof parse>;
	try {
		parsed = parse();
	} catch (e) {
		throw new HandoffRefusal(
			`${e instanceof Error ? e.message : e}\n${HELP}`,
			"usage",
		);
	}
	const { values, positionals } = parsed;
	if (positionals.length !== 1 || !values.risk)
		throw new HandoffRefusal(HELP, "usage");
	const args = {
		dryRun: !!values["dry-run"],
		toon: !!values.toon,
		digest: values.digest,
		at: values.at,
	};
	checkPreviewArgs(args, "declare");
	const risk = checkRisk(values.risk);
	const config = await loadConfig();
	const ticket = resolveTicketInput(config, positionals[0]);
	const [by] = getUserIdentities(config, await loadLocalConfig());
	const evidence = sourceOf(config).checksEvidence
		? createAdapter(config)
		: undefined;
	if (!by && evidence && !args.dryRun) await requirePrincipal(evidence, "");
	if (!by)
		throw new HandoffRefusal(
			"no current user to sign the declaration: set current_user in local.toon.",
			evidence ? "refused" : "not_found",
		);
	const at = args.at ?? localTimestamp();
	const body = declarationBody({ ticket, by, at, risk });
	if (parseDeclaration(body)?.risk !== risk)
		throw new HandoffRefusal("the declaration would not read back as written");
	requireAdmissible(evidence, body, "declaration", "--risk");
	const digest = digestOf(body);
	const output = { ticket, at, digest, risk };
	if (args.dryRun) {
		printPreview(args, "declare", body, digest, at);
		result({ ...output, body, posted: false, dryRun: true });
		return;
	}
	checkDigest(args.digest, digest);
	const adapter = evidence ?? createAdapter(config);
	await requirePrincipal(adapter, by);
	const issue = await adapter.searchIssue(ticket);
	if (!issue)
		throw new HandoffRefusal(`${ticket} not found at the source.`, "not_found");
	const author = commentAuthor(config);
	const canon = (text: string) => adapter.canonicalBody?.(text) ?? text;
	const alreadyPosted =
		issue.comments?.some(
			(c) =>
				!c.authorUnproven &&
				canon(c.body) === canon(body) &&
				signedBy(c, by, author(c)),
		) ?? false;
	if (!alreadyPosted) {
		const post = await adapter.addComment(issue.sourceId, body);
		if (!post.success)
			throw new HandoffRefusal(
				`posting the declaration failed: ${post.error}`,
				writeErrorCode(post),
			);
	}
	await recordPostedRisk(config, adapter, issue.id);
	console.error(
		`${ticket}: risk declaration ${alreadyPosted ? "posted already; nothing posted" : "posted"}.`,
	);
	result({ ...output, posted: !alreadyPosted, alreadyPosted });
}

declare(process.argv.slice(2)).catch((e) => reportError(e, "Error: "));
