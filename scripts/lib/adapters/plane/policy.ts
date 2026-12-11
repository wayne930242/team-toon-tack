import { getPaths } from "../../paths.js";
import { effectiveLocal, storedLocal } from "../../project-store.js";
import { EMPTY_URL_POLICY, type UrlPolicy, urlPolicy } from "./urls.js";

/** Resolve at the point of use, not at command startup. Never inherit portable trust. */
export function readUrlPolicy(): UrlPolicy {
	try {
		const paths = getPaths();
		const stored = storedLocal(paths.localPath);
		return stored
			? urlPolicy(effectiveLocal(stored, paths).plane_trusted_hosts)
			: EMPTY_URL_POLICY;
	} catch {
		return EMPTY_URL_POLICY;
	}
}
