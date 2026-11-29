// Configs of AuthToken.tla; docs/state-models/run.mjs writes cfg/*.cfg from them.
export const spec = "AuthToken.tla";
export const deadlock = false;
export const invariants = [
	"NoSpuriousAuthFailure",
	"OneMintPerRevocation",
	"HookLeavesForeign",
];
export const base = {
	Procs: '{"p1"}',
	SameScope: "TRUE",
	Burst: "FALSE",
	CacheFails: "FALSE",
	StaleCache: "TRUE",
	MaxTokens: "5",
	Fixes: "{}",
	Mutations: "{}",
};
export const configs = [
	{
		name: "small",
		note: "One process, one request, the cached token was revoked: the chart to confirm.",
		constants: {},
		expect: "holds",
	},
	{
		name: "burst",
		note: "Two requests in flight at once hit the revoked token.",
		constants: { Burst: "TRUE" },
		expect: "breaks OneMintPerRevocation",
	},
	{
		name: "two-processes",
		note: "Two processes, same scope, cache writes may fail.",
		constants: { Procs: '{"p1", "p2"}', CacheFails: "TRUE" },
		expect: "holds",
	},
	{
		name: "two-scopes",
		note: "Two processes with different LINEAR_OAUTH_SCOPE for one app.",
		constants: {
			Procs: '{"p1", "p2"}',
			SameScope: "FALSE",
			StaleCache: "FALSE",
		},
		expect: "breaks NoSpuriousAuthFailure",
	},
	{
		name: "fixed-burst",
		note: "A1: a 401 for an older token replays with the active one.",
		constants: { Burst: "TRUE", Fixes: '{"A1"}' },
		expect: "holds",
	},
	{
		name: "mutation/no-refresh",
		note: "Wrong code: a 401 fails without fetching a new token.",
		constants: {
			Procs: '{"p1", "p2"}',
			CacheFails: "TRUE",
			Mutations: '{"no-refresh"}',
		},
		expect: "breaks NoSpuriousAuthFailure",
	},
	{
		name: "mutation/hook-takes-all",
		note: "Wrong code: the hook rewrites every Linear request.",
		constants: { Mutations: '{"hook-takes-all"}' },
		expect: "breaks HookLeavesForeign",
	},
];
