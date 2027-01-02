/** Unread worker notes ride on a delivery or an explicit collection, never on a timer of their own. */
import type { Envelope, InProcessBus } from "../bus/inproc.ts";
import { boundCompletionSurface, MAX_COMPLETION_REPORT_CHARS } from "../engine/async.ts";
import { formatIntercomDelivery } from "./intercom.ts";

/** Commit only the snapshot successfully delivered; live asks and later arrivals remain unread. */
export function deliverPendingNotes(bus: Pick<InProcessBus, "pending" | "takeWhere">, self: string, deliver: (messages: Envelope[]) => void): boolean {
	const unread = bus.pending(self).filter((message) => !message.expectsReply);
	if (!unread.length) return false;
	const ids = new Set(unread.map((message) => message.id));
	deliver(unread);
	bus.takeWhere(self, (message) => !message.expectsReply && ids.has(message.id));
	return true;
}

/** Bound both delivery paths while keeping every drained note's retrieval id in the retained tail. */
export function formatPendingNotes(prefix: string, unread: Envelope[]): string {
	const block = formatIntercomDelivery(unread, { maxBatchChars: MAX_COMPLETION_REPORT_CHARS });
	const footer = `Intercom message ids: ${unread.map((message) => message.id).join(", ")}.`;
	return boundCompletionSurface(`${prefix}\n\n${block}\n\n${footer}`,
		'delivery truncated at 12000 characters; use intercom { action:"results" } / { action:"result", to:"<run-id>" } for reports, or { action:"message", messageId:"<id>" } for messages while retained');
}
