import path from "node:path";
import type { Attachment } from "../../../utils.js";
import { classify } from "../../machine/index.js";
import type { PlaneAdapter } from "../plane-adapter.js";
import type {
	SourceAttachment,
	SourceImageRef,
	SourceIssue,
} from "../types.js";
import { decodeWireId, UUID, WORK_ITEM_IDENTIFIER } from "./ids.js";
import { fetchStorage } from "./net.js";
import type { PlaneAttachment } from "./types.js";
import { displayDeep, PLANE_API_ORIGIN, strict } from "./urls.js";

const MAX_TICKET_FILES = 20;
const MAX_SYNC_FILES = 200;

const v1 = (path: string) => path.replace(/^\/api\/v2\//, "/api/v1/");
const suffix = (title: string, mime?: string): string => {
	const imageType = mime
		?.match(/^image\/(png|jpeg|gif|webp|svg\+xml|avif)(?:;|$)/i)?.[1]
		?.toLowerCase();
	if (imageType)
		return imageType === "jpeg"
			? "jpg"
			: imageType === "svg+xml"
				? "svg"
				: imageType;
	return title.match(/\.([a-z\d]{1,10})$/i)?.[1]?.toLowerCase() ?? "bin";
};

interface FileRef {
	attachment: SourceAttachment;
	resolve?: () => Promise<string | undefined>;
}

function imageFile(
	adapter: PlaneAdapter,
	ref: SourceImageRef,
	index: number,
): FileRef {
	const id = `embedded_${index}`;
	const attachment = {
		id,
		title: id,
		url: ref.display,
		sourceType: "embedded",
	};
	if (ref.kind === "external") return { attachment };
	if (ref.kind === "attachment")
		return {
			attachment,
			resolve: () => adapter.transport.location(v1(ref.path)),
		};
	return {
		attachment,
		resolve: async () =>
			(
				await adapter.transport.get<{ asset_url?: string }>(
					`${v1(adapter.root)}assets/${ref.id}/`,
				)
			).asset_url,
	};
}

export function downloadPlaneFiles(adapter: PlaneAdapter) {
	let attempted = 0;
	return async (
		issue: SourceIssue,
		full: SourceIssue | null,
		attachments: Attachment[],
		_comments: unknown[],
		output: string,
	): Promise<void> => {
		if (!full) return;
		const { project, item } = decodeWireId(full.sourceId);
		const base = `${adapter.itemPath(project, item)}attachments/`;
		const files = await adapter.transport.listAll<PlaneAttachment>(base, {
			is_uploaded: true,
		});
		const refs: FileRef[] = [];
		const localPaths = new Map<string, string>();
		for (const file of files) {
			if (!UUID.test(file.id)) continue;
			const url = `${base}${file.id}/`;
			refs.push({
				attachment: displayDeep(
					{
						id: file.id,
						title: file.attributes?.name ?? file.name ?? file.id,
						url: `${PLANE_API_ORIGIN}${url}`,
						sourceType: "attachment",
					},
					adapter.policy,
				),
				resolve: () => adapter.transport.location(v1(url)),
			});
		}
		for (const [index, ref] of (full.imageRefs ?? []).entries())
			refs.push(imageFile(adapter, ref, index + 1));
		let perTicket = 0;
		for (const { attachment, resolve } of refs) {
			const entry: Attachment = { ...attachment };
			attachments.push(entry);
			if (!resolve || !WORK_ITEM_IDENTIFIER.test(issue.id)) continue;
			const warning = (reason: string) =>
				console.warn(
					`Failed to download file ${strict(entry.url)}: ${strict(reason)}`,
				);
			const identity = v1(entry.url);
			const already = localPaths.get(identity);
			if (already) {
				entry.localPath = already;
				continue;
			}
			if (perTicket >= MAX_TICKET_FILES || attempted >= MAX_SYNC_FILES) {
				warning("Plane file download limit reached");
				continue;
			}
			attempted++;
			perTicket++;
			try {
				const url = await resolve();
				if (!url) {
					warning("Plane did not return a storage target");
					continue;
				}
				const download = await fetchStorage(url, (mime) =>
					path.join(
						output,
						`${issue.id}_${entry.id}.${suffix(entry.title, mime)}`,
					),
				);
				if (download.ok) {
					entry.localPath = download.path;
					localPaths.set(identity, download.path);
				} else warning(download.reason);
			} catch (error) {
				const { code, message } = classify(error);
				if (code === "auth" || code === "network") throw error;
				warning(message);
			}
		}
	};
}
