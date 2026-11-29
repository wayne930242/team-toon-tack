// Configs of OrderSeal.tla; docs/state-models/run.mjs writes cfg/*.cfg from them.
export const spec = "OrderSeal.tla";
export const deadlock = false;
export const invariants = [
	"TypeOK",
	"SealedBatchReviewed",
	"SealMatchesHeads",
	"SealMatchesBatch",
	"ReviewFreshAfterSeal",
	"MergeMatchesTickets",
];
const FIXES = ["S1", "S2", "S3", "S4"];
const ALL = `{${FIXES.map((f) => `"${f}"`).join(", ")}}`;
const without = (fix) =>
	`{${FIXES.filter((f) => f !== fix)
		.map((f) => `"${f}"`)
		.join(", ")}}`;

export const base = {
	T: '{"t1", "t2"}',
	Pushes: "TRUE",
	Fixes: "{}",
	Mutations: "{}",
};

export const configs = [
	{
		name: "small",
		note: "One ticket, no fix pushed after review: the chart to confirm.",
		constants: { T: '{"t1"}', Pushes: "FALSE" },
		expect:
			"breaks SealMatchesHeads SealMatchesBatch ReviewFreshAfterSeal MergeMatchesTickets",
	},
	{
		name: "two-tickets",
		note: "Two tickets; a fix can be pushed after the review.",
		constants: {},
		expect:
			"breaks SealMatchesHeads SealMatchesBatch ReviewFreshAfterSeal MergeMatchesTickets",
	},
	{
		name: "fixed",
		note: "S1 to S4 on.",
		constants: { Fixes: ALL },
		expect: "holds",
	},
	...[
		["S1", "SealMatchesHeads"],
		["S2", "SealMatchesBatch"],
		["S3", "ReviewFreshAfterSeal"],
		["S4", "MergeMatchesTickets"],
	].map(([fix, rule]) => ({
		name: `without/${fix}`,
		note: `Every fix but ${fix}.`,
		constants: { Fixes: without(fix) },
		expect: `breaks ${rule}`,
	})),
	{
		name: "mutation/rework-keeps-seal",
		note: "Wrong code: rework leaves the order sealed.",
		constants: { Fixes: ALL, Mutations: '{"rework-keeps-seal"}' },
		expect: "breaks SealedBatchReviewed",
	},
];
