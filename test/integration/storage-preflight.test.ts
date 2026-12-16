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

function seed(manager: SessionManager, root: string, reports: boolean, transcripts: boolean): void {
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
		for (let n = 0; n < CONVERSATION_MAX_LINEAGES; n++) {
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
		lastCtx: undefined, drainBusBlock: () => "", hasAgents: true };
	registerDelegateTool(pi, { ...common, conversations, agents: [{ name: "reader" }], contractNames: () => [], tracker, stopRegistry,
		config: { ledgerV2: false }, steerRegistry: new Map(), launchThinking: () => undefined, startPeek() {}, publishAgentTool() {},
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
		owner, notifications, started: () => started,
		call: (name: string, args: object) => tools.get(name)!.execute(name, args, undefined, undefined, ctx),
		settle: (id: string) => runs.settle([id], undefined),
	};
}

for (const [reports, transcripts] of [[false, false], [true, false], [false, true], [true, true]] as const) {
	test(`storage preflight on reopen: reports full=${reports}, transcripts full=${transcripts}`, async () => {
		const root = mkdtempSync(join(tmpdir(), "persona-storage-preflight-"));
		try {
			const initial = SessionManager.create(root, root);
			seed(initial, root, reports, transcripts);
			const manager = SessionManager.open(initial.getSessionFile()!);
			const h = open(manager, root, false);
			const result = await h.call("delegate", { agent: "reader", task: "complete without blocking" });
			const text = result.content[0].text;
			const warnings = (result.details.storageWarnings ?? []).join("\n");
			assert.equal(warnings.length > 0, reports || transcripts);
			assert.equal(/report count quota exhausted/i.test(warnings), reports);
			assert.equal(/transcript lineage quota is currently full/i.test(warnings), transcripts);
			assert.equal(result.isError, false);
			assert.equal(h.started(), 1);
			assert.match(text, /work completed/);
			assert.equal(/report not archived.*quota/i.test(text), reports, "settlement reports actual archive outcome");
			assert.equal(/Continuation unavailable: Conversation storage quota exhausted/i.test(text), transcripts);
			assert.equal(manager.getEntries().filter(e => e.type === "custom" && e.customType === TERMINAL_RESULT_ENTRY).length, reports ? RESULT_MAX_ENTRIES : 1);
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

test("council and flow warn about their archive but not transcript quota", async () => {
	const root = mkdtempSync(join(tmpdir(), "persona-storage-roots-"));
	try {
		const initial = SessionManager.create(root, root);
		seed(initial, root, true, true);
		const h = open(SessionManager.open(initial.getSessionFile()!), root, true);
		const council = await h.call("council", { question: "what now?" });
		assert.equal(council.isError, false);
		assert.match(council.content[0].text, /Before launch: Terminal report count quota exhausted/);
		assert.doesNotMatch(council.content[0].text, /transcript/);
		assert.equal(h.notifications.length, 1);
		assert.equal((await h.settle(council.details.runId)).runs[0]?.status, "done");
		const flow = await h.call("flow", { script: "return 17" });
		assert.equal(flow.isError, false);
		assert.match(flow.content[0].text, /Before launch: Terminal report count quota exhausted/);
		assert.doesNotMatch(flow.content[0].text, /transcript/);
		assert.equal(h.notifications.length, 2);
		const settled = (await h.settle(flow.details.runId)).runs[0];
		assert.equal(settled?.result?.output, "17");
		assert.match(settled?.resultReceipt?.warning ?? "", /quota/i);
		h.owner.dispose();

		const headless = open(SessionManager.open(initial.getSessionFile()!), root, false);
		const ruling = await headless.call("council", { question: "what now?" });
		const failedFlow = await headless.call("flow", { script: "throw new Error('fixture failure')" });
		assert.equal(ruling.isError, false);
		assert.equal(failedFlow.isError, true);
		for (const result of [ruling, failedFlow]) {
			assert.match(result.content[0].text, /Before launch: Terminal report count quota exhausted/);
			assert.match(result.content[0].text, /report not archived.*quota/i);
		}
		assert.equal(headless.notifications.length, 0);
		headless.owner.dispose();
	} finally { rmSync(root, { recursive: true, force: true }); }
});
