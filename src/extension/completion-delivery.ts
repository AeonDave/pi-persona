/** Unread worker notes share automatic completion delivery or explicit live result collection, never a new polling timer. */
import type { TurnEndEvent, TurnEndEventResult } from "@earendil-works/pi-coding-agent";
import type { InProcessBus } from "../bus/inproc.ts";
import { HANDOFF_TOOL_NAMES } from "../core/nudge.ts";
import { runOrdinal } from "../core/session-runs.ts";
import { MAX_ASYNC_STATUS_ROWS, type AsyncRun, type AsyncRunTracker } from "../engine/async.ts";
import { deliverPendingNotes, formatPendingNotes } from "../tools/pending-notes.ts";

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

export function canDeliverPersonaNotification(orchestrating: boolean, processingDeferred: boolean, hostIdle: boolean): boolean {
	return !orchestrating && !processingDeferred && hostIdle;
}
