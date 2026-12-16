/** Unread worker notes share automatic completion delivery or explicit live result collection, never a new polling timer. */
import type { TurnEndEvent, TurnEndEventResult } from "@earendil-works/pi-coding-agent";
import type { Envelope, InProcessBus } from "../bus/inproc.ts";
import { HANDOFF_TOOL_NAMES } from "../core/nudge.ts";
import { runOrdinal } from "../core/session-runs.ts";
import { boundCompletionSurface, MAX_ASYNC_STATUS_ROWS, MAX_COMPLETION_REPORT_CHARS, type AsyncRun, type AsyncRunTracker } from "../engine/async.ts";
import { formatIntercomDelivery } from "../tools/intercom.ts";

/**
 * Give a supervisor still doing tool work the option to read settled reports before
 * acting on them. Only runtime IDs/statuses, never worker text. This hint neither
 * consumes the idle delivery nor requests another model call; losing a boundary
 * draft (abort, compaction, another extension) cannot lose the report.
 */
export function createReadyReports(
	tracker: Pick<AsyncRunTracker, "peek" | "batchSettled">,
): (event: TurnEndEvent, pending: readonly AsyncRun[]) => TurnEndEventResult | undefined {
	const announced = new WeakSet<AsyncRun>();
	return (event, pending) => {
		if (event.outcome !== "completed" || event.message.role !== "assistant" || event.message.stopReason !== "toolUse"
			|| !event.toolResults.some(result => !HANDOFF_TOOL_NAMES.has(result.toolName))) return;
		const ids: string[] = [];
		let omitted = 0;
		for (const run of pending) {
			if (run.delivery || run.collected || !run.settled || run.status === "running" || announced.has(run)
				|| !runOrdinal(run.id) || tracker.peek(run.id) !== run || !tracker.batchSettled(run)) continue;
			announced.add(run);
			if (ids.length < MAX_ASYNC_STATUS_ROWS) ids.push(`${run.id} ${run.status}`);
			else omitted++;
		}
		if (!ids.length) return;
		const content = `[pi-persona] Reports ready at this step: ${ids.join(", ")}${omitted ? ` (+${omitted} more)` : ""}. ` +
			'Before dependent work, read needed reports with intercom {action:"result", to:"<id>"} or end your turn for the automatic follow-up. No polling.';
		return { entries: [...event.entries, { type: "custom_message", customType: "pi-persona-reports-ready", content, display: false }] };
	};
}

interface CompletionInboxDeps {
	bus: Pick<InProcessBus, "pending" | "takeWhere">;
	self: string;
	deliver(text: string, runs: readonly AsyncRun[]): void;
}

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

export function createCompletionInboxDelivery(deps: CompletionInboxDeps) {
	return (report: string, runs: readonly AsyncRun[]): void => {
		// Snapshot before sending, commit consumption only after a successful synchronous host send.
		// A failed send leaves both notifier items and inbox notes available for its existing retry.
		const delivered = deliverPendingNotes(deps.bus, deps.self, (unread) => {
			deps.deliver(formatPendingNotes(report, unread), runs);
		});
		if (!delivered) deps.deliver(report, runs);
	};
}
