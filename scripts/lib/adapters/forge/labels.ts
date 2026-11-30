import { gitlabOk } from "../gitlab-types.js";
import type { ForgeRepo } from "./ticket-ref.js";
import { expectOk, type ForgeTransport, fetchAllPages } from "./transport.js";

export interface ForgeLabel {
	id: string;
	name: string;
	color: string;
	description: string;
}

export interface LabelEdit {
	name?: string;
	color?: string;
	description?: string;
}

export const NEUTRAL_COLOR = "#ededed";

export function labelColor(input: string): string {
	if (!/^#?[a-f\d]{6}$/i.test(input))
		throw new Error("Label color must be six hex digits, with or without #.");
	return `#${input.replace(/^#/, "").toLowerCase()}`;
}

export function findLabel(labels: ForgeLabel[], name: string) {
	return labels.find(
		(label) => label.name.toLowerCase() === name.toLowerCase(),
	);
}

/** Normalize the two REST representations before displaying or saving them. */
function decodeLabel(raw: unknown): ForgeLabel {
	if (
		!raw ||
		typeof raw !== "object" ||
		!("id" in raw) ||
		typeof raw.id !== "number" ||
		!("name" in raw) ||
		typeof raw.name !== "string" ||
		!("color" in raw) ||
		typeof raw.color !== "string"
	)
		throw new Error("Forge returned an invalid label.");
	return {
		id: String(raw.id),
		name: raw.name,
		color: labelColor(raw.color),
		description:
			"description" in raw && typeof raw.description === "string"
				? raw.description
				: "",
	};
}

export class ForgeLabelApi {
	constructor(
		private readonly repo: ForgeRepo,
		private readonly transport: ForgeTransport,
	) {}
	private get base() {
		return this.repo.provider === "github"
			? `repos/${this.repo.project}/labels`
			: `projects/${encodeURIComponent(this.repo.project)}/labels`;
	}
	async list(): Promise<ForgeLabel[]> {
		return (
			await fetchAllPages(this.transport, this.base, "listing labels")
		).map(decodeLabel);
	}
	private async write(
		method: string,
		path: string,
		fields: LabelEdit & { new_name?: string },
	) {
		const body = { ...fields };
		if (fields.color !== undefined) {
			const color = labelColor(fields.color);
			body.color = this.repo.provider === "github" ? color.slice(1) : color;
		}
		const response = await this.transport.request(method, path, body);
		const what = method === "POST" ? "creating a label" : "editing a label";
		return decodeLabel(
			this.repo.provider === "gitlab"
				? gitlabOk(response, what)
				: expectOk(response, what, "GitHub"),
		);
	}
	create(name: string, color: string, description: string) {
		return this.write("POST", this.base, { name, color, description });
	}
	edit(current: ForgeLabel, changes: LabelEdit) {
		if (this.repo.provider === "gitlab") {
			const { name, ...fields } = changes;
			// GitLab requires new_name or color even for a description change.
			return this.write("PUT", `${this.base}/${current.id}`, {
				...fields,
				...(name !== undefined
					? { new_name: name }
					: !fields.color
						? { color: current.color }
						: {}),
			});
		}
		if ([".", ".."].includes(current.name))
			throw new Error(
				"GitHub cannot address this label by a URL path segment.",
			);
		return this.write(
			"PATCH",
			`${this.base}/${encodeURIComponent(current.name)}`,
			changes,
		);
	}
}
