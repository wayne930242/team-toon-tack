import type { Config, LocalConfig } from "../../utils.js";
import { TttError } from "../machine/index.js";
import { syncThroughAdapter } from "../sync/adapter.js";
import type { SyncOptions } from "../sync/merge.js";
import { planeCacheTarget, planeConfigOf } from "./scope.js";

export async function syncPlane(
	config: Config,
	local: LocalConfig,
	options: SyncOptions,
): Promise<void> {
	if (options.shouldUpdate)
		throw new TttError(
			"refused",
			"Plane sync only pulls; --update is not supported.",
		);
	const plane = planeConfigOf(config);
	await syncThroughAdapter(config, local, options, {
		sourceName: "Plane",
		sourceType: "plane",
		cacheTarget: planeCacheTarget(config),
		noun: { one: "issue", many: "issues" },
		connectionHelp: [
			"Check PLANE_API_KEY belongs to the configured project member.",
		],
		cycleOf: (id, name) => ({ cycleId: id, cycleName: name ?? plane.key }),
	});
}
