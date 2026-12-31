import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { SessionManager, type ExtensionAPI, type ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import { CONVERSATION_ENTRY, CONVERSATION_MAX_LINEAGES, ConversationStore } from "../../src/conversations/store.ts";
import { AsyncRunTracker } from "../../src/engine/async.ts";
import { emptyUsage } from "../../src/engine/stream.ts";
import { WorkerConversations } from "../../src/extension/conversations.ts";
import { SessionResults } from "../../src/extension/results.ts";
import { Semaphore } from "../../src/orchestration/parallel.ts";
import type { AgentRunSpec } from "../../src/orchestration/sdk.ts";
import { RESULT_MAX_ENTRIES, TERMINAL_RESULT_ENTRY } from "../../src/results/types.ts";
import { createBackgroundRuns } from "../../src/tools/background-run.ts";
import { registerCouncilTool } from "../../src/tools/council.ts";
import { registerDelegateTool } from "../../src/tools/delegate-tool.ts";
import { registerFlowTool } from "../../src/tools/flow.ts";
import { AgentTree } from "../../src/ui/agent-tree.ts";
import { ChildUsageLedger } from "../../src/ui/usage.ts";

const fingerprint = "a".repeat(64);
const model = "fixture/reader";
const ok = { agent: "reader", output: "work completed", ok: true, usage: emptyUsage(), modelUsed: model };
const limits = { maxConcurrency: 2, maxChildren: 8, timeoutMs: 1_000, budgetTokens: 0 };

function seed(manager: SessionManager, root: string, reports: boolean, transcripts: number): void {
	manager.appendMessage({ role: "user", content: "offline storage fixture", timestamp: 1 });
	manager.appendMessage({ role: "assistant", content: [{ type: "text", text: "offline storage fixture" }], api: "openai-responses", provider: "fixture", model: "reader", stopReason: "stop", timestamp: 2,
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
	const owner = new SessionResults({ appendEntry: (type, data) => { manager.appendCustomEntry(type, data); } });
	owner.activate({ sessionManager: manager } as unknown as ExtensionToolContext);
	if (reports) {
		const capture = owner.bind("fixture");
		for (let n = 0; n < RESULT_MAX_ENTRIES; n++) assert.equal(capture(`seed-${n}`, ok).storage, "session-entry");
	}
	if (transcripts) {
		const store = new ConversationStore({ sessionId: manager.getSessionId(), sessionFile: manager.getSessionFile(), entries: () => manager.getEntries(),
			append: (type, data) => { manager.appendCustomEntry(type, data); } });
		for (let n = 0; n < transcripts; n++) {
			const opened = store.create();
			assert.ok(opened.ok);
			const { value: lease } = opened;
			try {
				writeFileSync(lease.file, "saved transcript\n");
				const id = `run-saved-${n}`;
				assert.ok(lease.commit({ runId: id, rootRunId: id, persona: null, cwd: root, fingerprint, model, spec: { agent: "reader", task: "seed" } }).ok);
			} finally { lease.release(); }
		}
	}
	owner.dispose();
}

function open(manager: SessionManager, root: string, hasUI: boolean) {
	const tools = new Map<string, { execute: (...args: any[]) => any }>();
	const notifications: string[] = [];
	const tracker = new AsyncRunTracker();
	const tree = new AgentTree();
	const stopRegistry = new Map<string, () => void>();
	let started = 0;
	const ctx = { cwd: root, hasUI, sessionManager: manager,
		modelRegistry: { getAll: () => [], getAvailable: () => [], getRegisteredProviderIds: () => [] },
		ui: { notify(text: string) { assert.equal(tracker.running().length, 0); notifications.push(text); } },
	} as unknown as ExtensionToolContext;
	const pi = { appendEntry: (type: string, data: unknown) => { manager.appendCustomEntry(type, data); },
		registerTool: (tool: { name: string; execute: (...args: any[]) => any }) => tools.set(tool.name, tool),
	} as unknown as ExtensionAPI;
	const owner = new SessionResults(pi);
	owner.activate(ctx);
	owner.track(tracker);
	const conversations = new WorkerConversations(pi, { persona: () => null, currentContext: () => ctx, fingerprint: () => fingerprint, gate: () => undefined });
	const runs = createBackgroundRuns({ tracker, agentTree: tree, stopRegistry, slots: new Semaphore(2),
		completionNotifier: { discard() {} }, startPeek() {}, childUsage: new ChildUsageLedger(), publishPersonaCost() {},
		reportLaunchWarnings: (current, n) => owner.launchWarnings(current, n),
	});
	const common = { controller: { activePersona: undefined, gate: () => undefined }, runs, agentTree: tree, RUN_LIMITS: limits,
		lastCtx: undefined, drainBusBlock: () => "", hasTargets: () => true };
	registerDelegateTool(pi, { ...common, conversations, agents: [{ name: "reader" }, { name: "isolated", isolation: "worktree" }], contractNames: () => [], tracker, stopRegistry,
		config: { ledgerV2: false }, steerRegistry: new Map(), launchThinking: () => undefined, startPeek() {}, publishAgentTool() {}, attemptRecorder: () => () => {},
		buildEngine: () => ({ async run(spec: AgentRunSpec) {
			started++;
			if (spec.session) appendFileSync(spec.session.file, "current turn\n");
			return { ...ok, sessionSaved: !!spec.session, sessionQuiescent: !!spec.session };
		} }),
	} as unknown as Parameters<typeof registerDelegateTool>[1]);
	registerCouncilTool(pi, { ...common, personas: [], launchSnapshot: () => undefined,
		async runStrategyVisible() { started++; return ok; },
	} as unknown as Parameters<typeof registerCouncilTool>[1]);
	registerFlowTool(pi, common);
	return {
		owner, notifications, conversations, ctx, started: () => started,
		call: (name: string, args: object) => tools.get(name)!.execute(name, args, undefined, undefined, ctx),
		settle: (id: string) => runs.settle([id], undefined),
	};
}

for (const [reports, transcripts] of [[false, false], [true, false], [false, true], [true, true]] as const) {
	test(`storage preflight on reopen: reports full=${reports}, transcripts full=${transcripts}`, async () => {
		const root = mkdtempSync(join(tmpdir(), "persona-storage-preflight-"));
		try {
			const initial = SessionManager.create(root, root);
			seed(initial, root, reports, transcripts ? CONVERSATION_MAX_LINEAGES : 0);
			const manager = SessionManager.open(initial.getSessionFile()!);
			const h = open(manager, root, false);
			const result = await h.call("delegate", { agent: "reader", task: "complete without blocking", retain: true });
			const text = result.content[0].text;
			const warnings = (result.details.storageWarnings ?? []).join("\n");
			assert.equal(warnings.length > 0, transcripts);
			assert.doesNotMatch(warnings, /terminal report/i);
			assert.equal(/transcript lineage quota is currently full/i.test(warnings), transcripts);
			assert.equal(result.isError, false);
			assert.equal(h.started(), 1);
			assert.match(text, /work completed/);
			assert.doesNotMatch(text, /report not archived|report count quota/i);
			assert.match(text, /result:[a-f0-9-]+/);
			assert.equal(/Continuation unavailable: Conversation storage quota exhausted/i.test(text), transcripts);
			assert.equal(manager.getEntries().filter(e => e.type === "custom" && e.customType === TERMINAL_RESULT_ENTRY).length, reports ? RESULT_MAX_ENTRIES + 1 : 1);
			assert.equal(manager.getEntries().filter(e => e.type === "custom" && e.customType === CONVERSATION_ENTRY).length, transcripts ? CONVERSATION_MAX_LINEAGES : 1);
			if (transcripts) {
				const resumed = await h.call("delegate", { resume: "run-saved-0", task: "follow up" });
				assert.equal(resumed.isError, false);
				assert.match(resumed.content[0].text, /Continue this worker/);
				assert.doesNotMatch(resumed.content[0].text, /lineage quota/);
				assert.equal(h.started(), 2);
			}
			h.owner.dispose();
		} finally { rmSync(root, { recursive: true, force: true }); }
	});
}

test("automatic delegates run quietly when every slot is protected, including on reopen", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "persona-storage-protected-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const initial = SessionManager.create(root, root);
	seed(initial, root, false, CONVERSATION_MAX_LINEAGES);
	const manager = SessionManager.open(initial.getSessionFile()!);
	const h = open(manager, root, true);
	t.after(() => h.owner.dispose());
	const receipt = await h.call("delegate", { agent: "reader", task: "one-off" });
	assert.deepEqual(h.notifications, []);
	assert.equal(receipt.details.storageWarnings, undefined);
	assert.doesNotMatch(receipt.content[0].text, /quota|before launch/i);
	const run = (await h.settle(receipt.details.runId)).runs[0]!;
	assert.equal(run.status, "done");
	assert.equal(run.result?.output, "work completed");
	assert.notEqual(run.result?.sessionSaved, true);
	assert.equal(h.conversations.list(h.ctx).length, CONVERSATION_MAX_LINEAGES);
	assert.equal(run.resultReceipt?.storage, "session-entry", "terminal report is independent");
});

test("only temporary first turns rotate; resume promotes, retain and worktree isolation protect each batch leg", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "persona-storage-cache-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const initial = SessionManager.create(root, root);
	seed(initial, root, false, CONVERSATION_MAX_LINEAGES - 5);
	const manager = SessionManager.open(initial.getSessionFile()!);
	const h = open(manager, root, false);
	t.after(() => h.owner.dispose());
	const task = { agent: "reader", task: "inspect" };
	const batch = await h.call("delegate", { tasks: [task, { ...task, retain: true }, { ...task, isolation: "worktree" }, { ...task, agent: "isolated" }, task], concurrency: 1 });
	assert.equal(batch.isError, false, batch.content[0].text);
	const [first, kept, worktree, inherited, oldest] = batch.details.settledRuns;
	assert.match(batch.content[0].text, /cached/i);
	const resumed = await h.call("delegate", { resume: first.id, task: "follow up" });
	assert.equal(resumed.isError, false, resumed.content[0].text);
	const next = await h.call("delegate", task);
	assert.equal(next.isError, false);
	assert.equal(next.details.storageWarnings, undefined);
	assert.match(next.content[0].text, /cached/i);
	const reopened = open(SessionManager.open(manager.getSessionFile()!), root, false);
	t.after(() => reopened.owner.dispose());
	const listed = reopened.conversations.list(reopened.ctx);
	assert.equal(listed.length, CONVERSATION_MAX_LINEAGES);
	for (const { id } of [kept, worktree, inherited, resumed.details.settledRuns[0], next.details.settledRuns[0]]) {
		assert.ok(listed.some(record => record.runId === id), id);
	}
	assert.ok(!listed.some(record => record.runId === oldest.id));
	assert.equal((await h.call("delegate", { resume: oldest.id, task: "expired" })).isError, true);
	assert.equal((await h.call("delegate", { resume: resumed.details.settledRuns[0].id, task: "still protected" })).isError, false);
});

test("council and flow rotate full report windows quietly, including headless and failed runs", async () => {
	const root = mkdtempSync(join(tmpdir(), "persona-storage-roots-"));
	try {
		const initial = SessionManager.create(root, root);
		seed(initial, root, true, CONVERSATION_MAX_LINEAGES);
		const h = open(SessionManager.open(initial.getSessionFile()!), root, true);
		const council = await h.call("council", { question: "what now?" });
		assert.equal(council.isError, false);
		assert.doesNotMatch(council.content[0].text, /Before launch|quota/i);
		assert.doesNotMatch(council.content[0].text, /transcript/);
		assert.deepEqual(h.notifications, []);
		assert.equal((await h.settle(council.details.runId)).runs[0]?.status, "done");
		const flow = await h.call("flow", { script: "return 17" });
		assert.equal(flow.isError, false);
		assert.doesNotMatch(flow.content[0].text, /Before launch|quota/i);
		assert.doesNotMatch(flow.content[0].text, /transcript/);
		assert.deepEqual(h.notifications, []);
		const settled = (await h.settle(flow.details.runId)).runs[0];
		assert.equal(settled?.result?.output, "17");
		assert.equal(settled?.resultReceipt?.storage, "session-entry");
		h.owner.dispose();

		const headless = open(SessionManager.open(initial.getSessionFile()!), root, false);
		const ruling = await headless.call("council", { question: "what now?" });
		const failedFlow = await headless.call("flow", { script: "throw new Error('fixture failure')" });
		assert.equal(ruling.isError, false);
		assert.equal(failedFlow.isError, true);
		for (const result of [ruling, failedFlow]) {
			assert.doesNotMatch(result.content[0].text, /Before launch|report not archived/i);
			assert.equal(result.details.storageWarnings, undefined);
		}
		assert.equal(failedFlow.details.resultReceipt.storage, "session-entry");
		assert.equal(headless.notifications.length, 0);
		headless.owner.dispose();
	} finally { rmSync(root, { recursive: true, force: true }); }
});
