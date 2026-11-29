/**
 * Download images embedded in a ticket's description and comments next to
 * its attachments, so an agent can read them offline.
 */

import type { Attachment } from "../../utils.js";
import { extractImageUrls } from "../files.js";

export async function downloadEmbeddedImages(
	texts: Array<string | undefined>,
	issueId: string,
	attachments: Attachment[],
	outputDir: string,
	downloadFile: (
		url: string,
		issueId: string,
		attachmentId: string,
		outputDir: string,
	) => Promise<string | undefined>,
	titlePrefix: string,
	sourceType: string,
	filterUrl?: (url: string) => boolean,
): Promise<void> {
	let imageIndex = 0;

	for (const text of texts) {
		if (!text) continue;

		for (const url of extractImageUrls(text)) {
			if (filterUrl && !filterUrl(url)) continue;
			if (attachments.some((a) => a.url === url)) continue;

			const attachmentId = `${titlePrefix.toLowerCase()}_${imageIndex++}`;
			const localPath = await downloadFile(
				url,
				issueId,
				attachmentId,
				outputDir,
			);

			if (localPath) {
				attachments.push({
					id: attachmentId,
					title: `${titlePrefix} Image`,
					url,
					sourceType,
					localPath,
				});
			}
		}
	}
}
