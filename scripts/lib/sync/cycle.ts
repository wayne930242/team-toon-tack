import { type Config, type CycleData, saveConfig } from "../../utils.js";
import type { SourceCycle } from "../adapters/types.js";

function archive(config: Config): void {
	const previous = config.current_cycle;
	if (!previous) return;
	config.cycle_history = [
		previous,
		...(config.cycle_history ?? []).filter(({ id }) => id !== previous.id),
	].slice(0, 10);
}

export async function recordCurrentCycle(
	config: Config,
	cycle: SourceCycle | null,
	existingData: CycleData | null,
	{ clearWhenNone }: { clearWhenNone: boolean },
): Promise<{ cycleId?: string; cycleName: string }> {
	if (!cycle) {
		console.log("No active cycle on this team — syncing without cycle filter.");
		if (clearWhenNone && config.current_cycle) {
			archive(config);
			delete config.current_cycle;
			await saveConfig(config);
		}
		return { cycleName: "No Cycle" };
	}
	const { id: cycleId, name: cycleName } = cycle;
	const newCycleInfo = {
		id: cycleId,
		name: cycleName,
		start_date: cycle.startDate ?? "",
		end_date: cycle.endDate ?? "",
	};
	const oldCycleId = config.current_cycle?.id ?? existingData?.cycleId;

	if (oldCycleId && oldCycleId !== cycleId) {
		const oldCycleName =
			config.current_cycle?.name ?? existingData?.cycleName ?? "Unknown";
		console.log(`Cycle changed: ${oldCycleName} → ${cycleName}`);

		if (config.current_cycle) {
			archive(config);
		}

		config.current_cycle = newCycleInfo;
		await saveConfig(config);
		console.log("Config updated with new cycle (old cycle saved to history).");
	} else {
		if (!config.current_cycle || config.current_cycle.id !== cycleId) {
			config.current_cycle = newCycleInfo;
			await saveConfig(config);
		}
		console.log(`Current cycle: ${cycleName}`);
	}
	return { cycleId, cycleName };
}
