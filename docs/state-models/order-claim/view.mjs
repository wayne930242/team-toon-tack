// Chart words for OrderClaim.tla.
const claim = {
	idle: "claim not started",
	checked: "claim checked the order",
	pushed: "claim moved t1 at the source",
	added: "claim added t1 to the order",
	exited: "claim exited",
};
export const title = "ttt claim t1 --order while the order is sealed";
export const state = (v) =>
	`order ${v.stage}${v.inOrder ? " with t1" : ""}, t1 ${v.remote === "Todo" ? "Todo" : "In Progress"} at the source, ${claim[v.pc]}${v.outcome === "none" ? "" : ` (${v.outcome})`}`;
export const step = (action) =>
	({
		Check: "claim checks the order",
		Push: "claim moves t1 to In Progress",
		Add: "claim adds t1 to the order",
		Seal: "another session seals the order",
	})[action] ?? action;
