import assert from "node:assert/strict";
import { test } from "node:test";

import { flowOf, inRunningFlow, runInFlow, type FlowScope } from "../../../src/flow/scope.ts";

test("only a call the flow's script issued belongs to the flow", async () => {
	const flow: FlowScope = { callId: "call-1", rootId: "async:run-1", onProgress() {}, joined: [] };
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
	const flow: FlowScope = { callId: "call-1", rootId: "async:run-1", onProgress() {}, joined: [] };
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
