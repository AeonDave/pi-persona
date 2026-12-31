import { test } from "node:test";
import assert from "node:assert/strict";

import type { StrategyEngine } from "../../../src/orchestration/sdk.ts";
import type { AgentResult } from "../../../src/orchestration/types.ts";
import { resolveStrategyName, runPersonaStrategy } from "../../../src/persona/orchestrate.ts";

const LIMITS = { maxChildren: 8, maxConcurrency: 4, timeoutMs: 1000, budgetTokens: 1000 };
const usage = () => ({ input: 1, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 1 });

test("resolveStrategyName resolves an explicit strategy, or parallel → fanout", () => {
	assert.equal(resolveStrategyName({ mode: "strategy", strategy: "magi" }), "magi");
	assert.equal(resolveStrategyName({ mode: "parallel" }), "fanout");
	assert.equal(resolveStrategyName({ mode: "pipeline" }), "pipeline");
	assert.equal(resolveStrategyName({ mode: "solo" }), undefined);
});

test("resolveStrategyName throws for a declared orchestration mode whose name key is missing", () => {
	assert.throws(() => resolveStrategyName({ mode: "strategy" }), /mode: strategy.*strategy:/s);
});

test("runPersonaStrategy runs the persona's strategy with its roster + params", async () => {
	const engine: StrategyEngine = {
		run: async (s): Promise<AgentResult> => ({
			agent: s.agent,
			output: `o:${s.agent}`,
			structured: { vote: "X", confidence: 0.5 },
			usage: usage(),
			ok: true,
		}),
	};
	const r = await runPersonaStrategy({ mode: "strategy", strategy: "magi", roster: "magi", params: { aggregate: "majority" } }, "decide", {
		engine,
		teams: { magi: ["melchior", "balthasar", "casper"] },
		limits: LIMITS,
	});
	assert.ok(r);
	assert.match(r.output, /— magi: winner.*· tally/);
});

test("runPersonaStrategy returns null for a non-runnable (solo) persona", async () => {
	const engine: StrategyEngine = { run: async (s) => ({ agent: s.agent, output: "", usage: usage(), ok: true }) };
	const r = await runPersonaStrategy({ mode: "solo" }, "t", { engine, teams: {}, limits: LIMITS });
	assert.equal(r, null);
});

test("runPersonaStrategy throws a clear error for a named-but-unknown strategy (not a silent null)", async () => {
	const engine: StrategyEngine = { run: async (s) => ({ agent: s.agent, output: "", usage: usage(), ok: true }) };
	await assert.rejects(
		() => runPersonaStrategy({ mode: "strategy", strategy: "nope", roster: "magi" }, "t", { engine, teams: { magi: ["a"] }, limits: LIMITS }),
		/unknown strategy "nope".*fanout|judge|magi|pipeline/s,
	);
});

test("runPersonaStrategy canSpawn denies a roster member without calling the engine", async () => {
	let runs = 0;
	const engine: StrategyEngine = {
		run: async (s) => {
			runs++;
			return { agent: s.agent, output: "o", usage: usage(), ok: true };
		},
	};
	const r = await runPersonaStrategy(
		{ mode: "strategy", strategy: "fanout", roster: "t" },
		"task",
		{
			engine,
			teams: { t: ["scout", "ghost"] },
			limits: LIMITS,
			canSpawn: (agent) => agent !== "ghost",
		},
	);
	assert.ok(r);
	assert.equal(runs, 1, "the denied member never reaches the engine");
	assert.match(r.output, /may not spawn "ghost"/);
});

test("runPersonaStrategy keeps the paid members of a run its child limit cut short, labelled as a limit stop", async () => {
	let runs = 0;
	const engine: StrategyEngine = {
		run: async (s): Promise<AgentResult> => {
			runs++;
			return { agent: s.agent, output: `answer:${s.agent}`, usage: usage(), ok: true };
		},
	};
	const r = await runPersonaStrategy({ mode: "parallel", roster: "pair" }, "t", {
		engine, teams: { pair: ["first", "second"] }, limits: { ...LIMITS, maxChildren: 1, maxConcurrency: 1 },
	});
	assert.equal(runs, 1);
	assert.equal(r?.ok, false);
	assert.equal(r?.failureKind, "limit");
	assert.match(r?.output ?? "", /answer:first/, "the member already paid for survives");
	assert.match(r?.output ?? "", /\[second\] failed \(limit\)/);
});

test("a fatal strategy exception promptly cancels active siblings and silences their late UI events", { timeout: 1_000 }, async () => {
	const fatal = new Error("host status callback failed");
	const caller = new AbortController();
	const started: string[] = [];
	const published: string[] = [];
	const billed: string[] = [];
	let enterSibling!: () => void;
	const siblingEntered = new Promise<void>((resolve) => { enterSibling = resolve; });
	let releaseSibling!: () => void;
	const siblingBlocked = new Promise<void>((resolve) => { releaseSibling = resolve; });
	let captureSibling!: (result: AgentResult) => void;
	const siblingResult = new Promise<AgentResult>((resolve) => { captureSibling = resolve; });
	let siblingCancelled = false;
	let siblingFinished = false;
	const run = runPersonaStrategy({ mode: "parallel", roster: "panel" }, "t", {
		engine: {
			async run(spec, progress, signal, steerable) {
				started.push(spec.agent);
				if (spec.agent === "first") await siblingEntered;
				if (spec.agent === "sibling") {
					assert.ok(signal);
					signal.addEventListener("abort", () => { siblingCancelled = true; }, { once: true });
					enterSibling();
					await siblingBlocked;
					progress?.({ tokens: 1, output: "partial" });
					steerable?.(() => {});
					siblingFinished = true;
					return { agent: spec.agent, output: "partial", usage: usage(), ok: false, error: "cancelled", failureKind: "abort" };
				}
				return { agent: spec.agent, output: "answer", usage: usage(), ok: true };
			},
		},
		teams: { panel: ["first", "sibling", "queued"] },
		limits: { ...LIMITS, maxConcurrency: 2 },
		signal: caller.signal,
		onAgentStatus: (agent, status) => {
			if (agent === "first" && status === "done") throw fatal;
			published.push(`${agent}:${status}`);
		},
		onAgentProgress: (agent) => { published.push(`${agent}:progress`); },
		onAgentSteerable: (agent) => { published.push(`${agent}:steerable`); },
		onAgentResult: (result) => { if (result.agent === "sibling") captureSibling(result); },
		onAgentAttempt: (_result, key) => { billed.push(key); },
	});
	try {
		await assert.rejects(run, (error) => error === fatal);
		assert.equal(siblingFinished, false, "error delivery does not wait for an engine's cancellation cleanup");
		assert.equal(siblingCancelled, true, "the already-running sibling received the cancellation");
		assert.equal(caller.signal.aborted, false, "fatal cleanup is scoped to this strategy invocation");
	} finally {
		releaseSibling();
	}
	const result = await siblingResult;
	assert.equal(result.output, "partial", "the terminal capture still receives partial work");
	assert.deepEqual(published, ["first:running", "sibling:running"]);
	assert.deepEqual(billed, ["first", "sibling"], "silenced UI does not make the late sibling's call free");
	await new Promise<void>((resolve) => setImmediate(resolve));
	assert.deepEqual(started, ["first", "sibling"], "the remaining queued member never launched");
});

test("a strategy member's ordinary failure leaves its siblings running and retains their results", async () => {
	const run = await runPersonaStrategy({ mode: "parallel", roster: "panel" }, "t", {
		engine: {
			async run(spec, _progress, signal) {
				if (spec.agent === "first") return { agent: spec.agent, output: "", usage: usage(), ok: false, error: "model failed", failureKind: "agent" };
				assert.equal(signal?.aborted, false);
				return { agent: spec.agent, output: "sibling's answer", usage: usage(), ok: true };
			},
		},
		teams: { panel: ["first", "sibling"] },
		limits: { ...LIMITS, maxConcurrency: 1 },
	});
	assert.equal(run?.ok, false);
	assert.match(run?.output ?? "", /model failed/);
	assert.match(run?.output ?? "", /sibling's answer/);
	assert.equal(run?.usage.input, 2);
});

test("caller cancellation still reports the stopped member's status", async () => {
	const caller = new AbortController();
	const statuses: string[] = [];
	let sawAbort: boolean | undefined;
	const run = await runPersonaStrategy({ mode: "parallel", roster: "panel" }, "t", {
		engine: {
			async run(spec, _progress, signal) {
				caller.abort();
				sawAbort = signal?.aborted;
				return { agent: spec.agent, output: "partial", usage: usage(), ok: false, error: "cancelled", failureKind: "abort" };
			},
		},
		teams: { panel: ["worker"] },
		limits: LIMITS,
		signal: caller.signal,
		onAgentStatus: (_agent, status, result) => { statuses.push(result?.failureKind ?? status); },
	});
	assert.equal(sawAbort, true);
	assert.deepEqual(statuses, ["running", "abort"]);
	assert.equal(run?.failureKind, "abort");
});
