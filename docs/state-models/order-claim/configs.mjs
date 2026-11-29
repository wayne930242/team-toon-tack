// Configs of OrderClaim.tla; docs/state-models/run.mjs writes cfg/*.cfg from them.
export const spec = "OrderClaim.tla";
export const deadlock = false;
export const invariants = ["RefusedClaimTouchesNothing", "ClaimedIntoOrder"];
export const base = { Sealer: "TRUE", Fixes: "{}", Mutations: "{}" };
export const configs = [
	{
		name: "small",
		note: "Nobody seals: the chart to confirm.",
		constants: { Sealer: "FALSE" },
		expect: "holds",
	},
	{
		name: "seal-races",
		note: "Another session seals the order while the claim runs.",
		constants: {},
		expect: "breaks RefusedClaimTouchesNothing",
	},
	{
		name: "fixed",
		note: "O1: the ticket joins the order before the source write.",
		constants: { Fixes: '{"O1"}' },
		expect: "holds",
	},
	{
		name: "mutation/ok-without-add",
		note: "Wrong code: claim exits 0 though the order refused the ticket.",
		constants: { Mutations: '{"ok-without-add"}' },
		expect: "breaks ClaimedIntoOrder",
	},
];
