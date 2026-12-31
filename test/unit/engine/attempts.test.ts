import { test } from "node:test";
import assert from "node:assert/strict";

import { withAttemptObserver } from "../../../src/engine/attempts.ts";
import { withModelFallback } from "../../../src/engine/fallback.ts";
import type { AgentRunSpec, StrategyEngine } from "../../../src/orchestration/sdk.ts";
import type { AgentResult } from "../../../src/orchestration/types.ts";

const usage = (input: number, cost: number): AgentResult["usage"] => ({ input, output: 1, cacheRead: 0, cacheWrite: 0, cost, contextTokens: input, turns: 1 });
const spec: AgentRunSpec = { agent: "a", task: "t", model: "m" };
const models = [{ provider: "one", id: "m" }, { provider: "two", id: "m" }];

test("under the fallback it sees every route with its own usage, and the parts make the whole", async () => {
	const seen: AgentResult[] = [];
	const base: StrategyEngine = { run: async (s) => s.model === "two/m"
		? { agent: "a", output: "done", usage: usage(7, 0.2), ok: true, modelUsed: "two/m" }
		: { agent: "a", output: "", usage: usage(100, 0.5), ok: false, failureKind: "provider", modelUsed: "one/m" } };
	const total = await withModelFallback(withAttemptObserver(base, (r) => seen.push(r)), { models }).run(spec);
	assert.deepEqual(seen.map((r) => [r.modelUsed, r.ok, r.usage.input]), [["one/m", false, 100], ["two/m", true, 7]]);
	assert.equal(total.usage.input, 107);
	assert.equal(total.usage.cost, seen[0]!.usage.cost + seen[1]!.usage.cost);
});

test("it forwards the call unchanged, and neither a throwing observer nor a rejected engine changes the outcome", async () => {
	const args: unknown[] = [];
	const answer: AgentResult = { agent: "a", output: "done", usage: usage(1, 0), ok: true };
	const observed = withAttemptObserver({ run: async (...all) => { args.push(...all); return answer; } }, () => { throw new Error("observer broke"); });
	const progress = (): void => {}, steer = (): void => {}, signal = new AbortController().signal;
	assert.equal(await observed.run(spec, progress, signal, steer), answer, "the very result the engine returned");
	assert.deepEqual(args, [spec, progress, signal, steer]);

	let calls = 0;
	const broken = withAttemptObserver({ run: async () => { throw new Error("engine exploded"); } }, () => { calls++; });
	await assert.rejects(broken.run(spec), /engine exploded/);
	assert.equal(calls, 0, "a rejection reports no usage, so there is nothing to observe");
});
