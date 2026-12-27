/**
 * GitLab quick actions: a line of a comment or description that starts with
 * one ("/close", "/assign @x") is run, and not posted. ttt posts text, so
 * it refuses such a line and says how to write it. GitLab matches only at
 * the very start of a line, whatever the case, and skips code fences.
 */

/** docs.gitlab.com/user/project/quick_actions, aliases included (GitLab 18). */
const ACTIONS = `
	add_child add_contacts add_email approve assign assign_reviewer award
	blocked_by blocks board_move checkin_reminder clear_health_status
	clear_weight clone close confidential convert_to_ticket copy_metadata
	create_merge_request decision done draft due duplicate epic estimate
	estimate_time health_status internal_note iteration label labels link lock
	merge milestone move page promote_to promote_to_incident publish react
	ready reassign reassign_reviewer rebase relabel relate remove_child
	remove_contacts remove_due_date remove_email remove_estimate
	remove_iteration remove_label remove_milestone remove_parent
	remove_reviewer remove_time_estimate remove_time_spent remove_zoom reopen
	request_review reviewer run_pipeline set_parent severity shrug spend
	spend_time status submit_review subscribe tableflip tag target_branch
	timeline title todo type unapprove unassign unassign_reviewer unlabel
	unlink unlock unsubscribe weight zoom
`
	.trim()
	.split(/\s+/);

const ACTION_LINE = new RegExp(`^/(?:${ACTIONS.join("|")})(?=\\s|$)`, "i");

/** The lines outside closed code fences of `text`. */
function* linesOutsideFences(text: string): Generator<string> {
	// GitLab drops every CR before it looks for a line's start
	const lines = text.replaceAll("\r", "").split("\n");
	for (let i = 0; i < lines.length; i++) {
		// A backtick fence has no backtick after it, or it is inline code
		const fence = /^(?:(`{3,})[^`]*|(~{3,}).*)$/.exec(lines[i]);
		const mark = fence?.[1] ?? fence?.[2];
		if (mark) {
			const closing = new RegExp(`^ {0,3}${mark[0]}{${mark.length},}\\s*$`);
			const end = lines.findIndex((line, at) => at > i && closing.test(line));
			// An unclosed fence hides nothing: older GitLabs read past it
			if (end > 0) {
				i = end;
				continue;
			}
		}
		yield lines[i];
	}
}

/** Why GitLab may not get `text`; undefined when it holds no quick action. */
export function quickActionRefusal(
	text: string | undefined,
): string | undefined {
	if (!text?.includes("/")) return undefined;
	for (const line of linesOutsideFences(text)) {
		const action = ACTION_LINE.exec(line)?.[0];
		if (!action) continue;
		return `GitLab would run the line that starts with "${action}" as a quick action; nothing was changed. Indent the line by a space, or put it in backticks or a code fence.`;
	}
	return undefined;
}
