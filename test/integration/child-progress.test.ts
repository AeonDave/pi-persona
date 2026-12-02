import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { runChildAgent } from "../../src/engine/child.ts";

const harness = fileURLToPath(new URL("../fixtures/child-progress.mjs", import.meta.url));

for (const phase of ["stream", "tool-end", "settle"]) {
	test(`a throwing ${phase} progress sink cannot prevent child settlement or cleanup`, async () => {
		// Isolate the regression: an escaping EventEmitter callback would otherwise crash the
		// test process itself. The inner engine still launches a real, short-lived Node child.
		const events = [
			{ type: "tool_execution_start", toolCallId: "call-1", toolName: "read" },
			{ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "completed" }], model: "stub/m", stopReason: "stop", usage: { input: 5, output: 3, cost: { total: 0.125 }, totalTokens: 8 } } },
		];
		const payload = events.map((event) => JSON.stringify(event)).join("\n") + "\n";
		const outer = await runChildAgent({ task: "progress containment harness" }, undefined, {
			resolveInvocation: () => ({ command: process.execPath, args: ["--import", "tsx", harness, phase, payload] }),
			hardTimeoutMs: 20_000,
		});
		assert.equal(outer.ok, true, outer.stderr || outer.errorMessage);
		const observed = JSON.parse(outer.output);
		assert.equal(observed.result.ok, true);
		assert.equal(observed.result.quiescent, true);
		assert.equal(observed.result.output, "completed");
		assert.equal(observed.result.model, "stub/m");
		assert.equal(observed.result.aborted, false);
		assert.equal(observed.result.timedOut, false);
		assert.equal(observed.result.usage.input, 5);
		assert.equal(observed.result.usage.output, 3);
		assert.equal(observed.result.usage.cost, 0.125);
		assert.equal(observed.result.usage.turns, 1);
		assert.equal(observed.failures, 1, "the targeted progress callback actually threw");
		assert.equal(observed.plain, 2, "a failed live update must not prevent the final snapshot");
		assert.deepEqual(observed.transitions, [
			{ phase: "start", callId: "call-1", name: "read" },
			{ phase: "end", callId: "call-1", name: "read", failed: true },
		]);
		assert.equal(observed.promptRemoved, true);
	});
}
