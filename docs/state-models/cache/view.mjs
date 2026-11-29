// Chart words for CycleCache.tla.
const local = {
	absent: "not cached",
	pending: "to do",
	"in-progress": "in progress",
	"in-review": "in review",
};
const source = {
	Todo: "Todo",
	InProgress: "In Progress",
	Review: "Review",
	Done: "Done",
};
const running = (v) =>
	Object.entries(v.pc)
		.filter(([, pc]) => pc !== "idle" && pc !== "done")
		.map(
			([p, pc]) =>
				`${p} ${pc === "read" ? "has read cycle.toon" : pc === "checked" ? "asked the source" : pc === "wrote" ? "wrote its claim" : "fetched"}`,
		);

export const title = "cycle.toon shared by two ttt processes";

export const state = (v) => {
	const parts = [
		`t1 ${local[v.cache.t1]} here, ${source[v.remote.t1]} at the source`,
		`t2 ${local[v.cache.t2]} here, ${source[v.remote.t2]} at the source`,
	];
	const busy = running(v);
	if (v.pc2 === "checked") busy.push("machine 2 asked the source");
	if (v.pc2 === "wrote") busy.push("machine 2 wrote its claim");
	if (v.asg?.t1?.length > 0) busy.push(`t1 assigned to ${v.asg.t1.join(", ")}`);
	if (busy.length > 0) parts.push(busy.join(", "));
	return parts.join(" / ");
};

export const step = (action, from, to) => {
	const who = Object.keys(to.pc).find((p) => to.pc[p] !== from.pc[p]) ?? "";
	switch (action) {
		case "Start":
			return `${who} starts and reads cycle.toon`;
		case "ClaimCheck":
			return `${who} (ttt claim) asks the source`;
		case "ClaimWrite":
			return `${who} (ttt claim) writes cycle.toon`;
		case "SyncFetch":
			return `${who} (ttt sync) fetches the source`;
		case "SyncWrite":
			return `${who} (ttt sync) writes cycle.toon`;
		case "SyncOneFails":
			return `${who} (ttt sync t1) lookup fails`;
		case "ClaimVerify":
			return `${who} (ttt claim) reads the issue again`;
		case "SecondClaim":
			return "machine 2 claims t1 from its own cycle.toon";
		case "SecondCheck":
			return "machine 2 (ttt claim) asks the source";
		case "SecondWrite":
			return "machine 2 (ttt claim) adds the label and itself";
		case "SecondVerify":
			return "machine 2 (ttt claim) reads the issue again";
		case "OthersReview":
			return "someone sends t1 to review";
		case "AllDone":
			return null;
		default:
			return action;
	}
};
