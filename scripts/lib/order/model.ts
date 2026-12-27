/**
 * Work order rules. Every function here is pure apart from mutating the order
 * it is handed; reading, locking, and writing live in store.ts. The rules
 * live in model/ by concern; this module is their one entry point.
 */
export {
	closeIfComplete,
	markTicketDone,
	recordMerge,
} from "./model/close.js";
export { adoptImported, handOff, reclaim } from "./model/handoff.js";
export {
	assertAcceptsTickets,
	assertSegment,
	assertSha,
	assertWritable,
	describeStaleness,
	findTicket,
	hasLeft,
	isSegment,
	localDate,
	newOrder,
	nextCode,
	parseOrderId,
	reviewStaleness,
	type Stamp,
} from "./model/ids.js";
export {
	adoptCarried,
	applyReturnNotice,
	assertNoticeable,
	buildCarryNotice,
	buildReturnNotice,
	markCarriedAway,
} from "./model/notices.js";
export {
	addTickets,
	assertReturnable,
	assertReviewable,
	assertReworkable,
	dropTicket,
	markInReview,
	parseTestRun,
	returnTickets,
	reworkTicket,
	sealOrder,
	setTicket,
	setTrain,
	type TicketFields,
	withdrawTickets,
} from "./model/tickets.js";
export { validateOrder, validateReturnNotice } from "./model/validate.js";
