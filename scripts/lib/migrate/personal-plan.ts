import { createHash, randomUUID } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { encode } from "@toon-format/toon";
import type { Config, LocalConfig } from "../../utils.js";
import { writeFileAtomic } from "../atomic-file.js";
import {
	legacySwitchRecovery,
	type MigrationMarker,
	type SwitchPlan,
} from "../migration-marker.js";
import { getPaths } from "../paths.js";
import { ensurePersonalDir } from "../personal-paths.js";
import {
	privateConfig,
	privateLocal,
	projectSettings,
	readProject,
	targetPin,
} from "../project-settings.js";
import type { MigrationFile } from "./mapping.js";

const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export const planFile = () => path.join(getPaths().personal, "migration.json");
const refused = () =>
	new Error(
		"No verified personal migration plan for this workspace and target. Restore the matching personal plan before resuming.",
	);
interface RecordOnDisk {
	id: string;
	base: string;
	plan: SwitchPlan;
	oldConfig: string;
	oldLocal: string;
	newConfig: string;
	newLocal: string;
	shared?: string;
	destination: string;
}
export function checkDestination(
	plan: SwitchPlan,
	m: MigrationFile,
	requested?: string,
) {
	const team = plan.config.teams[plan.local.team];
	if (
		plan.config.source?.type !== "linear" ||
		!team ||
		team.id !== m.target.team_id ||
		(m.target.team_key && plan.team !== m.target.team_key) ||
		plan.started_at !== m.started_at ||
		(requested &&
			![plan.team, team.id, team.name].some(
				(t) => t.toLowerCase() === requested.toLowerCase(),
			))
	)
		throw refused();
}
export async function savePersonalPlan(
	plan: SwitchPlan,
	old: Config,
	local: LocalConfig,
) {
	const p = getPaths();
	const before = projectSettings(old, local);
	if (before.source.type !== "local") throw refused();
	const shared = readProject(p.projectPath);
	if (shared && targetPin(shared) !== targetPin(before)) throw refused();
	const next = projectSettings(plan.config, plan.local);
	if (next.source.type !== "linear") throw refused();
	const modern = p.configPath === path.join(p.personal, "config.toon");
	const { labels: _, ...withoutLabels } = plan.config;
	const { project_target: __, ...personal } = privateLocal(plan.local, next);
	const record: RecordOnDisk = {
		id: randomUUID(),
		base: realpathSync(p.baseDir),
		plan,
		shared: shared ? targetPin(shared) : undefined,
		destination: targetPin(next),
		oldConfig: hash(readFileSync(p.configPath, "utf8")),
		oldLocal: hash(readFileSync(p.localPath, "utf8")),
		newConfig: hash(
			encode(
				shared
					? privateConfig(withoutLabels, next)
					: modern
						? withoutLabels
						: plan.config,
			),
		),
		newLocal: hash(
			encode(
				shared
					? personal
					: modern
						? { ...plan.local, share_project: false }
						: plan.local,
			),
		),
	};
	ensurePersonalDir(p.personal);
	await writeFileAtomic(planFile(), JSON.stringify(record), {
		privateFile: true,
	});
	return record.id;
}
export function verifiedPlan(
	marker: MigrationMarker | undefined,
): SwitchPlan | undefined {
	if (!marker) return;
	if (marker.switch) throw new Error(legacySwitchRecovery);
	if (marker.plan_id && marker.to !== "linear") throw refused();
	if (!marker.plan_id) return;
	try {
		const p = getPaths();
		const r = JSON.parse(readFileSync(planFile(), "utf8")) as RecordOnDisk;
		const shared = readProject(p.projectPath);
		const pin = shared && targetPin(shared);
		if (
			r.base !== realpathSync(p.baseDir) ||
			r.id !== marker.plan_id ||
			r.plan.config.source?.type !== "linear" ||
			!(r.shared ? pin === r.shared || pin === r.destination : !pin) ||
			![r.oldConfig, r.newConfig].includes(
				hash(readFileSync(p.configPath, "utf8")),
			) ||
			![r.oldLocal, r.newLocal].includes(
				hash(readFileSync(p.localPath, "utf8")),
			)
		)
			throw refused();
		return r.plan;
	} catch {
		throw refused();
	}
}
