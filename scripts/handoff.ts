#!/usr/bin/env bun
import { createAdapter } from "./lib/adapters/index.js";
import { sourceCapabilities } from "./lib/adapters/registry.js";
import type { SourceIssue } from "./lib/adapters/types.js";
import {
	crossSourceOf,
	issueFacts,
	recordHandoff,
	todoStatusOf,
} from "./lib/bound/commands.js";
import { releasedFacts } from "./lib/bound/facts.js";
/**
 * ttt handoff: leave a ticket's verified state for the next session as one
 * comment (lib/handoff/block.ts). Preview first (`--dry-run`), then post
 * with the preview's digest and time, so what posts is what was previewed.
 * Nothing posts without that digest, and a rerun with the same ticket, head,
 * and next step posts nothing.
 */
import { commentAuthor } from "./lib/handoff/author.js";
import {
	digestOf,
	type Handoff,
	handoffBody,
	localTimestamp,
	parseTestArg,
	readsBack,
	sameMarker,
	trustedHandoffs,
} from "./lib/handoff/block.js";
import {
	checkDigest,
	checkPreviewArgs,
	printPreview,
} from "./lib/handoff/preview.js";
import { releaseOnForge } from "./lib/handoff/release.js";
import { checkRisk } from "./lib/handoff/risk.js";
import {
	HandoffRefusal,
	verifyAncestor,
	verifyHead,
	verifyOrder,
	verifyPullRequest,
	verifyTests,
} from "./lib/handoff/verify.js";
import { reportError, result, writeErrorCode } from "./lib/machine/index.js";
import { holdingOrder } from "./lib/order/holding.js";
import { recordPostedRisk } from "./lib/order/risk.js";
import { findOrder, listOrders } from "./lib/order/store.js";
import { resolveTicketInput } from "./lib/ticket-input.js";
import { isMine } from "./lib/ticket-state.js";
import {
	type Config,
	getUserIdentities,
	type LocalConfig,
	loadConfig,
	loadLocalConfig,
} from "./utils.js";

const HELP = `Usage: ttt handoff <ticket> --branch <b> --head <sha> --next <text> [options]

Leave the ticket's verified state for the next session as one comment: a
summary (next step, blockers) and a fenced \`toon ttt-handoff\` block.
Preview with --dry-run, then post with the preview's --digest and --at.

Options:
  --branch <b>            The work branch; its head is read from origin
  --head <sha>            Must be origin/<branch> after a fetch
  --next <text>           The next step
  --reviewed-head <sha>   With --review: the head the review saw (the head
  --review <verdict>      or its ancestor), e.g. "P0/P1=0"
  --tests "<cmd> @ <sha> = <pass|fail>"   A run on the head or an ancestor; repeatable
  --blocker <text>        Repeatable
  --risk <line>           Worker declaration: <tier> @ <sha40> | scope: … | signals: …
  --pr <n>                An open pull request of <branch>
  --order <id>            A local work order holding the ticket
  --release               Before the post, take back your label and assignment
  --dry-run               Print the comment, its digest and time; post nothing
  --toon                  With --dry-run: one TOON document: digest, at, and
                          comment[1]{body} (the exact comment)
  --digest <d> --at <time>  Post the previewed comment; refused if it changed

Every value is checked before the preview; one that fails is refused.`;

export interface HandoffArgs {
	ticket?: string;
	branch?: string;
	head?: string;
	next?: string;
	reviewedHead?: string;
	review?: string;
	risk?: string;
	tests: string[];
	blockers: string[];
	pr?: string;
	order?: string;
	release: boolean;
	dryRun: boolean;
	toon: boolean;
	digest?: string;
	at?: string;
}

const VALUE_FLAGS: Record<string, keyof HandoffArgs> = {
	"--branch": "branch",
	"--head": "head",
	"--next": "next",
	"--reviewed-head": "reviewedHead",
	"--review": "review",
	"--risk": "risk",
	"--pr": "pr",
	"--order": "order",
	"--digest": "digest",
	"--at": "at",
};

export function parseHandoffArgs(args: string[]): HandoffArgs {
	const out: HandoffArgs = {
		tests: [],
		blockers: [],
		release: false,
		dryRun: false,
		toon: false,
	};
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		const key = VALUE_FLAGS[arg];
		const value = () => {
			const v = args[++i];
			if (v === undefined)
				throw new HandoffRefusal(`${arg} needs a value.`, "usage");
			return v;
		};
		if (key) (out as unknown as Record<string, string>)[key] = value();
		else if (arg === "--tests") out.tests.push(value());
		else if (arg === "--blocker") out.blockers.push(value());
		else if (arg === "--release") out.release = true;
		else if (arg === "--dry-run") out.dryRun = true;
		else if (arg === "--toon") out.toon = true;
		else if (arg.startsWith("-"))
			throw new HandoffRefusal(`Unknown option ${arg}.`, "usage");
		else if (out.ticket === undefined) out.ticket = arg;
		else
			throw new HandoffRefusal(
				`One ticket per handoff; ${arg} is extra.`,
				"usage",
			);
	}
	const missing = [
		["<ticket>", out.ticket],
		["--branch", out.branch],
		["--head", out.head],
		["--next", out.next],
	]
		.filter(([, v]) => !v?.trim())
		.map(([name]) => name);
	if (missing.length > 0) {
		throw new HandoffRefusal(`Missing ${missing.join(", ")}.`, "usage");
	}
	for (const [flag, values] of [
		["--next", [out.next as string]],
		["--blocker", out.blockers],
		["--review", out.review ? [out.review] : []],
	] as const) {
		if (values.some((v) => /[\r\n]/.test(v))) {
			throw new HandoffRefusal(
				`${flag} must be one line; give each blocker its own --blocker.`,
				"usage",
			);
		}
	}
	if (out.risk !== undefined) checkRisk(out.risk, out.head);
	if (!!out.reviewedHead !== !!out.review) {
		throw new HandoffRefusal(
			"--reviewed-head and --review go together.",
			"usage",
		);
	}
	checkPreviewArgs(out, "handoff");
	if (out.pr !== undefined && !/^\d+$/.test(out.pr.replace(/^[#!]/, ""))) {
		throw new HandoffRefusal(`--pr ${out.pr} is not a number.`, "usage");
	}
	return out;
}

/** Every value checked, then the block. */
async function buildHandoff(
	args: HandoffArgs,
	ticket: string,
	me: string,
	config: Config,
): Promise<Handoff> {
	const cwd = process.cwd();
	const branch = args.branch as string;
	const head = verifyHead(branch, args.head as string, cwd);
	const tests = verifyTests(
		args.tests.map((raw) => {
			const parsed = parseTestArg(raw);
			if (!parsed) {
				throw new HandoffRefusal(
					`--tests "${raw}" is not "<cmd> @ <sha> = <pass|fail>".`,
					"usage",
				);
			}
			return parsed;
		}),
		head,
		cwd,
	);
	const reviewedHead = args.reviewedHead
		? verifyAncestor(args.reviewedHead, head, "--reviewed-head", cwd)
		: undefined;
	let pr: number | undefined;
	if (args.pr !== undefined) {
		const number = Number(args.pr.replace(/^[#!]/, ""));
		const adapter = createAdapter(config);
		if (!adapter.pullRequestOf) {
			throw new HandoffRefusal("--pr: this source has no pull requests.");
		}
		pr = verifyPullRequest(number, branch, await adapter.pullRequestOf(number));
	}
	const order = args.order
		? verifyOrder(args.order, ticket, (await findOrder(args.order)) ?? null)
		: undefined;
	const block: Handoff = {
		ticket,
		by: me,
		at: args.at ?? localTimestamp(),
		branch,
		head,
		...(reviewedHead
			? { reviewed_head: reviewedHead, review: args.review }
			: {}),
		...(args.risk !== undefined ? { risk: args.risk } : {}),
		tests,
		blockers: args.blockers.map((b) => b.trim()).filter(Boolean),
		next: (args.next as string).trim(),
		...(pr !== undefined ? { pr } : {}),
		...(order ? { order } : {}),
		...(args.release ? { released: true } : {}),
	};
	if (!readsBack(block)) {
		throw new HandoffRefusal(
			"the handoff block would not read back as written: reword --next, --review, --blocker, or a --tests command.",
		);
	}
	return block;
}

/** The ticket's handoffs at the source, newest first. */
export function handoffsOf(issue: SourceIssue, config: Config): Handoff[] {
	return trustedHandoffs(issue.comments, commentAuthor(config));
}

/** Release `me`'s claim; returns who is still assigned and whether the label stayed. */
async function release(
	config: Config,
	issue: SourceIssue,
	me: string,
): Promise<{ assignees: string[]; labelKept: boolean }> {
	const adapter = createAdapter(config);
	if (!adapter.claimTargetOf) {
		throw new HandoffRefusal("this source has no claim to release.");
	}
	const { issue: target, label } = await adapter.claimTargetOf(
		issue.sourceId,
		me,
	);
	const outcome = await releaseOnForge(target, { label, me });
	if (outcome.kind === "refused") {
		throw new HandoffRefusal(
			`release of ${issue.id} refused: ${outcome.reason}`,
			outcome.errorCode ?? "refused",
		);
	}
	const left =
		outcome.assignees.length > 0
			? `still assigned to ${outcome.assignees.join(", ")}, label kept`
			: "nobody assigned, label removed";
	console.error(`Released ${issue.id}: ${left}.`);
	return { assignees: outcome.assignees, labelKept: outcome.labelKept };
}

/**
 * The work store follows the handoff: the ticket's record is bound, and a
 * released claim of the user's goes back to open. A failure is reported
 * on stderr; the handoff stands.
 */
async function recordInStore(
	config: Config,
	localConfig: LocalConfig,
	issue: SourceIssue,
	left: { assignees: string[]; labelKept: boolean } | undefined,
): Promise<void> {
	const facts = issueFacts(issue, config, localConfig);
	await recordHandoff(
		config,
		localConfig,
		left
			? releasedFacts(
					facts,
					left,
					todoStatusOf(config),
					getUserIdentities(config, localConfig),
				)
			: facts,
		left !== undefined,
	);
}

async function handoff(): Promise<void> {
	const argv = process.argv.slice(2);
	if (argv.includes("--help") || argv.includes("-h")) {
		console.log(HELP);
		return;
	}
	const args = parseHandoffArgs(argv);
	const config = await loadConfig();
	const localConfig = await loadLocalConfig();
	const ticket = resolveTicketInput(config, args.ticket as string);
	// A ticket whose work-store record is bound to another source is not
	// this workspace's to hand off (work-store spec §7)
	const crossed = await crossSourceOf(config, ticket, "handoff");
	if (crossed) throw new HandoffRefusal(`${ticket}: ${crossed}`);
	const [me] = getUserIdentities(config, localConfig);
	if (!me) {
		throw new HandoffRefusal(
			"no current user to sign the handoff: set current_user in local.toon.",
			"not_found",
		);
	}
	if (args.release) {
		if (!sourceCapabilities(config).claims) {
			throw new HandoffRefusal(
				"--release: this source has no claim to release (no in-progress label is mapped).",
			);
		}
		const held = (await holdingOrder(ticket))?.id;
		if (held) {
			throw new HandoffRefusal(
				`--release: work order ${held} holds ${ticket}; hand the order off with 'ttt order export ${held} --handoff' instead.`,
			);
		}
	}

	// The risk goes into the orders after the post: they must read before it
	if (args.risk !== undefined) await listOrders();

	const block = await buildHandoff(args, ticket, me, config);
	const body = handoffBody(block);
	const digest = digestOf(body);

	if (args.dryRun) {
		printPreview(args, "handoff", body, digest, block.at);
		result({
			ticket,
			dryRun: true,
			posted: false,
			digest,
			at: block.at,
			body,
			handoff: block,
		});
		return;
	}
	checkDigest(args.digest, digest);

	const adapter = createAdapter(config);
	const issue = await adapter.searchIssue(ticket);
	if (!issue) {
		throw new HandoffRefusal(`${ticket} not found at the source.`, "not_found");
	}
	const already = handoffsOf(issue, config).some((h) => sameMarker(h, block));
	const mine = isMine({ assignees: issue.assignees }, { identities: [me] });
	if (args.release && !mine && !already) {
		throw new HandoffRefusal(
			`--release: ${ticket} is not assigned to ${me}, so there is no claim to release.`,
		);
	}
	// Release first, so a block that says "released" is posted only after
	// the release read its own result back; a refused release posts nothing
	const left =
		args.release && mine ? await release(config, issue, me) : undefined;
	if (already) {
		await recordInStore(config, localConfig, issue, left);
		if (block.risk) await recordPostedRisk(config, adapter, issue.id);
		console.error(
			`${ticket}: this handoff (head ${block.head.slice(0, 12)}, same next step) is posted already; nothing posted.`,
		);
		result({
			ticket,
			posted: false,
			alreadyPosted: true,
			digest,
			at: block.at,
			released: args.release && mine,
			handoff: block,
		});
		return;
	}
	const posted = await adapter.addComment(issue.sourceId, body);
	if (!posted.success) {
		// The release stands at the source: the store follows it
		if (left) await recordInStore(config, localConfig, issue, left);
		throw new HandoffRefusal(
			args.release
				? `released; handoff not posted: preview again without --release (${posted.error})`
				: `posting the handoff failed: ${posted.error}`,
			writeErrorCode(posted),
		);
	}
	await recordInStore(config, localConfig, issue, left);
	if (block.risk) await recordPostedRisk(config, adapter, issue.id);
	console.error(`${ticket}: handoff posted.`);
	result({
		ticket,
		posted: true,
		digest,
		at: block.at,
		released: args.release && mine,
		handoff: block,
	});
}

if (import.meta.main || process.argv[1]?.endsWith("handoff.js")) {
	handoff().catch((error) => reportError(error, "Error: "));
}
