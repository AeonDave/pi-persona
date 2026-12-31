import assert from "node:assert/strict";
import { test } from "node:test";

import { SessionManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { inFlightAgentCount } from "../../../src/ui/agent-tree.ts";
import { AsyncRunTracker } from "../../../src/engine/async.ts";
import { emptyUsage } from "../../../src/engine/stream.ts";
import { Semaphore } from "../../../src/orchestration/parallel.ts";
import { createBackgroundRuns } from "../../../src/tools/background-run.ts";
import { registerDelegateTool } from "../../../src/tools/delegate-tool.ts";
import { runInFlow, type FlowScope } from "../../../src/flow/scope.ts";
import { createRunBudget } from "../../../src/orchestration/run-budget.ts";
import { AgentTree } from "../../../src/ui/agent-tree.ts";
import { settleAsyncTreeNode } from "../../../src/ui/async-settlement.ts";

/** The tree and tracker are real. The extension's own terminal projection
 *  is registered first, exactly as in production, so the order in which listeners fire is the real one. */
function harness(preflight?: { reports(expected: number): string[]; notify(text: string): void }) {
	let tool: any;
	const tree = new AgentTree(() => 1_000);
	const tracker = new AsyncRunTracker();
	tracker.onComplete((run) => settleAsyncTreeNode(tree, run));
	const gates = new Map<string, { resolve(): void; progress(): void }>();
	let drains = 0;
	const deps: any = {
		lastCtx: undefined,
		controller: { activePersona: undefined, gate: () => undefined },
		agents: [{ name: "scout" }],
		contractNames: () => [],
		buildEngine: (_signal: unknown, onProgress: (snap: unknown) => void) => ({
			run: (spec: any) => new Promise((resolve) => {
				gates.set(spec.task, {
					resolve: () => resolve({ agent: spec.agent, output: "ok", usage: emptyUsage(), ok: true }),
					progress: () => onProgress({ output: "x", turns: 1, tokens: 5 }),
				});
			}),
		}),
		agentTree: tree,
		tracker,
		completionNotifier: { discard: () => {} },
		config: { ledgerV2: false },
		launchThinking: (spec: any) => spec.thinking,
		RUN_LIMITS: { maxConcurrency: 8, maxChildren: 8, timeoutMs: 1000 },
		publishAgentTool: () => {},
		attemptRecorder: () => () => {},
		stopRegistry: new Map(),
		steerRegistry: new Map(),
		drainBusBlock: () => { drains++; return "\n\n[pi-persona] unread note"; },
		startPeek: () => {},
		childUsage: { account: () => {}, accountMany: () => emptyUsage() },
		publishPersonaCost: () => {},
	};
	// A headless call joins its runs through the shared launcher, wired exactly as the extension wires it.
	deps.runs = createBackgroundRuns({ tracker, agentTree: tree, stopRegistry: deps.stopRegistry, slots: new Semaphore(8), completionNotifier: deps.completionNotifier, startPeek: deps.startPeek, childUsage: deps.childUsage, publishPersonaCost: deps.publishPersonaCost,
		...(preflight ? { reportLaunchWarnings: (_ctx: unknown, n: number) => preflight.reports(n) } : {}),
	});
	registerDelegateTool({ registerTool: (definition: unknown) => { tool = definition; } } as unknown as ExtensionAPI, deps);
	const launch = (tasks: number, hasUI = true, callId = "batch", batch = true) => {
		const sessionManager = SessionManager.inMemory(process.cwd());
		sessionManager.newSession({ id: "delegate-batch-row" });
		const workers = Array.from({ length: tasks }, (_, i) => ({ agent: "scout", task: `leg-${i}` }));
		return tool.execute(callId, batch ? { tasks: workers } : workers[0], undefined, undefined, {
			hasUI,
			ui: { notify: (text: string) => preflight?.notify(text) },
			modelRegistry: {
				getAll: () => [],
				getAvailable: () => [],
				getRegisteredProviderIds: () => [],
				getProvider: () => undefined,
				getRegisteredNativeProvider: () => undefined,
				getRegisteredProviderConfig: () => undefined,
			},
			sessionManager,
			isIdle: () => true,
			getContextUsage: () => undefined,
		});
	};
	const settle = async (task: string) => {
		gates.get(task)!.resolve();
		await new Promise<void>((resolve) => setImmediate(resolve));
	};
	return { tree, tracker, launch, settle, gates, drains: () => drains };
}

const header = (tree: AgentTree) => tree.snapshot().find((node) => node.id.startsWith("delegate:"));

test("storage launch advice reaches the operator before any run and survives in interactive and headless receipts", async () => {
	const observed: number[] = [];
	const notices: string[] = [];
	const warning = "Report storage unavailable";
	const h = harness({ reports(n) { observed.push(n); return [warning]; }, notify(text) {
		assert.equal(h.tracker.running().length, 0, "notify before tracker launch");
		notices.push(text);
	} });
	const batch = await h.launch(2);
	assert.equal(batch.isError, false);
	assert.deepEqual(batch.details.storageWarnings, [warning]);
	assert.match(batch.content[0].text, /Before launch: Report storage unavailable/);
	assert.equal(notices.length, 1);
	for (const task of ["leg-0", "leg-1"]) await h.settle(task);

	const single = h.launch(1, false, "single", false);
	await new Promise<void>((resolve) => setImmediate(resolve));
	await h.settle("leg-0");
	const completed = await single;
	assert.equal(completed.isError, false);
	assert.deepEqual(completed.details.storageWarnings, [warning]);
	assert.match(completed.content[0].text, /Before launch: Report storage unavailable/);
	assert.deepEqual(observed, [2, 1]);
	assert.equal(notices.length, 1, "headless advice remains in its receipt, without a UI toast");
});

test("an async fan-out gets ONE header row that counts settled legs and leaves with the last of them", async () => {
	const h = harness();
	await h.launch(3);
	const emissions: number[] = [inFlightAgentCount(h.tree.snapshot())];
	h.tree.onChange(() => emissions.push(inFlightAgentCount(h.tree.snapshot())));

	const group = header(h.tree)!;
	assert.equal(group.label, "delegate · 3 legs");
	assert.equal(group.kind, "delegate");
	assert.equal(group.status, "running");
	assert.equal(group.detail, "0/3 settled");
	assert.equal(group.parentId, undefined, "the header is a root row");
	const legs = h.tree.snapshot().filter((node) => node.id.startsWith("async:"));
	assert.equal(legs.length, 3);
	assert.ok(legs.every((leg) => leg.parentId === group.id), "every leg hangs under the header");

	await h.settle("leg-0");
	assert.equal(header(h.tree)?.detail, "1/3 settled");
	await h.settle("leg-1");
	assert.equal(header(h.tree)?.detail, "2/3 settled");
	assert.equal(h.tree.snapshot().filter((node) => node.id.startsWith("async:")).length, 3, "settled receipts remain inspectable until the batch ends");
	assert.equal(h.tree.snapshot().filter((node) => node.id.startsWith("async:") && node.status === "running").length, 1);
	await h.settle("leg-2");
	assert.deepEqual(h.tree.snapshot(), [], "the header leaves with the last leg");

	for (let i = 1; i < emissions.length; i++) {
		assert.ok(emissions[i]! <= emissions[i - 1]!, `the in-flight count never rises while a batch drains: ${emissions.join(",")}`);
	}
	assert.equal(emissions[0], 3, "the header is a container, never an extra agent");
});

test("the header settles as done before it leaves, so telemetry never reports a finished batch as stopped", async () => {
	const h = harness();
	await h.launch(2);
	const removed: string[] = [];
	h.tree.onChange((change) => {
		if (change.type === "removed") for (const node of change.nodes) if (node.id.startsWith("delegate:")) removed.push(node.status);
	});
	for (const task of ["leg-0", "leg-1"]) await h.settle(task);
	assert.deepEqual(removed, ["done"]);
});

test("a settlement that arrives after the tree was cleared cannot resurrect the header", async () => {
	const h = harness();
	await h.launch(3);
	h.tree.clear();
	for (const task of ["leg-0", "leg-1", "leg-2"]) await h.settle(task);
	assert.deepEqual(h.tree.snapshot(), []);
});

test("single legs, one-task batches and headless fan-outs stay ungrouped", async () => {
	const single = harness();
	await single.launch(1);
	assert.equal(header(single.tree), undefined, "a one-task call is a single leg");
	assert.equal(single.tree.snapshot().find((node) => node.id.startsWith("async:"))?.parentId, undefined);

	const headless = harness();
	const pending = headless.launch(2, false);
	await new Promise<void>((resolve) => setImmediate(resolve));
	assert.equal(header(headless.tree), undefined, "nothing renders a headless tree");
	for (const task of ["leg-0", "leg-1"]) await headless.settle(task);
	await pending;
});

test("a delegate a flow's script calls waits for its worker and leaves the supervisor's unread notes alone", async () => {
	const h = harness();
	const flow: FlowScope = { callId: "call-1", rootId: "async:run-9", onProgress() {}, joined: [], budget: createRunBudget({ maxChildren: 64, budgetTokens: 0, maxConcurrency: 4, timeoutMs: 1_000 }) };
	// Interactive, yet joined: the script needs the answer. The result goes to the script, so a note
	// drained into it would be lost to the supervisor.
	const joined = runInFlow(flow, async () => h.launch(1, true, "call-1/1"));
	await new Promise<void>((resolve) => setImmediate(resolve));
	await h.settle("leg-0");
	const result = await joined;
	assert.deepEqual(result.details.flowResults.map((run: { ok: boolean; output: string }) => [run.ok, run.output]), [[true, "ok"]]);
	assert.doesNotMatch(result.content[0].text, /unread note/);
	assert.equal(h.drains(), 0);
	assert.equal(flow.joined.length, 1);
	assert.equal(h.tracker.peek(flow.joined[0]!)?.delivery, "flow", "joined reports aren't ready for the supervisor");

	// The same call from the supervisor in a headless session is its own result, and takes the notes.
	const own = h.launch(1, false, "call-2");
	await new Promise<void>((resolve) => setImmediate(resolve));
	await h.settle("leg-0");
	assert.match((await own).content[0].text, /unread note/);
	assert.equal(h.drains(), 1);
});

test("a delegate call that does not fit a flow's budget starts no worker and tells the script", async () => {
	const h = harness();
	const flow: FlowScope = { callId: "call-1", rootId: "async:run-9", onProgress() {}, joined: [], budget: createRunBudget({ maxChildren: 1, budgetTokens: 0, maxConcurrency: 4, timeoutMs: 1_000 }) };
	await runInFlow(flow, async () => {
		const refused = await h.launch(2, true, "call-1/1");
		assert.equal(refused.isError, true);
		assert.match(refused.content[0].text, /^flow: this call would start 2 runs and the flow's budget has 1 of 1 left/);
		assert.equal(h.tracker.running().length, 0, "nothing was launched");

		const admitted = h.launch(1, true, "call-1/2");
		await new Promise<void>((resolve) => setImmediate(resolve));
		await h.settle("leg-0");
		assert.equal((await admitted).isError, false);

		const spent = await h.launch(1, true, "call-1/3");
		assert.match(spent.content[0].text, /^flow: the script has started its 1 run/);
	});
	// The same call from the supervisor is not the flow's: no budget applies.
	const own = h.launch(2, true, "call-2");
	assert.equal((await own).isError, false);
	for (const task of ["leg-0", "leg-1"]) await h.settle(task);
});
