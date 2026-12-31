import { test } from "node:test";
import assert from "node:assert/strict";

import { attemptRecorder } from "../../../src/telemetry/attempts.ts";
import type { AttemptDescriptor } from "../../../src/telemetry/contract.ts";
import type { AgentResult } from "../../../src/orchestration/types.ts";

const result = (over: Partial<AgentResult> = {}): AgentResult => ({
	agent: "a", output: "OUTPUT-CANARY", ok: true,
	usage: { input: 5, output: 2, cacheRead: 30, cacheWrite: 1, cost: 0.5, contextTokens: 900, turns: 3 }, ...over,
});
const counters = { input: 5, output: 2, cacheRead: 30, cacheWrite: 1 };

test("counts the calls of each node separately and maps outcome, cause and amount", () => {
	const seen: AttemptDescriptor[] = [];
	const record = attemptRecorder({ publishAgentAttempt: (attempt) => { seen.push(attempt); return undefined; } });
	record("async:run-1", result({ ok: false, failureKind: "provider", modelUsed: "x/m", error: "ERROR-CANARY" }));
	record("async:run-1/peer", result({ ok: false, failureKind: "abort" }));
	record("async:run-1", result({ modelUsed: "y/m", usage: { ...result().usage, cost: 0 } }));
	assert.deepEqual(seen, [
		{ agentId: "async:run-1", attempt: 1, status: "failed", model: "x/m", failureKind: "provider", ...counters, costUsd: 0.5 },
		{ agentId: "async:run-1/peer", attempt: 1, status: "stopped", failureKind: "abort", ...counters, costUsd: 0.5 },
		// No positive amount: absent, because an unpriced call and a free one look the same here.
		{ agentId: "async:run-1", attempt: 2, status: "done", model: "y/m", ...counters },
	]);
	assert.doesNotMatch(JSON.stringify(seen), /CANARY/);
});

test("a missing or broken producer never reaches the run", () => {
	assert.doesNotThrow(() => attemptRecorder(undefined)("async:run-1", result()));
	assert.doesNotThrow(() => attemptRecorder({ publishAgentAttempt: () => { throw new Error("disk full"); } })("async:run-1", result()));
});
