import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { renderContinuity, SupervisorContinuity, type ContinuitySnapshot } from "../core/supervisor-continuity.ts";

/** Observe native compaction and add a request-local snapshot, without writing history or waking Pi. */
export function installSupervisorContinuity(pi: ExtensionAPI, snapshot: () => ContinuitySnapshot): void {
	const state = new SupervisorContinuity();
	const latestCompaction = (ctx: ExtensionContext) => ctx.sessionManager.getBranch().findLast((entry) => entry.type === "compaction");
	pi.on("session_compact", (event, ctx) => {
		// Pi 1.7 resolves the event entry by the first matching summary text. If it repeats,
		// the latest entry on the active branch owns the request projection.
		const compaction = latestCompaction(ctx);
		if (compaction && compaction.summary === event.compactionEntry.summary) state.arm(ctx.sessionManager.getSessionId(), compaction.id);
	});
	pi.on("context_with_system", (event, ctx) => {
		if (!state.armed) return;
		const compaction = latestCompaction(ctx);
		if (!state.applies(ctx.sessionManager.getSessionId(), compaction?.id) || !compaction) return;
		// Pi projects only the latest branch compaction, retaining its timestamp on the summary.
		// The forced-prompt projection can replace every system message after this hook.
		const timestamp = Date.parse(compaction.timestamp);
		const index = event.messages.findIndex((message) => message.role === "compactionSummary" && message.timestamp === timestamp);
		const summary = event.messages[index];
		if (summary?.role !== "compactionSummary") return;
		const content = renderContinuity(snapshot(), Date.now());
		state.prepared();
		if (!content) return;
		const messages = event.messages.slice();
		messages[index] = { ...summary, summary: `${summary.summary}\n\n${content}` };
		return { messages };
	});
	pi.on("turn_end", ({ message }) => {
		if (message.role === "assistant" && (message.stopReason === "stop" || message.stopReason === "toolUse")) state.response();
	});
}
