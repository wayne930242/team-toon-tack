import type { Config, LocalConfig } from "../../utils.js";
import { planeWorkspaceOf } from "../adapters/plane/config.js";
import { downloadPlaneFiles } from "../adapters/plane/files.js";
import { readUrlPolicy } from "../adapters/plane/policy.js";
import { PlaneAdapter } from "../adapters/plane-adapter.js";
import { syncThroughAdapter } from "./adapter.js";
import type { SyncOptions } from "./merge.js";

export async function syncPlane(
	config: Config,
	localConfig: LocalConfig,
	options: SyncOptions,
): Promise<void> {
	const workspace = planeWorkspaceOf(config);
	const adapter = new PlaneAdapter(
		workspace,
		config,
		undefined,
		readUrlPolicy(),
	);
	await syncThroughAdapter(config, localConfig, options, {
		sourceName: "Plane",
		sourceType: "plane",
		noun: { one: "work item", many: "work items" },
		connectionHelp: [
			`Check PLANE_API_KEY (environment or .ttt/.env) and that it can read workspace ${workspace}.`,
		],
		cycleOf: (teamId, name) => ({
			cycleId: `team:${teamId}`,
			cycleName: name ?? "Project",
		}),
		currentCycle: (id) => adapter.getCurrentCycle(id),
		singleReadIsFull: true,
		downloadFiles: downloadPlaneFiles(adapter),
	});
}
