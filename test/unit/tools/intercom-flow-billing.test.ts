import assert from "node:assert/strict";
import { test } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { InProcessBus } from "../../../src/bus/inproc.ts";
import { PollGuard } from "../../../src/core/nudge.ts";
import { AsyncRunTracker } from "../../../src/engine/async.ts";
import { emptyUsage } from "../../../src/engine/stream.ts";
import { runInFlow, type FlowScope } from "../../../src/flow/scope.ts";
import { createRunBudget } from "../../../src/orchestration/run-budget.ts";
import { registerIntercomTool } from "../../../src/tools/intercom-tool.ts";
import { ChildUsageLedger } from "../../../src/ui/usage.ts";

type Tool = Parameters<ExtensionAPI["registerTool"]>[0];

test("intercom result called by a flow's script bills nothing: the flow's own result claims the run", async () => {
	const tracker = new AsyncRunTracker();
	const childUsage = new ChildUsageLedger();
	const bus = new InProcessBus();
	let discards = 0;
	const usage = { ...emptyUsage(), input: 7, output: 3, turns: 1 };
	const id = tracker.launch({ agent: "scout", task: "look" }, async () => ({ agent: "scout", output: "found it", usage, ok: true }));
	await new Promise((resolve) => setImmediate(resolve));
	childUsage.add(usage);
	bus.register("supervisor", "supervisor");
	bus.register("worker", "worker");
	bus.send("worker", "supervisor", "note for the supervisor");
	let tool!: Tool;
	registerIntercomTool({ registerTool: (definition: Tool) => { tool = definition; } } as ExtensionAPI, {
		tracker, bus, SUPERVISOR: "supervisor", childUsage, publishPersonaCost() {}, scanForSurrender: () => undefined,
		completionNotifier: { discard() { discards++; } },
	} as unknown as Parameters<typeof registerIntercomTool>[1]);
	const collect = (callId: string) => tool.execute(callId, { action: "result", to: id } as never, undefined, undefined, {} as never);

	// A nested result never reaches the transcript: usage billed on it would vanish from every total.
	const flow: FlowScope = { callId: "call-1", rootId: "async:run-9", onProgress() {}, joined: [], budget: createRunBudget({ maxChildren: 64, budgetTokens: 0, maxConcurrency: 4, timeoutMs: 1_000 }) };
	const nested = await runInFlow(flow, () => collect("call-1/1"));
	assert.equal(nested.isError, false);
	assert.equal((nested as { usage?: unknown }).usage, undefined);
	assert.equal(childUsage.pending().input, 7, "the spend is still unbilled");
	assert.deepEqual(flow.joined, [id]);
	// It is a read, not the supervisor's collection: the completion follow-up and unread notes stay.
	assert.equal(discards, 0);
	assert.doesNotMatch(JSON.stringify(nested.content), /note for the supervisor/);

	const own = await collect("call-2");
	assert.equal(discards, 1);
	assert.match(JSON.stringify(own.content), /note for the supervisor/);
	assert.equal((own as { usage?: { input?: number } }).usage?.input, 7, "the supervisor's own collection bills it");
	assert.equal(childUsage.pending().input, 0);
});

test("a script's status checks are not the supervisor's polling, and its result read carries no reminder", async () => {
	const tracker = new AsyncRunTracker();
	let finish!: () => void;
	const running = tracker.launch({ agent: "scout", task: "slow" }, () => new Promise((resolve) => { finish = () => resolve({ agent: "scout", output: "late", usage: emptyUsage(), ok: true }); }));
	const done = tracker.launch({ agent: "scout", task: "look" }, async () => ({ agent: "scout", output: "[BLOCKED] no access", usage: emptyUsage(), ok: true }));
	await new Promise((resolve) => setImmediate(resolve));
	let tool!: Tool;
	registerIntercomTool({ registerTool: (definition: Tool) => { tool = definition; } } as ExtensionAPI, {
		tracker, bus: new InProcessBus(), SUPERVISOR: "supervisor", childUsage: new ChildUsageLedger(), publishPersonaCost() {},
		pollGuard: new PollGuard(), STALL_FLAG_MS: 60_000, scanForSurrender: () => "REMINDER FOR THE MODEL", drainBusBlock: () => "",
		completionNotifier: { discard() {}, peekPending: () => [] },
	} as unknown as Parameters<typeof registerIntercomTool>[1]);
	const call = (callId: string, params: object) => tool.execute(callId, params as never, undefined, undefined, {} as never);
	const flow: FlowScope = { callId: "call-1", rootId: "async:run-9", onProgress() {}, joined: [], budget: createRunBudget({ maxChildren: 64, budgetTokens: 0, maxConcurrency: 4, timeoutMs: 1_000 }) };

	// The guard protects the supervisor's turn; a script holds no turn, and "end your turn" means nothing to it.
	const peeks = await runInFlow(flow, async () => [await call("call-1/1", { action: "peek" }), await call("call-1/2", { action: "peek" }), await call("call-1/3", { action: "result", to: running }), await call("call-1/4", { action: "result", to: running })]);
	assert.deepEqual(peeks.slice(0, 2).map((peek) => peek.isError), [false, false]);
	assert.doesNotMatch(JSON.stringify(peeks), /Checking again|terminate/);
	// ...and the script's checks left the supervisor's own streak untouched.
	assert.equal((await call("call-2", { action: "peek" })).isError, false, "the supervisor's first look passes");
	assert.equal((await call("call-3", { action: "peek" })).isError, true, "its unchanged repeat is still refused");

	// A reminder written for the model is never patched into data a script receives.
	const read = await runInFlow(flow, () => call("call-1/5", { action: "result", to: done }));
	assert.match(JSON.stringify(read.content), /\[BLOCKED\] no access/);
	assert.doesNotMatch(JSON.stringify(read.content), /REMINDER FOR THE MODEL/);
	assert.match(JSON.stringify((await call("call-4", { action: "result", to: done })).content), /REMINDER FOR THE MODEL/);
	finish();
});
