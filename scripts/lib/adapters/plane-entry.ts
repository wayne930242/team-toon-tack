import type { Config } from "../../utils.js";
import { getPaths } from "../paths.js";
import { PlaneAdapter } from "../plane/adapter.js";
import { planeHttp } from "../plane/credentials.js";
import {
	assertPlaneLocal,
	planeConfigOf,
	requirePlanePersonalFiles,
} from "../plane/scope.js";
import { storedLocal } from "../project-store.js";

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
