// Configs of OrderClose.tla; docs/state-models/run.mjs writes cfg/*.cfg from them.
export const spec = "OrderClose.tla";
export const deadlock = false;
export const invariants = [
	"TypeOK",
	"DoneInOrderIsDoneAtSource",
	"OneOrderComment",
	"ReturnedUntouched",
	"CleanRunCloses",
	"OnlyWriterCloses",
];

export const base = {
	Runs: '{"r1"}',
	T2Returned: "FALSE",
	LocalMode: "FALSE",
	Strict: "FALSE",
	Failures: "FALSE",
	Crashes: "FALSE",
	Others: "FALSE",
	DoneCmd: "FALSE",
	Fixes: "{}",
	Mutations: "{}",
};

const ALL = '{"K1", "K2"}';

export const configs = [
	{
		name: "small",
		note: "One run, nothing fails: the chart to confirm.",
		constants: {},
		expect: "holds",
	},
	{
		name: "retry",
		note: "Writes fail, the run dies, and it is run again.",
		constants: { Failures: "TRUE", Crashes: "TRUE", T2Returned: "TRUE" },
		expect: "holds",
	},
	{
		name: "blocked",
		note: "strict_review, and someone moves t1 back to work.",
		constants: { Strict: "TRUE", Others: "TRUE" },
		expect: "holds",
	},
	{
		name: "overlap",
		note: "Two close runs overlap on the writer's machine.",
		constants: { Runs: '{"r1", "r2"}' },
		expect: "breaks OneOrderComment",
	},
	{
		name: "local",
		note: "status_source local, then ttt sync --update.",
		constants: { LocalMode: "TRUE" },
		expect: "breaks DoneInOrderIsDoneAtSource",
	},
	{
		name: "fixed-overlap",
		note: "K1: close holds a process lock for the order.",
		constants: { Runs: '{"r1", "r2"}', Crashes: "TRUE", Fixes: ALL },
		expect: "holds",
	},
	{
		name: "fixed-local",
		note: "K2: close completes at the source in local mode too.",
		constants: { LocalMode: "TRUE", Failures: "TRUE", Fixes: ALL },
		expect: "holds",
	},
	{
		name: "done-on-order-ticket",
		note: "D1: ttt done refuses t1 while the unclosed order holds it; the close completes it.",
		constants: { DoneCmd: "TRUE", Fixes: '{"K1", "K2", "D1"}' },
		expect: "holds",
	},
	{
		name: "without/K1",
		constants: { Runs: '{"r1", "r2"}', Fixes: '{"K2"}' },
		expect: "breaks OneOrderComment",
	},
	{
		name: "without/K2",
		constants: { LocalMode: "TRUE", Fixes: '{"K1"}' },
		expect: "breaks DoneInOrderIsDoneAtSource",
	},
	{
		name: "without/D1",
		note: "ttt done completes t1 while the order holds it.",
		constants: { DoneCmd: "TRUE", Fixes: ALL },
		expect: "breaks OnlyWriterCloses",
	},
	{
		name: "mutation/no-marker-check",
		note: "Wrong code: the comment is posted without looking for the marker.",
		constants: {
			Failures: "TRUE",
			Crashes: "TRUE",
			Mutations: '{"no-marker-check"}',
		},
		expect: "breaks OneOrderComment",
	},
	{
		name: "mutation/finish-keeps-merged",
		note: "Wrong code: the run exits without closing the finished order.",
		constants: { Mutations: '{"finish-keeps-merged"}' },
		expect: "breaks CleanRunCloses",
	},
	{
		name: "mutation/close-takes-returned",
		note: "Wrong code: close completes a returned ticket.",
		constants: { T2Returned: "TRUE", Mutations: '{"close-takes-returned"}' },
		expect: "breaks ReturnedUntouched",
	},
];
