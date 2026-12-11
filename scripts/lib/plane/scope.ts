import { createHash } from "node:crypto";
import { lstatSync } from "node:fs";
import path from "node:path";
import type { Config, LocalConfig, Task } from "../../utils.js";
import { TttError } from "../machine/index.js";
import type { getPaths } from "../paths.js";
import { ISSUE_KEY, type PlaneConfig, planeScope, UUID } from "./http.js";

export function planeConfigOf(config: Config): PlaneConfig {
	const plane = config.source?.plane;
	if (
		!plane ||
		typeof plane.base_url !== "string" ||
		typeof plane.key !== "string" ||
		!ISSUE_KEY.test(`${plane.key}-1`) ||
		typeof plane.project_id !== "string" ||
		!UUID.test(plane.project_id) ||
		typeof plane.actor_id !== "string" ||
		!UUID.test(plane.actor_id)
	)
		throw new TttError(
			"refused",
			"Plane requires one private project and PAT owner pinned by ttt init.",
		);
	return {
		...planeScope(plane.workspace, plane.base_url),
		key: plane.key.toUpperCase(),
		project_id: plane.project_id.toLowerCase(),
		actor_id: plane.actor_id.toLowerCase(),
	};
}

export function planeTicketId(
	input: string,
	config: PlaneConfig,
): string | undefined {
	const id = input.trim().toUpperCase();
	return ISSUE_KEY.test(id) &&
		id.startsWith(`${config.key}-`) &&
		Number.isSafeInteger(Number(id.slice(config.key.length + 1)))
		? id
		: undefined;
}

export function requirePlanePersonalFiles(
	paths: ReturnType<typeof getPaths>,
): void {
	for (const file of [paths.configPath, paths.localPath]) {
		if (
			path.dirname(file) !== paths.personal ||
			!lstatSync(file, { throwIfNoEntry: false })?.isFile()
		)
			throw new TttError(
				"refused",
				"Plane settings must be private regular files created with ttt init.",
			);
	}
}

export function assertPlaneLocal(
	config: Config,
	plane: PlaneConfig,
	local: LocalConfig | undefined,
): void {
	if (
		!local ||
		config.teams[local.team]?.id !== plane.project_id ||
		local.status_source !== "remote"
	)
		throw new TttError(
			"refused",
			"Plane requires its pinned project in remote status mode; rerun ttt init.",
		);
	const keys = Array.isArray(local.current_user)
		? local.current_user
		: [local.current_user];
	if (keys.length !== 1 || config.users[keys[0]]?.id !== plane.actor_id)
		throw new TttError(
			"auth",
			"Plane current_user must be the pinned PAT owner; rerun ttt init.",
		);
}

export function planeCacheTarget(
	config: Config | undefined,
): string | undefined {
	if (config?.source?.type !== "plane") return undefined;
	const plane = planeConfigOf(config);
	return JSON.stringify([
		plane.base_url,
		plane.workspace,
		plane.project_id,
		plane.key,
	]);
}

/** Adapted from the donor's cycle scope: bind both names of one row as well as its destination. */
export function planeBinding(
	plane: PlaneConfig,
	id: string,
	uuid: string,
): string {
	return createHash("sha256")
		.update(
			JSON.stringify([
				"plane",
				plane.base_url,
				plane.workspace,
				plane.project_id,
				id,
				uuid,
			]),
		)
		.digest("hex");
}

export function planeCacheView(
	tasks: Task[],
	config: Config | undefined,
): Task[] {
	if (config?.source?.type !== "plane")
		return tasks.filter((task) => task.sourceType !== "plane");
	const plane = planeConfigOf(config);
	return tasks.filter((task) => {
		const uid = task.sourceId;
		return (
			task.sourceType === "plane" &&
			typeof uid === "string" &&
			UUID.test(uid) &&
			task.linearId === uid &&
			planeTicketId(task.id, plane) === task.id &&
			task.sourceBinding === planeBinding(plane, task.id, uid)
		);
	});
}
