// Configs of CycleCache.tla; docs/state-models/run.mjs writes cfg/*.cfg from them.
export const spec = "CycleCache.tla";
export const invariants = [
	"TypeOK",
	"NoLostLocalChange",
	"ExclusiveClaim",
	"SyncKeepsLocalWork",
	"LookupFailureKeepsCache",
];

const ALL = ["C1", "C2", "C3", "C4", "G1", "G3", "H1"];
const set = (fixes) => `{${fixes.map((f) => `"${f}"`).join(", ")}}`;
const shape = (name) => `"${name}"`;

export const base = {
	Shape: shape("claim"),
	Mode: '"remote"',
	Source: '"linear"',
	Second: "FALSE",
	Others: "FALSE",
	PreAssigned: "FALSE",
	SingleAssignee: "FALSE",
	Fixes: "{}",
};

const families = [
	{
		name: "small",
		note: "One ttt claim, nothing else: the chart to confirm.",
		constants: {},
		today: "holds",
	},
	{
		name: "two-claims",
		note: "Two sessions claim t1 and t2 at once on one machine.",
		constants: { Shape: shape("two-claims") },
		today: "breaks NoLostLocalChange",
	},
	{
		name: "claim-sync-local",
		note: "A claim lands while a sync runs, status_source local.",
		constants: { Shape: shape("claim-sync"), Mode: '"local"' },
		today: "breaks NoLostLocalChange",
	},
	{
		name: "claim-sync-remote",
		note: "A claim lands while a sync runs, status_source remote.",
		constants: { Shape: shape("claim-sync") },
		today: "breaks NoLostLocalChange",
	},
	{
		name: "second-machine",
		note: "Machine 2 claims t1 from its own stale cycle.toon.",
		constants: { Second: "TRUE" },
		today: "breaks ExclusiveClaim",
		fixed: "breaks ExclusiveClaim",
	},
	{
		name: "filter",
		note: "t1 goes to review at the source; then a sync runs.",
		constants: { Shape: shape("claim-sync"), Others: "TRUE" },
		today: "breaks SyncKeepsLocalWork",
	},
	{
		name: "trello-single",
		note: "ttt sync t1 on Trello whose lookup fails.",
		constants: {
			Shape: shape("claim-syncone"),
			Source: '"trello"',
		},
		today: "breaks LookupFailureKeepsCache",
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
			note: `${f.note} Every fix on: the code since fix/audit-2026-11-29 (G1 and G3 do not apply here).`,
			constants: { ...f.constants, Fixes: set(ALL) },
			expect: f.fixed ?? "holds",
		})),
	{
		name: "forge-second-machine",
		note: "GitHub: machine 2 claims t1 from its own stale cycle.toon while this machine claims it, both through the claim protocol. Every fix on: the code since feat/github-write.",
		constants: { Second: "TRUE", Source: '"forge"', Fixes: set(ALL) },
		expect: "holds",
	},
	{
		name: "forge-pre-assigned",
		note: "GitHub, as forge-second-machine, but t1 is already assigned to machine 2's user: that claim adds no assignee, so G1 cannot see it. Every fix on: the code since feat/github-write.",
		constants: {
			Second: "TRUE",
			Source: '"forge"',
			PreAssigned: "TRUE",
			Fixes: set(ALL),
		},
		expect: "breaks ExclusiveClaim",
	},
	{
		name: "without/G1",
		note: "Every fix but G1, family forge-second-machine: the claim adds the label and its claimer and does not read them back.",
		constants: {
			Second: "TRUE",
			Source: '"forge"',
			Fixes: set(ALL.filter((x) => x !== "G1")),
		},
		expect: "breaks ExclusiveClaim",
	},
	{
		name: "forge-single-assignee",
		note: "GitLab Free: as forge-second-machine, but an issue keeps one assignee, so a claim's assignee write replaces it. Every fix on: the code since feat/gitlab-issues.",
		constants: {
			Second: "TRUE",
			Source: '"forge"',
			SingleAssignee: "TRUE",
			Fixes: set(ALL),
		},
		expect: "holds",
	},
	{
		name: "without/G3",
		note: "Every fix but G3, family forge-single-assignee: a claim writes itself over the other claimer's assignment, and both re-reads see only themselves.",
		constants: {
			Second: "TRUE",
			Source: '"forge"',
			SingleAssignee: "TRUE",
			Fixes: set(ALL.filter((x) => x !== "G3")),
		},
		expect: "breaks ExclusiveClaim",
	},
	{
		name: "forge-handoff-release",
		note: "GitHub: this machine claims t1 and releases it with ttt handoff --release while machine 2 claims it; a second session here claims t1 later. Every fix on: the code since feat/handoff.",
		constants: {
			Shape: shape("claim-release"),
			Second: "TRUE",
			Source: '"forge"',
			Fixes: set(ALL),
		},
		expect: "holds",
	},
	{
		name: "without/H1",
		note: "Every fix but H1, family forge-handoff-release: the release takes off every assignee and the label, so machine 2's claim holds on an issue that reads unclaimed, and the later claim holds too.",
		constants: {
			Shape: shape("claim-release"),
			Second: "TRUE",
			Source: '"forge"',
			Fixes: set(ALL.filter((x) => x !== "H1")),
		},
		expect: "breaks ExclusiveClaim",
	},
	...[
		["C1", "two-claims", "NoLostLocalChange"],
		["C2", "second-machine", "ExclusiveClaim"],
		["C3", "filter", "SyncKeepsLocalWork"],
		["C4", "trello-single", "LookupFailureKeepsCache"],
	].map(([fix, family, rule]) => ({
		name: `without/${fix}`,
		note: `Every fix but ${fix}, family ${family}.`,
		constants: {
			...families.find((f) => f.name === family).constants,
			Fixes: set(ALL.filter((x) => x !== fix)),
		},
		expect: `breaks ${rule}`,
	})),
];
