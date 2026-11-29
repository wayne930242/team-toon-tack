// Configs of SyncMerge.tla; docs/state-models/run.mjs writes cfg/*.cfg from them.
export const spec = "SyncMerge.tla";
export const invariants = [
	"TypeOK",
	"NoLostLocalWrite",
	"IntentKept",
	"ClosedStaysClosed",
];

const ALL = ["M1", "M2", "M3"];
const set = (fixes) => `{${fixes.map((f) => `"${f}"`).join(", ")}}`;
const q = (s) => `"${s}"`;

export const base = {
	Mode: q("local"),
	InitLocal: q("pending"),
	InitSeen: q("Todo"),
	InitRemote: q("Todo"),
	InitEst: "0",
	Cmd: q("none"),
	Update: "FALSE",
	PushFails: "FALSE",
	Others: "FALSE",
	Fixes: "{}",
};

const ticket = (local, seen, remote = seen) => ({
	InitLocal: q(local),
	InitSeen: q(seen),
	InitRemote: q(remote),
});

const families = [
	{
		name: "small",
		note: "One plain sync of a Todo ticket, nothing else: the chart to confirm.",
		constants: {},
		today: "holds",
	},
	{
		name: "estimate-unfetched",
		note: "A-F005, second variant: ttt estimate on a Backlog ticket the filter leaves out, while the sync runs.",
		constants: {
			Mode: q("remote"),
			...ticket("pending", "Backlog"),
			Cmd: q("estimate"),
		},
		today: "breaks NoLostLocalWrite",
	},
	{
		name: "clear-estimate",
		note: "ttt estimate --clear on a fetched ticket while the sync runs.",
		constants: {
			Mode: q("remote"),
			...ticket("pending", "Todo"),
			InitEst: "1",
			Cmd: q("clear"),
		},
		today: "breaks NoLostLocalWrite",
	},
	{
		name: "claim-unfetched",
		note: "A-F005, first variant: ttt claim on a Backlog ticket the filter leaves out, while the sync runs.",
		constants: {
			Mode: q("remote"),
			...ticket("pending", "Backlog"),
			Cmd: q("claim"),
		},
		today: "holds",
	},
	{
		name: "push-failed",
		note: "A-F006, first variant: a local completion in review at the source, its Done push refused.",
		constants: {
			...ticket("completed", "Review"),
			Update: "TRUE",
			PushFails: "TRUE",
		},
		today: "holds",
	},
	{
		name: "review-refused",
		note: "A-F006, second variant: a local completion; someone moves the ticket at the source (to review, or anywhere open); the Done push is refused.",
		constants: {
			...ticket("completed", "InProgress"),
			Update: "TRUE",
			PushFails: "TRUE",
			Others: "TRUE",
		},
		today: "breaks IntentKept",
	},
	{
		name: "local-work",
		note: "A local claim waiting for --update; someone may move the ticket; ttt done may land during the sync; the push may fail.",
		constants: {
			...ticket("in-progress", "Todo"),
			Cmd: q("complete"),
			Update: "TRUE",
			PushFails: "TRUE",
			Others: "TRUE",
		},
		today: "breaks IntentKept, ClosedStaysClosed",
	},
	{
		name: "push-after-closed",
		note: "A-F014: a local claim waiting for --update; someone closes the ticket at the source before the push.",
		constants: {
			...ticket("in-progress", "Todo"),
			Update: "TRUE",
			Others: "TRUE",
		},
		today: "breaks ClosedStaysClosed",
	},
	{
		name: "remote-work",
		note: "Remote mode: ttt done may land during the sync; someone may move the ticket.",
		constants: {
			Mode: q("remote"),
			...ticket("in-progress", "InProgress"),
			Cmd: q("complete"),
			Others: "TRUE",
		},
		today: "holds",
	},
];

export const configs = [
	...families.map((f) => ({
		name: f.name,
		note: f.note,
		constants: f.constants,
		expect: f.today,
	})),
	...families
		.filter((f) => f.name !== "small")
		.map((f) => ({
			name: `fixed-${f.name}`,
			note: `${f.note} M1, M2, and M3 on: the code since the sync-merge design.`,
			constants: { ...f.constants, Fixes: set(ALL) },
			expect: "holds",
		})),
	...[
		["M1", "estimate-unfetched", "NoLostLocalWrite"],
		["M1", "clear-estimate", "NoLostLocalWrite"],
		["M2", "review-refused", "IntentKept"],
		["M3", "push-after-closed", "ClosedStaysClosed"],
	].map(([fix, family, rule]) => ({
		name: `without/${fix}-${family}`,
		note: `Every fix but ${fix}, family ${family}.`,
		constants: {
			...families.find((f) => f.name === family).constants,
			Fixes: set(ALL.filter((x) => x !== fix)),
		},
		expect: `breaks ${rule}`,
	})),
];
