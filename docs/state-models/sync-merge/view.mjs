// Chart words for SyncMerge.tla.
const local = {
	pending: "to do",
	"in-progress": "in progress",
	"in-review": "in review",
	completed: "completed",
};
const source = {
	Backlog: "Backlog",
	Todo: "Todo",
	InProgress: "In Progress",
	Review: "Review",
	Done: "Done",
};
const syncAt = {
	idle: "",
	read: "sync has read cycle.toon",
	pushed: "sync has pushed",
	fetched: "sync has fetched",
	done: "",
};

export const title = "One ticket through one ttt sync";

export const state = (v) => {
	const here = v.cache.present
		? `${local[v.cache.local]} here (saw ${source[v.cache.seen]})${v.cache.est > 0 ? ", estimated" : ""}`
		: "not cached";
	const parts = [here, `${source[v.remote]} at the source`];
	if (syncAt[v.spc]) parts.push(syncAt[v.spc]);
	if (v.spc === "done") parts.push("synced");
	return parts.join(" / ");
};

export const step = (action, from, to) => {
	switch (action) {
		case "SyncRead":
			return "ttt sync starts and reads cycle.toon";
		case "SyncPush":
			if (to.pushed === "failed") return "the source refuses the push";
			if (to.pushed === "ok" && from.pushed !== "ok") {
				return to.reopened && !from.reopened
					? "sync --update pushes, reopening a closed ticket"
					: "sync --update pushes";
			}
			return from.remote === "Done"
				? "closed at the source: nothing to push"
				: "nothing to push";
		case "SyncFetch":
			return to.fetched === "none"
				? "the fetch leaves the ticket out"
				: "sync fetches the ticket";
		case "SyncWrite":
			return "sync writes cycle.toon";
		case "CmdRun":
			return "another ttt command writes the ticket";
		case "OthersMove":
			return `someone moves it to ${source[to.remote]}`;
		case "Finished":
			return null;
		default:
			return action;
	}
};
