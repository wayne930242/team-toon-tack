import { TttError } from "../../machine/index.js";
import type { TicketInput } from "../types.js";

export const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
export const PROJECT_IDENTIFIER = /^[a-z][a-z\d]*$/i;
export const WORK_ITEM_IDENTIFIER = /^[a-z][a-z\d]*-\d+$/i;
export const WORKSPACE_SLUG = /^[a-z\d-]+$/;

export function planeTicketInput(input: string): TicketInput {
	const id = input.trim().toUpperCase();
	return WORK_ITEM_IDENTIFIER.test(id)
		? { ok: true, id }
		: { ok: false, reason: "Plane work item ids look like ENG-42" };
}

export const wireId = (project: string, item: string) => `${project}:${item}`;
export function decodeWireId(sourceId: string): {
	project: string;
	item: string;
} {
	const [project, item, extra] = sourceId.split(":");
	if (
		!project ||
		!item ||
		extra !== undefined ||
		!UUID.test(project) ||
		!UUID.test(item)
	) {
		throw new TttError(
			"not_found",
			"Invalid Plane source id; run 'ttt sync <id>'.",
		);
	}
	return { project, item };
}
