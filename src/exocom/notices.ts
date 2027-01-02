/** Operator toasts and bounded delivery text for messages from other Pi sessions. */
import { boundCompletionSurface } from "../engine/async.ts";

export interface ExocomQueuedToast {
	label: string;
	inReplyTo: string | undefined;
}

export function formatExocomQueuedToast(label: string, inReplyTo: string | undefined): string {
	return `exocom: ${inReplyTo === undefined ? "message" : "reply"} from ${label} queued`;
}

export function formatExocomQueuedBatchToast(items: readonly ExocomQueuedToast[]): string {
	if (items.length === 0) return "";
	const first = items[0]!;
	if (items.length === 1) return formatExocomQueuedToast(first.label, first.inReplyTo);
	const counts = new Map<string, number>();
	for (const item of items) counts.set(item.label, (counts.get(item.label) ?? 0) + 1);
	const senders = [...counts.entries()];
	const visible = senders.slice(0, 3).map(([label, count]) => count > 1 ? `${label} ×${count}` : label);
	const omitted = senders.length - visible.length;
	return `exocom: ${items.length} messages/replies queued from ${visible.join(", ")}${omitted > 0 ? `, +${omitted} more` : ""}`;
}

export function boundExocomInboundBatch(items: readonly string[]): string {
	return boundCompletionSurface(
		items.join("\n\n"),
		"exocom inbound message truncated: it is larger than one delivery carries",
	);
}

export function shouldReportHeartbeatFailure(consecutiveFailures: number): boolean {
	return consecutiveFailures === 1 || consecutiveFailures % 10 === 0;
}
