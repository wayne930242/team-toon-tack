// Chart words for OrderTransfer.tla.
const copy = (v, c) => {
	if (!v.present[c]) return `${c} has no copy`;
	const writes = v.content[c].length
		? ` holding ${v.content[c].map((w) => `w${w}`).join("+")}`
		: "";
	return `${c} ${v.handedOff[c] ? "read-only" : "writes"}${writes}`;
};

export const title = "Who writes the work order";

const prBlock = (v) =>
	v.pr.from === "none"
		? ""
		: ` / PR: ${v.pr.from}'s rev ${v.pr.rev}${v.pr.handedOff ? " handoff" : ""}`;

export const state = (v) => `${copy(v, "A")} / ${copy(v, "B")}${prBlock(v)}`;

const who = (from, to) =>
	["A", "B"].find(
		(c) =>
			JSON.stringify(from.content[c]) !== JSON.stringify(to.content[c]) ||
			from.handedOff[c] !== to.handedOff[c] ||
			from.present[c] !== to.present[c] ||
			from.rev[c] !== to.rev[c],
	) ?? "";

const exporter = (from, to) =>
	to.blocks.find(
		(b) => !from.blocks.some((o) => JSON.stringify(o) === JSON.stringify(b)),
	)?.from ?? "";

export const step = (action, from, to) => {
	const c =
		action === "ExportPlain"
			? exporter(from, to)
			: action === "PrExportPlain"
				? to.pr.from
				: who(from, to);
	switch (action) {
		case "Write":
			return `${c} changes the order`;
		case "ExportHandoff":
			return `${c} exports --handoff`;
		case "ExportPlain":
			return `${c} exports a copy (no --handoff)`;
		case "ImportBlock":
			return `${c} imports a block`;
		case "ImportBlockForced":
			return `${c} imports a block with --force`;
		case "Reclaim":
			return `${c} reclaims`;
		case "PrExportHandoff":
			return `${c} exports --handoff --to-pr`;
		case "PrExportPlain":
			return `${c} exports --to-pr (no --handoff)`;
		case "PrImport":
			return `${c} imports --from-pr`;
		case "PrImportForced":
			return `${c} imports --from-pr --force`;
		default:
			return action;
	}
};
