import type { TaskSourceAdapter } from "../adapters/types.js";
import { HandoffRefusal } from "./verify.js";

export function requireAdmissible(
	adapter: TaskSourceAdapter | undefined,
	body: string,
	kind: "handoff" | "declaration",
	flag: string,
): void {
	if (adapter?.evidenceAdmissible && !adapter.evidenceAdmissible(body)) {
		throw new HandoffRefusal(
			`the ${kind} contains a link ttt cannot carry as evidence (in ${flag}): use an https://github.com, https://gitlab.com or https://app.plane.so link without a query, or a bare https://host/.`,
		);
	}
}

export async function requirePrincipal(
	adapter: TaskSourceAdapter,
	by: string,
): Promise<void> {
	if (!adapter.principalIdentity) return;
	const principal = await adapter.principalIdentity();
	if (!principal || principal.toLowerCase() !== by.toLowerCase()) {
		throw new HandoffRefusal(
			`PLANE_API_KEY belongs to ${principal || "an unknown user"}, but current_user is ${by || "unconfigured"}: Plane would record the comment as ${principal || "the token's user"}, and no reader would trust it.`,
		);
	}
}
