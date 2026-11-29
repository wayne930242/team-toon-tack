// Configs of TicketStatus.tla; docs/state-models/run.mjs writes cfg/*.cfg from them.
export const spec = "TicketStatus.tla";
export const constraint = "Bounded";
export const invariants = [
	"TypeOK",
	"ClaimExitMeansShared",
	"DoneExitMeansRecorded",
	"DoneExitMeansEvidence",
	"OneCompletionComment",
	"UpdateReachesDoneTarget",
	"LocalModeSyncReadOnly",
	"LocalModeKeepsUnpushed",
	"SyncFailureExits",
	"SyncShowsSource",
];

const ALL = ["F1", "F2", "F3", "F4", "F5", "F6", "F7", "F8", "G2"];
const set = (fixes) => `{${fixes.map((f) => `"${f}"`).join(", ")}}`;

export const base = {
	Mode: '"remote"',
	Source: '"linear"',
	Failures: "TRUE",
	CommentFails: "TRUE",
	Others: "TRUE",
	Fixes: "{}",
};

const shape = (mode, source) => ({ Mode: `"${mode}"`, Source: `"${source}"` });
const quiet = { Failures: "FALSE", CommentFails: "FALSE", Others: "FALSE" };

export const configs = [
	{
		name: "small",
		note: "Remote mode, Linear, nothing fails, nobody else moves the ticket: the chart to confirm.",
		constants: { ...shape("remote", "linear"), ...quiet },
		expect: "holds",
	},
	{
		name: "small-local",
		note: "status_source local, Linear, nothing fails: the local-mode chart.",
		constants: { ...shape("local", "linear"), ...quiet },
		expect:
			"breaks DoneExitMeansRecorded LocalModeKeepsUnpushed LocalModeSyncReadOnly UpdateReachesDoneTarget",
	},
	{
		name: "remote-linear",
		constants: shape("remote", "linear"),
		expect:
			"breaks ClaimExitMeansShared DoneExitMeansEvidence OneCompletionComment SyncFailureExits SyncShowsSource UpdateReachesDoneTarget",
	},
	{
		name: "remote-trello",
		constants: shape("remote", "trello"),
		expect:
			"breaks ClaimExitMeansShared DoneExitMeansEvidence SyncFailureExits SyncShowsSource UpdateReachesDoneTarget",
	},
	{
		name: "local-linear",
		constants: shape("local", "linear"),
		expect:
			"breaks DoneExitMeansRecorded LocalModeSyncReadOnly LocalModeKeepsUnpushed UpdateReachesDoneTarget SyncFailureExits",
	},
	{
		name: "local-trello",
		constants: shape("local", "trello"),
		expect:
			"breaks LocalModeKeepsUnpushed SyncFailureExits UpdateReachesDoneTarget",
	},
	...["remote-linear", "remote-trello", "local-linear", "local-trello"].map(
		(s) => {
			const [mode, source] = s.split("-");
			return {
				name: `fixed-${s}`,
				note: "Every fix on: the code since fix/audit-2026-11-29.",
				constants: { ...shape(mode, source), Fixes: set(ALL) },
				expect: "holds",
			};
		},
	),
	{
		name: "remote-forge",
		note: "GitHub, remote mode: the claim is two writes that can land in part, then a read-back. Every fix on: the code since feat/github-write.",
		constants: { ...shape("remote", "forge"), Fixes: set(ALL) },
		expect: "holds",
	},
	// Each fix left out, on the shape where its rule can break
	...[
		["F1", "remote-linear", "ClaimExitMeansShared"],
		["F2", "remote-trello", "DoneExitMeansEvidence"],
		["F3", "local-linear", "DoneExitMeansRecorded"],
		["F4", "local-linear", "UpdateReachesDoneTarget"],
		["F5", "local-linear", "LocalModeSyncReadOnly"],
		["F6", "local-linear", "LocalModeKeepsUnpushed"],
		["F7", "remote-linear", "SyncShowsSource"],
		["F8", "remote-linear", "SyncFailureExits"],
		["G2", "remote-forge", "ClaimExitMeansShared"],
	].map(([fix, s, rule]) => {
		const [mode, source] = s.split("-");
		return {
			name: `without/${fix}`,
			note: `Every fix but ${fix}, ${s}.`,
			constants: {
				...shape(mode, source),
				Fixes: set(ALL.filter((f) => f !== fix)),
			},
			expect: `breaks ${rule}`,
		};
	}),
];
