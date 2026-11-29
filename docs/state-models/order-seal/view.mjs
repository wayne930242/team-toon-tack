// Chart words for OrderSeal.tla.
const short = {
	none: "not in it",
	"in-progress": "in progress",
	"in-review": "in review",
	dropped: "dropped",
	returned: "returned",
	done: "done",
};
const ticket = (v, t) => {
	const s = v.state[t];
	if (s === "none") return `${t} not in it`;
	const head = v.head[t] === "none" ? "" : ` @${v.head[t]}`;
	const stale =
		v.reviewHead[t] !== "none" && v.reviewHead[t] !== v.head[t]
			? " (review stale)"
			: v.reviewHead[t] === "none"
				? ""
				: " (reviewed)";
	const behind =
		v.code[t] !== v.head[t] && v.head[t] !== "none" ? ", branch moved" : "";
	return `${t} ${short[s]}${head}${stale}${behind}`;
};
export const title = "Work order seal and close";
export const state = (v) => {
	const gate =
		v.stage === "sealed"
			? ` gated on ${Object.entries(v.gated)
					.map(([t, h]) => (h === "out" ? `${t} out` : `${t} ${h}`))
					.join(", ")}`
			: "";
	return `${v.stage}${gate}: ${Object.keys(v.state)
		.sort()
		.map((t) => ticket(v, t))
		.join("; ")}`;
};
export const group = (v) => v.stage;
export const colors = {
	open: "blue",
	sealed: "orange",
	merged: "purple",
	closed: "teal",
};
const changed = (from, to) =>
	Object.keys(to.state).find(
		(t) =>
			from.state[t] !== to.state[t] ||
			from.head[t] !== to.head[t] ||
			from.code[t] !== to.code[t] ||
			from.reviewHead[t] !== to.reviewHead[t],
	) ?? "";
export const step = (action, from, to) => {
	const t = changed(from, to);
	switch (action) {
		case "Claim":
			return `ttt claim ${t} --order`;
		case "Push":
			return `a worker pushes a fix to ${t}`;
		case "SetHead":
			return `ttt order set ${t} --head`;
		case "SetReview":
			return `ttt order set ${t} --review`;
		case "Review":
			return `ttt order review ${t}`;
		case "Seal":
			return "ttt order seal";
		case "Drop":
			return `ttt order drop ${t}`;
		case "Return":
			return `ttt order return ${t}`;
		case "Rework":
			return `ttt order rework ${t}`;
		case "Merge":
			return "the train merges; ttt order close --merged";
		case "CloseTicket":
			return `close completes ${t}`;
		case "Finish":
			return "the order closes";
		default:
			return action;
	}
};
