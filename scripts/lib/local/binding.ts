/**
 * The work store's binding and remote keys, set from the workspace
 * (adapters/store-binding.ts says what they are). sb reads them to
 * tell a ticket from a local record and to know a project has ttt; ttt
 * writes them whenever it learns them (init, sync, migrate), and only when
 * they changed.
 */
import type { StoreInfo } from "@weihung1017/work-store";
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
 * remote key moves to `L` first (the records keep their aliases, reachable
 * as `local:<alias>`), so a ticket id and a local alias never look alike.
 * Returns the store's info after.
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
	if (!same(info.remoteKeys, want.remoteKeys)) {
		if (collides(info.prefix, want.remoteKeys)) {
			const prefix = ["L", "LOC", "LOCAL"].find(
				(p) => !collides(p, want.remoteKeys),
			) as string;
			log(
				`ℹ The work store's local ids (${info.prefix}-<n>) look like ${info.prefix} tickets; new local records are numbered ${prefix}-<n>, and the old ids stay reachable as local:<id>.`,
			);
			await bs.store.setPrefix(prefix);
		}
		info = await bs.store.setRemoteKeys(want.remoteKeys);
	}
	return info;
}

export { bindingFor, type StoreBinding } from "../adapters/store-binding.js";
