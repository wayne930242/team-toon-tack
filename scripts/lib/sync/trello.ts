/**
 * `ttt sync` on Trello: the adapter sync's phases (push, fetch, convert,
 * merge, save), with the board standing in for the cycle and each card's
 * attachments and embedded images downloaded.
 */
import type { Config, LocalConfig } from "../../utils.js";
import { downloadTrelloFile } from "../files.js";
import { syncThroughAdapter } from "./adapter.js";
import { downloadEmbeddedImages } from "./images.js";
import type { SyncOptions } from "./merge.js";

export async function syncTrello(
	config: Config,
	localConfig: LocalConfig,
	options: SyncOptions,
) {
	const trelloCredentials = {
		apiKey: config.source?.trello?.apiKey ?? process.env.TRELLO_API_KEY,
		token: config.source?.trello?.token ?? process.env.TRELLO_TOKEN,
	};
	const downloadTrelloAttachment = (
		url: string,
		issueId: string,
		attachmentId: string,
		outputDir: string,
	) =>
		downloadTrelloFile(
			url,
			issueId,
			attachmentId,
			outputDir,
			trelloCredentials,
		);

	return syncThroughAdapter(config, localConfig, options, {
		sourceName: "Trello",
		sourceType: "trello",
		noun: { one: "card", many: "cards" },
		connectionHelp: [
			"Check your TRELLO_API_KEY and TRELLO_TOKEN environment variables.",
		],
		// Trello has no cycle: the board stands in for it
		cycleOf: (teamId, teamName) => ({
			cycleId: teamId,
			cycleName: teamName ?? "Board",
		}),
		downloadFiles: async (issue, full, attachments, comments, outputPath) => {
			for (const attachment of attachments) {
				const localPath = await downloadTrelloAttachment(
					attachment.url,
					issue.id,
					attachment.id,
					outputPath,
				);
				if (localPath) {
					attachment.localPath = localPath;
				}
			}

			await downloadEmbeddedImages(
				[
					full?.description ?? issue.description,
					...comments
						.map((comment) => comment.body)
						.filter((body): body is string => Boolean(body)),
				],
				issue.id,
				attachments,
				outputPath,
				downloadTrelloAttachment,
				"Trello",
				"trello",
			);
		},
	});
}
