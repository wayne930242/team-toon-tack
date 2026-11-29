// Chart words for TicketStatus.tla: what the agent sees in cycle.toon and at the source.
const local = {
	pending: "to do here",
	"in-progress": "in progress here",
	"in-review": "in review here",
	completed: "completed here",
};
const source = {
	Todo: "Todo at the source",
	InProgress: "In Progress at the source",
	Testing: "Testing at the source",
	Done: "Done at the source",
};

export const title = "One ticket, local status vs source status";

const waiting = {
	readback: ", ttt done waiting to read back",
	labelled: ", ttt claim added the label",
	verify: ", ttt claim waiting to read back",
};

export const state = (v) =>
	`${local[v.cache]}, ${source[v.remote]}${v.assigned ? ", assigned" : ""}${waiting[v.pc] ?? ""}`;

export const group = (v) =>
	({
		pending: "To do",
		"in-progress": "Working",
		"in-review": "Review",
		completed: "Completed",
	})[v.cache];

export const colors = {
	"To do": "blue",
	Working: "orange",
	Review: "purple",
	Completed: "teal",
};

export const step = (action, _from, to) => {
	switch (action) {
		case "ClaimAccepted":
			return "ttt claim";
		case "ClaimRefused":
			return "ttt claim, the source refuses";
		case "ForgeLabel":
			return "ttt claim adds the in-progress label";
		case "ForgeAssign":
			return "ttt claim adds the claimer";
		case "ForgeAssignDropped":
			return "ttt claim, the claimer is dropped";
		case "ForgeVerify":
			return "ttt claim reads the ticket back";
		case "StatusSetAccepted":
			return "ttt status --set completed";
		case "StatusSetRefused":
			return "ttt status --set completed, the source refuses";
		case "DoneWritten":
			return "ttt done writes the status and the comment";
		case "DoneCommentLost":
			return "ttt done, the comment fails";
		case "DoneRefused":
			return "ttt done, the source refuses";
		case "DoneReadBack":
			return "ttt done reads the ticket back";
		case "DoneReadBackFails":
			return "ttt done, the read-back fails";
		case "Review":
			return "ttt order review";
		case "Sync":
			return "ttt sync";
		case "SyncFails":
			return "ttt sync fails";
		case "SyncUpdate":
			return "ttt sync --update";
		case "SyncUpdatePushRefused":
			return "ttt sync --update, the push is refused";
		case "OthersMove":
			return `someone moves it to ${to.remote}`;
		default:
			return action;
	}
};
