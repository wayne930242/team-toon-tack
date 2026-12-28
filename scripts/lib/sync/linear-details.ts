import type { LinearClient } from "@linear/sdk";
import type { Attachment, Comment } from "../../utils.js";
import {
	clearIssueImages,
	downloadLinearImage,
	isLinearImageUrl,
} from "../files.js";
import { withRetry } from "../retry.js";
import { downloadEmbeddedImages } from "./images.js";
import type { Listed, TicketRead } from "./run.js";

interface IssueDetails {
	id: string;
	identifier: string;
	title: string;
	description?: string | null;
	priority: number;
	url: string;
	createdAt?: string;
	state: { name: string; type: string } | null;
	parent: { identifier: string } | null;
	assignee: { email: string } | null;
	labels: { nodes: { name: string }[] };
	attachments: {
		nodes: {
			id: string;
			title: string;
			url: string;
			sourceType?: string | null;
		}[];
	};
	comments: {
		nodes: {
			id: string;
			body: string;
			createdAt: string;
			user: { id: string; displayName: string; email: string } | null;
		}[];
	};
}

// Keep Linear's default first page (50) for each relation, just as the SDK
// reads did. A small outer batch bounds the nested query's complexity.
const BATCH_SIZE = 10;
const DETAILS = `query syncDetails($ids: [ID!]!, $first: Int!) {
	issues(filter: {id: {in: $ids}}, first: $first, includeArchived: true) {
		nodes {
			id identifier title description priority url createdAt
			state { name type } parent { identifier } assignee { email }
			labels(first: 50) { nodes { name } }
			attachments(first: 50) { nodes { id title url sourceType } }
			comments(first: 50) { nodes { id body createdAt user { id displayName email } } }
		}
	}
}`;

/** An issue the sync will read: its identifier and Linear's own id. */
export interface ListedIssue extends Listed {
	sourceId: string;
	/** Its workflow state, on the one a single-ticket sync looked up */
	stateId?: string;
}

/** Each issue whole, read in batches; files only for the ones whose content is asked for. */
export async function* readIssueBatches(
	client: LinearClient,
	nodes: ListedIssue[],
	outputPath: string,
): AsyncGenerator<TicketRead> {
	for (let start = 0; start < nodes.length; start += BATCH_SIZE) {
		const batch = nodes.slice(start, start + BATCH_SIZE);
		const ids = batch.map((n) => n.sourceId);
		process.stderr.write(
			`Fetching issue details ${start + 1}–${start + batch.length}/${nodes.length}...\n`,
		);
		const readAt = Date.now();
		const { data } = await withRetry(
			() =>
				client.client.rawRequest<
					{ issues: { nodes: IssueDetails[] } },
					{ ids: string[]; first: number }
				>(DETAILS, { ids, first: ids.length }),
			{ label: "fetch issue details" },
		);
		if (!data) throw new Error("Linear returned no data for the issue batch.");
		const byId = new Map(data.issues.nodes.map((issue) => [issue.id, issue]));
		for (const node of batch) {
			const issue = byId.get(node.sourceId);
			// A ticket removed between listing and hydration is not a complete read.
			if (!issue) throw new Error(`Could not read ${node.id} during sync.`);
			yield {
				issue: {
					id: issue.identifier,
					sourceId: issue.id,
					title: issue.title,
					description: issue.description ?? undefined,
					status: issue.state?.name ?? "Unknown",
					statusType: issue.state?.type,
					createdAt: issue.createdAt,
					assignees: issue.assignee?.email ? [issue.assignee.email] : [],
					priority: issue.priority,
					labels: issue.labels.nodes.map((l) => l.name),
					url: issue.url,
					parentIssueId: issue.parent?.identifier,
				},
				readAt,
				content: () => readIssueContent(issue, outputPath),
			};
		}
	}
}

async function readIssueContent(issue: IssueDetails, outputPath: string) {
	await clearIssueImages(outputPath, issue.identifier);
	const attachments: Attachment[] = [];
	for (const a of issue.attachments.nodes) {
		const attachment: Attachment = {
			...a,
			sourceType: a.sourceType ?? undefined,
		};
		if (isLinearImageUrl(a.url)) {
			const localPath = await downloadLinearImage(
				a.url,
				issue.identifier,
				a.id,
				outputPath,
			);
			if (localPath) attachment.localPath = localPath;
		}
		attachments.push(attachment);
	}
	const comments: Comment[] = issue.comments.nodes.map((c) => ({
		id: c.id,
		body: c.body,
		createdAt: new Date(c.createdAt).toISOString(),
		user: c.user?.displayName ?? c.user?.email,
		authorId: c.user?.id,
	}));
	await downloadEmbeddedImages(
		[issue.description ?? undefined, ...comments.map((c) => c.body)],
		issue.identifier,
		attachments,
		outputPath,
		downloadLinearImage,
		"Embedded",
		"description",
		isLinearImageUrl,
	);
	return { attachments, comments };
}
