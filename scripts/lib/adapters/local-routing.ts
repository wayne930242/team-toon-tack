/**
 * The local board beside a remote source. Every workspace has a work store,
 * and sb's pool keeps records there; a ttt command in a Linear, GitHub,
 * GitLab, or Trello workspace reaches a local record by `local:<alias>`,
 * its uid (`item:<uid>`), or an alias the store hands out (`L-3`), which
 * never looks like a ticket of the source (the store's prefix differs from
 * every remote key).
 *
 * Reading, commenting, assigning, editing, and canceling such a record go
 * to the store-backed local adapter; everything else, and every ticket,
 * goes to the source. Claim, done, and handoff of a local record under a
 * remote source are not part of work-store spec phase 4 (which covers
 * remote tickets only); they are a later step.
 */
import { openStore, resolveBare } from "@weihung1017/work-store";
import type { Config } from "../../utils.js";
import { aliasIndex, boardStore } from "../local/store.js";
import { getPaths } from "../paths.js";
import { storeDir } from "../personal-paths.js";
import { LocalAdapter } from "./local-adapter.js";
import type { TaskSourceAdapter } from "./types.js";

const UID = /^p_[a-z2-7]{10}$/;

/**
 * The local record a typed id names in a remote workspace, as
 * `local:<alias>`, or undefined when it names none (a ticket of the
 * source, or nothing). Reads the store without a lock and spawns nothing.
 */
export function localTicketOf(
	input: string,
	baseDir = getPaths().baseDir,
): string | undefined {
	const text = input.trim();
	// A bare number is the source's ticket in a remote workspace (spec §7)
	if (/^#?\d+$/.test(text)) return undefined;
	const explicit =
		text.startsWith("local:") || text.startsWith("item:") || UID.test(text);
	let dir: string;
	try {
		dir = storeDir(baseDir);
	} catch {
		return undefined;
	}
	const store = openStore(dir);
	const info = store.info();
	if (!info) return explicit ? text : undefined;
	const records = store.list({ archived: true }).records;
	const ref = resolveBare(text, info, aliasIndex(records));
	const uid =
		ref.kind === "item" ? ref.uid : ref.kind === "local" ? ref.uid : undefined;
	const record = uid ? records.find((r) => r.uid === uid) : undefined;
	if (record) return `local:${record.alias}`;
	// An explicit local id that names nothing stays local: not found there
	return explicit ? text : undefined;
}

/** An id only the local board hands out: `local:<alias>`, `item:<uid>`, a uid. */
const explicitlyLocal = (id: string) =>
	id.startsWith("local:") || id.startsWith("item:") || UID.test(id);

/**
 * The methods routed by their first argument. Reads take a typed id, which
 * a store alias also names; writes take a source id, and the local board
 * beside a remote source hands out only `local:<alias>` ones.
 */
const READS = new Set(["getIssue", "searchIssue"]);
const WRITES = new Set([
	"updateIssueStatus",
	"addComment",
	"updateIssue",
	"cancelIssue",
	"addRelation",
]);

/**
 * `remote`, with the methods that name one issue sent to the local board
 * when the id names a local record.
 */
export function withLocalBoard(
	remote: TaskSourceAdapter,
	config: Config,
	baseDir = getPaths().baseDir,
): TaskSourceAdapter {
	let local: LocalAdapter | undefined;
	const localAdapter = () => {
		local ??= new LocalAdapter(config, boardStore(baseDir, { beside: true }));
		return local;
	};
	return new Proxy(remote, {
		get(target, prop, receiver) {
			const value = Reflect.get(target, prop, receiver);
			const routed =
				typeof prop === "string" && (READS.has(prop) || WRITES.has(prop));
			if (!routed || typeof value !== "function") {
				return typeof value === "function" ? value.bind(target) : value;
			}
			const isLocal = (id: unknown) =>
				typeof id === "string" &&
				(explicitlyLocal(id) ||
					(READS.has(prop) && localTicketOf(id, baseDir) !== undefined));
			return (id: string, ...rest: unknown[]) => {
				if (isLocal(id)) {
					const method = Reflect.get(localAdapter(), prop) as (
						...a: unknown[]
					) => unknown;
					if (prop === "addRelation" && !explicitlyLocal(String(rest[1]))) {
						return Promise.resolve({
							success: false,
							error: `${id} is a local record and ${String(rest[1])} a ticket: relate them in one place.`,
						});
					}
					return method.call(localAdapter(), id, ...rest);
				}
				return (value as (...a: unknown[]) => unknown).call(
					target,
					id,
					...rest,
				);
			};
		},
	});
}
