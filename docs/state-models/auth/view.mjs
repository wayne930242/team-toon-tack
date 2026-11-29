// Chart words for AuthToken.tla.
const reqWord = {
	new: "to send",
	sent: "sent",
	wait: "got 401, waits for a new token",
	retry: "replays",
	ok: "answered",
	failed: "failed: token rejected after refresh",
};
const procs = (v) => Object.keys(v.pc).sort();
const proc = (v, p) => {
	const tok = v.active[p];
	const token =
		v.pc[p] === "start"
			? "starting"
			: v.pc[p] === "minting"
				? "fetching a token"
				: `token ${tok}${v.valid.includes(tok) ? "" : " (revoked)"}`;
	return `${p} ${token}`;
};
const requests = (v, p) =>
	Object.entries(v.req[p])
		.filter(([, s]) => s !== "none")
		.map(([i, s]) => `request ${i} ${reqWord[s]}`)
		.join(", ");
export const title = "Linear OAuth app token, ttt processes";
export const state = (v) =>
	procs(v)
		.map((p) => {
			const r = requests(v, p);
			return `${proc(v, p)}${r ? `: ${r}` : ""}`;
		})
		.join(" / ");
export const step = (action, from, to) => {
	const p =
		procs(to).find(
			(x) =>
				from.pc[x] !== to.pc[x] ||
				from.active[x] !== to.active[x] ||
				from.inflight[x] !== to.inflight[x] ||
				JSON.stringify(from.req[x]) !== JSON.stringify(to.req[x]),
		) ?? "";
	switch (action) {
		case "Prepare":
			return `${p} reads the token cache`;
		case "PrepareMint":
			return `${p} fetches a token`;
		case "Send":
			return `${p} sends a request`;
		case "Answer":
			return `Linear answers ${p}`;
		case "RefreshDone":
			return `${p} gets a new token`;
		case "Replay":
			return `${p} replays the request`;
		case "ForeignRequest":
			return "another client's request passes the hook";
		default:
			return action;
	}
};
