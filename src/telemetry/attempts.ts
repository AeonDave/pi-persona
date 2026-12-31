/** Turns finished engine calls into `agent.attempt` events. */

import type { AgentResult } from "../orchestration/types.ts";
import type { TelemetryProducer } from "./producer.ts";

export type AttemptRecorder = (agentId: string, result: AgentResult) => void;

/**
 * One recorder per run. It keeps the producer that was live at launch, so a worker settling after its
 * session ended is dropped by the stopped producer instead of being reported to the next session, and
 * it counts the calls of each node, so a consumer can tell a lost first call from a run that had one.
 */
export function attemptRecorder(producer: Pick<TelemetryProducer, "publishAgentAttempt"> | undefined): AttemptRecorder {
	const calls = new Map<string, number>();
	return (agentId, { ok, failureKind, modelUsed, usage }) => {
		const attempt = (calls.get(agentId) ?? 0) + 1;
		calls.set(agentId, attempt);
		try {
			producer?.publishAgentAttempt({
				agentId,
				attempt,
				status: ok ? "done" : failureKind === "abort" ? "stopped" : "failed",
				...(modelUsed ? { model: modelUsed } : {}),
				...(!ok && failureKind ? { failureKind } : {}),
				input: usage.input,
				output: usage.output,
				cacheRead: usage.cacheRead,
				cacheWrite: usage.cacheWrite,
				...(usage.cost > 0 ? { costUsd: usage.cost } : {}),
			});
		} catch {
			// Telemetry is best-effort: it can never cost a run its result.
		}
	};
}
