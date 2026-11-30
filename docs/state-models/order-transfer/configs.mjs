// Configs of OrderTransfer.tla; docs/state-models/run.mjs writes cfg/*.cfg from them.
export const spec = "OrderTransfer.tla";
export const constraint = "Bounded";
export const invariants = ["TypeOK", "SingleWriter", "NoLostWrite"];
export const deadlock = false;

export const base = {
	PlainImport: "FALSE",
	SelfImport: "TRUE",
	Reclaims: "FALSE",
	Force: "FALSE",
	PrBody: "FALSE",
	MaxWrites: "2",
	MaxExports: "3",
	Fixes: "{}",
	Mutations: "{}",
};

/** The PR description configs also check that a handoff there stays takable. */
const PR_INVARIANTS = [...invariants, "TakeoverPossible"];

export const configs = [
	{
		name: "small",
		note: "Hand off, write, hand back; one write: the chart to confirm.",
		constants: { MaxWrites: "1", MaxExports: "2", SelfImport: "FALSE" },
		expect: "holds",
	},
	{
		name: "handoff-only",
		note: "Only export --handoff; a machine may import its own block; two writes, three exports.",
		constants: {},
		expect: "breaks SingleWriter",
	},
	{
		name: "fixed-handoff-only",
		note: "W2: a handed-off copy takes only a strictly newer block.",
		constants: { Fixes: '{"W2"}' },
		expect: "holds",
	},
	{
		name: "plain-export",
		note: "A block exported without --handoff (an MR description) is imported; no self-import.",
		constants: { PlainImport: "TRUE", SelfImport: "FALSE" },
		expect: "breaks SingleWriter",
	},
	{
		name: "reclaim",
		note: "reclaim is used after a handoff; no self-import.",
		constants: { Reclaims: "TRUE", SelfImport: "FALSE" },
		expect: "breaks SingleWriter",
	},
	{
		name: "force",
		note: "import --force is used; no self-import.",
		constants: { Force: "TRUE", SelfImport: "FALSE" },
		expect: "breaks NoLostWrite",
	},
	{
		name: "fixed-plain-export",
		note: "W1 and W2: import refuses a block that was not handed off, or is not newer.",
		constants: { PlainImport: "TRUE", Fixes: '{"W1", "W2"}' },
		expect: "holds",
	},
	{
		name: "mutation/import-ignores-handoff",
		note: "Wrong code: import replaces a writable copy. Holds: under W1 and W2 no block newer than a writable copy exists, so the handed_off check is defence in depth.",
		constants: {
			Fixes: '{"W1", "W2"}',
			PlainImport: "TRUE",
			Mutations: '{"import-ignores-handoff"}',
		},
		expect: "holds",
	},
	{
		name: "mutation/import-ignores-rev",
		note: "Wrong code: import accepts an older revision.",
		constants: { Fixes: '{"W1", "W2"}', Mutations: '{"import-ignores-rev"}' },
		expect: "breaks NoLostWrite",
	},
	{
		name: "pr-body",
		note: "Every transfer goes through one PR description (export --to-pr, import --from-pr), plain exports too; W1, W2, P1.",
		constants: {
			PrBody: "TRUE",
			PlainImport: "TRUE",
			Fixes: '{"W1", "W2", "P1"}',
		},
		invariants: PR_INVARIANTS,
		expect: "holds",
	},
	{
		name: "without/P1",
		note: "A handed-off copy's export --to-pr replaces the receiver's newer handoff in the PR.",
		constants: { PrBody: "TRUE", PlainImport: "TRUE", Fixes: '{"W1", "W2"}' },
		invariants: PR_INVARIANTS,
		expect: "breaks TakeoverPossible",
	},
];
