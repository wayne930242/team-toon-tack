/**
 * The work store's binding and remote keys, set from the workspace
 * (adapters/store-binding.ts says what they are). sb reads them to
 * tell a ticket from a local record and to know a project has ttt; ttt
 * writes them whenever it learns them (init, sync, migrate), and only when
 * they changed.
 */
import { StoreBusy, type StoreInfo } from "@weihung1017/work-store";
import type { StoreBinding } from "../adapters/store-binding.js";
import { refuseDuringMigration } from "../migration-marker.js";
import type { BoardStore } from "./store.js";

const same = (a: unknown, b: unknown) =>
	JSON.stringify(a) === JSON.stringify(b);
const collides = (prefix: string, keys: readonly string[]) =>
	keys.some((k) => k.toUpperCase() === prefix.toUpperCase());

/**
 * Write the binding and remote keys into the store when they changed,
 * creating the store when the project has none. An alias prefix equal to a
 * remote key moves to `L` first, and every record takes an id of the new
 * prefix, its old one kept as a former alias (`setPrefix` with `realias`),
 * so a ticket id and a local alias never look alike. A re-alias a busy
 * lock cut short is finished by the next call. Returns the store's info
 * after.
 */
export async function bindStore(
	bs: BoardStore,
	want: StoreBinding,
	log: (line: string) => void = (line) => console.error(line),
): Promise<StoreInfo> {
	await refuseDuringMigration(bs.baseDir);
	let info = (await bs.info()) ?? (await bs.store.init({ root: bs.root() }));
	if (!same(info.binding, want.binding)) {
		info = await bs.store.setBinding(want.binding);
	}
	if (collides(info.prefix, want.remoteKeys)) {
		const prefix = ["L", "LOC", "LOCAL"].find(
			(p) => !collides(p, want.remoteKeys),
		) as string;
		log(
			`ℹ The work store's local ids (${info.prefix}-<n>) look like ${info.prefix} tickets; local records are renumbered ${prefix}-<n>, and the old ids stay reachable as local:<id>.`,
		);
		info = await realias(bs, prefix);
	} else if (await leftBehind(bs, info.prefix)) {
		info = await realias(bs, info.prefix);
	}
	if (!same(info.remoteKeys, want.remoteKeys)) {
		info = await bs.store.setRemoteKeys(want.remoteKeys);
	}
	return info;
}

/** Whether a record still has an id of another prefix (a re-alias cut short). */
async function leftBehind(bs: BoardStore, prefix: string): Promise<boolean> {
	const { records } = await bs.store.list({ archived: true });
	return records.some((r) => !r.alias.startsWith(`${prefix}-`));
}

/** `setPrefix` with `realias`; a busy lock leaves the rest to the next call. */
async function realias(bs: BoardStore, prefix: string): Promise<StoreInfo> {
	try {
		return await bs.store.setPrefix(prefix, { realias: true });
	} catch (error) {
		if (!(error instanceof StoreBusy)) throw error;
		const info = await bs.info();
		if (info?.prefix !== prefix) throw error;
		console.error(
			`⚠ Some local records still have their old ids (a lock was busy: ${error.message}); the next ttt sync renumbers them.`,
		);
		return info;
	}
}

export { bindingFor, type StoreBinding } from "../adapters/store-binding.js";
