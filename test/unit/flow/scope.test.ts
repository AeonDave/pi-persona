import assert from "node:assert/strict";
import { test } from "node:test";

import { emptyUsage } from "../../../src/engine/stream.ts";
import { admitFlowRuns, flowOf, inRunningFlow, runInFlow, type FlowScope } from "../../../src/flow/scope.ts";
import { createRunBudget } from "../../../src/orchestration/run-budget.ts";

const budget = (maxChildren = 64, budgetTokens = 0) => createRunBudget({ maxChildren, budgetTokens, maxConcurrency: 4, timeoutMs: 1_000 });

test("only a call the flow's script issued belongs to the flow", async () => {
	const flow: FlowScope = { callId: "call-1", rootId: "async:run-1", onProgress() {}, joined: [], budget: budget() };
	assert.equal(flowOf("call-1/1"), undefined, "no script is running here");
	let later!: Promise<FlowScope | undefined>;
	await runInFlow(flow, async () => {
		assert.equal(flowOf("call-1/1"), flow);
		await new Promise((resolve) => setImmediate(resolve));
		assert.equal(flowOf("call-1/2"), flow, "the scope follows the script's awaits");
		// What a tool the script called leaves running (a timer, a worker's wake) keeps the scope. A call
		// the supervisor issues from there has an id of its own, so it is not the flow's.
		later = new Promise((resolve) => setTimeout(() => resolve(flowOf("call-2")), 1));
		assert.equal(flowOf("call-10/1"), undefined, "another call whose id merely starts the same");
	});
	assert.equal(await later, undefined);
});

test("a script's calls are known as its own from anywhere, for as long as it runs", async () => {
	const flow: FlowScope = { callId: "call-1", rootId: "async:run-1", onProgress() {}, joined: [], budget: budget() };
	let release!: () => void;
	const ran = runInFlow(flow, () => new Promise<void>((resolve) => { release = resolve; }));
	assert.equal(inRunningFlow("call-1/3"), true, "asked outside the script's own call chain");
	assert.equal(inRunningFlow("call-1"), false, "the flow call itself is the supervisor's");
	assert.equal(inRunningFlow("call-10/1"), false);
	release();
	await ran;
	assert.equal(inRunningFlow("call-1/3"), false);
	await assert.rejects(runInFlow(flow, async () => { throw new Error("script host failed"); }));
	assert.equal(inRunningFlow("call-1/3"), false, "a failed script is over too");
});

test("a flow's budget admits the runs of one call together or not at all", () => {
	const flow: FlowScope = { callId: "call-1", rootId: "async:run-1", onProgress() {}, joined: [], budget: budget(3) };
	assert.equal(admitFlowRuns(flow, 2), undefined);
	assert.match(admitFlowRuns(flow, 2) ?? "", /start 2 runs.*1 of 3 left/, "a batch that does not fit takes nothing");
	assert.equal(admitFlowRuns(flow, 1), undefined, "the run that was left is still there");
	assert.match(admitFlowRuns(flow, 1) ?? "", /started its 3 runs/);
});

test("a flow's budget refuses a new run once the runs it waited for spent its tokens", () => {
	const flow: FlowScope = { callId: "call-1", rootId: "async:run-1", onProgress() {}, joined: [], budget: budget(64, 100) };
	assert.equal(admitFlowRuns(flow, 1), undefined);
	flow.budget.charge({ ...emptyUsage(), input: 70, output: 40 });
	assert.match(admitFlowRuns(flow, 1) ?? "", /token budget \(100\) is spent \(110 tokens used\)/);
	assert.equal(flow.budget.remaining.children, 63, "a refused run is not counted");
});
