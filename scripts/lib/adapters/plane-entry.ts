import type { Config } from "../../utils.js";
import type { CommentTarget } from "../handoff/target.js";
import { getPaths } from "../paths.js";
import { PlaneAdapter } from "../plane/adapter.js";
import { planeHttp } from "../plane/credentials.js";
import {
	assertPlaneLocal,
	planeConfigOf,
	requirePlanePersonalFiles,
} from "../plane/scope.js";
import { storedLocal } from "../project-store.js";
import type { SourceIssue } from "./types.js";

export function planeAdapter(config: Config): PlaneAdapter {
	const paths = getPaths();
	requirePlanePersonalFiles(paths);
	const plane = planeConfigOf(config);
	assertPlaneLocal(config, plane, storedLocal(paths.localPath));
	return new PlaneAdapter(
		planeHttp(plane),
		plane,
		config.status_transitions?.in_progress,
	);
}

export function planeCommentTarget(
	config: Config,
	issue: SourceIssue,
): CommentTarget {
	const plane = planeConfigOf(config);
	return {
		source: "plane",
		origin: plane.base_url,
		workspace: plane.workspace,
		projectId: plane.project_id,
		ticket: issue.id,
		sourceId: issue.sourceId,
		actor: plane.actor_id,
	};
}

export function describePlane(config: Config): {
	project: string;
	key: string;
	auth: string;
} {
	const plane = planeConfigOf(config);
	return {
		project: `${plane.workspace}/${plane.key}`,
		key: plane.key,
		auth: "pat",
	};
}
