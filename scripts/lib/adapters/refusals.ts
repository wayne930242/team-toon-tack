/** What `ttt done` says of a ticket someone canceled at its source. */
export function canceledRefusal(
	id: string,
	source: string,
	status: string,
): string {
	return `${id} is canceled at ${source} (${status}); ttt does not complete it, and nothing changed. If its work did land, reopen it first ('ttt status ${id} --set todo'), then close it.`;
}
