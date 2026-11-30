// Chart words for OrderClose.tla.
const order = { "in-review": "in review", returned: "returned", done: "done" };
const source = {
	Review: "Review",
	InProgress: "In Progress",
	Testing: "Testing",
	Done: "Done",
};
const ticket = (v, t) =>
	`${t} ${order[v.ostate[t]]} in the order, ${source[v.remote[t]]} at the source${v.comments[t] ? `, ${v.comments[t]} comment${v.comments[t] > 1 ? "s" : ""}` : ""}`;
const runs = (v) =>
	Object.entries(v.pc)
		.filter(([, pc]) => pc !== "idle" && pc !== "exited")
		.map(([r, pc]) =>
			`${r} at ${pc} ${pc === "finish" ? "" : ["t1", "t2"][v.at[r] - 1]}`.trim(),
		);
export const title = "ttt order close --merged";
export const state = (v) => {
	const busy = runs(v);
	return `${v.stage}: ${ticket(v, "t1")}; ${ticket(v, "t2")}${busy.length ? `; ${busy.join(", ")}` : ""}`;
};
export const group = (v) => v.stage;
export const colors = { sealed: "orange", merged: "purple", closed: "teal" };
const run = (from, to) =>
	Object.keys(to.pc).find(
		(r) => from.pc[r] !== to.pc[r] || from.at[r] !== to.at[r],
	) ?? "";
export const step = (action, from, to) => {
	const r = run(from, to);
	const t = r ? ["t1", "t2"][from.at[r] - 1] : "";
	switch (action) {
		case "Start":
			return `${r} starts: close --merged`;
		case "Lookup":
			return `${r} reads ${t} at the source`;
		case "Complete":
			return `${r} completes ${t}`;
		case "CompleteFails":
			return `${r}: completing ${t} fails`;
		case "Comment":
			return `${r} comments on ${t}`;
		case "CommentFails":
			return `${r}: the comment on ${t} fails`;
		case "Mark":
			return `${r} marks ${t} done in the order`;
		case "Finish":
			return `${r} finishes`;
		case "Crash":
			return `${r} dies`;
		case "Rerun":
			return `${r} is run again`;
		case "SyncUpdate":
			return "ttt sync --update";
		case "OthersMove":
			return "someone moves t1 back to In Progress";
		case "DoneOutside":
			return "someone runs ttt done t1";
		default:
			return action;
	}
};
