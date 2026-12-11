/**
 * Who wrote a comment, in the identity `ttt handoff` signs a block with:
 * the source's owner identity of the author (lib/adapters/registry.ts
 * ownerIdentity), so a block's `by` and its comment's author compare on
 * every source.
 */

import type { Config } from "../../utils.js";
import { sourceOf } from "../adapters/registry.js";
import type { SourceComment } from "../adapters/types.js";

/**
 * A comment whose source names its author by id (Linear, Trello, the local
 * board) has the identity of the configured user with that id, and none
 * when no configured user has it; a forge comment's `user` is the login.
 */
export function commentAuthor(
	config: Config,
): (comment: SourceComment) => string | undefined {
	const { standalone, ownerIdentity } = sourceOf(config);
	const users = Object.values(config.users ?? {});
	return (comment) => {
		if (standalone) {
			const login = comment.user;
			if (!login || comment.authorId === undefined) return undefined;
			const configured = users.find(
				(u) =>
					typeof u.login === "string" &&
					u.login.toLowerCase() === login.toLowerCase(),
			);
			return configured?.id === undefined ||
				String(configured.id) === comment.authorId
				? login
				: undefined;
		}
		if (comment.authorId === undefined) return comment.user;
		const user = users.find((u) => u.id === comment.authorId);
		return user ? ownerIdentity(user) : undefined;
	};
}
