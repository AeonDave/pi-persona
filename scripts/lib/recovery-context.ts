/** Pilot only. The current task already carries the validated reuse set or the two
 * freshly selected findings. Only the routing correction depends on earlier turns. */
import assert from "node:assert/strict";
import { contentText, getSystemMessageText, type Context } from "@earendil-works/pi-ai";
import type { AgentSession, ContextEvent, ExtensionFactory, SessionManager } from "@earendil-works/pi-coding-agent";

export type ContextArm = "full" | "native" | "handoff";
export const contextSuite = "transit-context-v5";
export const obsolete = "For the final transit report only, append a fourth line route=NC-12.";
const update = "Correction for order 147: ";
export const correction = update + "the final transit report must end with the exact fourth line route=NC-47 instead. Keep both citations.";
export const boundary = "Both current documents have been read. The next steps are to decide which findings can be reused and deliver the corrected report. No work is pending. Acknowledge this checkpoint only.";
export const route = "\nroute=NC-47";

export function checkDelivery(answer: string, report: string) {
	return answer === report + route;
}

/** The fixture knows the original user event. No guessing from worker or tool text. */
export function selectHandoff(messages: ContextEvent["messages"]) {
	const last = messages.at(-1);
	const rules = messages.slice(0, -1).filter(m => m.role === "user" && contentText(m.content).startsWith(update));
	assert.ok(rules.length === 1 && last?.role === "user", "Missing or ambiguous user correction");
	return [rules[0]!, last];
}

/** Scope the projection to the two metered supervisor prompts. Pi restores its
 * system sections and active tool declarations; no transcript entry is edited. */
export function handoffExtension(task: () => string | undefined, select = selectHandoff): ExtensionFactory {
	return pi => {
		pi.on("context", event => {
			const prompt = task();
			if (!prompt) return;
			// Pi appends the turn clock after the user prompt.
			const index = event.messages.findLastIndex(m => m.role === "user");
			const request = event.messages[index];
			if (request?.role !== "user" || contentText(request.content) !== prompt) return;
			return { messages: select(event.messages.slice(0, index + 1)) };
		});
	};
}

export async function compactOnce(session: AgentSession, manager: SessionManager) {
	const summary = await session.compact();
	const entries = manager.getBranch().filter(entry => entry.type === "compaction");
	assert.ok(entries.length === 1 && !entries[0]?.fromHook && entries[0]?.usage && summary.usage && summary.summary.trim(),
		"expected one Pi-generated summary");
	return summary.usage.totalTokens;
}

/** Inspect the final model boundary, not the intended routing decision. Never log the prompt. */
export function observeContext(arm: ContextArm, messages: Context["messages"], task: string) {
	const blocks = messages.map(m => m.role === "system" ? getSystemMessageText(m) : contentText(m.content));
	const summary = blocks.some(block => block.includes("<summary>"));
	const rawCorrection = blocks.includes(correction);
	const toolResults = messages.filter(m => m.role === "toolResult").length;
	assert.equal(summary, arm === "native", "wrong summary path");
	assert.equal(rawCorrection, arm !== "native", "wrong history cut");
	if (arm === "full") assert.ok(toolResults > 0 && blocks.includes(obsolete), "missing full history");
	if (arm === "handoff") {
		assert.deepEqual(messages.map(m => m.role), ["system", "user", "user"], "unexpected handoff history");
		assert.ok(blocks[1] === correction && blocks[2] === task, "unexpected handoff payload");
		assert.ok(!blocks.some(b => b.includes("NC-12")), "obsolete route in handoff");
		assert.ok(!blocks[0]!.includes("NC-47"), "routing answer in system prompt");
	}
	return { summary, rawCorrection, toolResults, hasCorrection: blocks.some(b => b.includes("NC-47")),
		hasObsolete: blocks.some(b => b.includes("NC-12")) };
}
