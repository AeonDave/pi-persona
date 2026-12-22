import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createEventBus, SessionManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import piPersona from "../../src/extension.ts";
import { emptyUsage } from "../../src/engine/stream.ts";
import type { StrategyEngine } from "../../src/orchestration/sdk.ts";
import { TERMINAL_RESULT_ENTRY } from "../../src/results/types.ts";
import { tempDir } from "../setup/temp-dir.ts";

type AnyFn = (...args: any[]) => any;

test("same extension and tracker retain delegate receipts and Intercom history after shutdown/start", async () => {
	const cwd = tempDir("pi-persona-result-reactivation-");
	const agentDir = tempDir("pi-persona-result-reactivation-agent-");
	process.env.PI_CODING_AGENT_DIR = agentDir;
	process.env.PI_PERSONA_PERSIST = "off";
	mkdirSync(join(cwd, ".pi", "agents"), { recursive: true });
	writeFileSync(join(cwd, ".pi", "agents", "reader.md"), "---\nname: reader\ntools: [read]\n---\nRead only.\n");
	let manager = SessionManager.create(cwd, join(agentDir, "sessions"));
	const hooks = new Map<string, AnyFn>();
	const commands = new Map<string, { handler: AnyFn }>();
	const tools = new Map<string, { execute: AnyFn }>();
	let activeTools = ["read", "delegate", "intercom"];
	const notifications: string[] = [];
	const pi = {
		events: createEventBus(),
		on: (name: string, handler: AnyFn) => { hooks.set(name, handler); },
		registerTool: (tool: { name: string; execute: AnyFn }) => { tools.set(tool.name, tool); },
		registerToolRenderer() {},
		registerMarkdownTransformer() {},
		registerMessageRenderer: () => {}, registerEntryRenderer: () => {},
		registerCommand: (name: string, command: { handler: AnyFn }) => commands.set(name, command), registerShortcut: () => {}, registerFlag: () => {}, getFlag: () => false,
		getSettings: () => ({}),
		appendEntry: (type: string, data: unknown) => { manager.appendCustomEntry(type, data); },
		sendMessage: (message: { content?: unknown }) => { if (typeof message.content === "string") notifications.push(message.content); },
		getActiveTools: () => activeTools,
		setActiveTools: (value: string[]) => { activeTools = value; },
		getAllTools: () => [...new Set(["read", "grep", "find", "ls", ...activeTools, ...tools.keys()])].map((name) => ({
			name,
			sourceInfo: tools.has(name)
				? { path: "/foreign/test-extension.ts", source: "extension", scope: "user", origin: "file" }
				: { path: `builtin:${name}`, source: "builtin", scope: "user", origin: "file" },
		})),

		getThinkingLevel: () => "high", setThinkingLevel: () => {}, setModel: async () => true,
	};
	let calls = 0;
	let finishOld: (() => void) | undefined;
	const engine: StrategyEngine = { run: async (spec) => {
		if (spec.task === "old delayed work") await new Promise<void>((resolve) => { finishOld = resolve; });
		return { agent: spec.agent, output: spec.task === "old delayed work" ? "stale old output" : `durable report ${++calls}`, ok: true, usage: emptyUsage() };
	} };
	// Exactly one factory invocation: both activations therefore use its original AsyncRunTracker.
	piPersona(pi as unknown as ExtensionAPI, { engineFactories: { makeEngine: () => engine, makeInProcessEngine: () => engine }, shutdownDrainMs: 20 });
	const context = () => ({
		cwd, hasUI: false, sessionManager: manager, isProjectTrusted: () => true,
		modelRegistry: { getAll: () => [], getAvailable: () => [], getRegisteredProviderIds: () => [],
			getRegisteredNativeProvider: () => undefined, getRegisteredProviderConfig: () => undefined, getProvider: () => undefined },
		isIdle: () => true, hasPendingMessages: () => false, getContextUsage: () => undefined,
		ui: { setStatus: () => {}, setWidget: () => {}, notify: () => {} },
	});
	const entries = () => manager.getEntries().filter((entry) => entry.type === "custom" && entry.customType === TERMINAL_RESULT_ENTRY);
	let ctx = context();
	try {
		for (let cycle = 0; cycle < 2; cycle++) {
			if (cycle > 0) { manager = SessionManager.create(cwd, join(agentDir, "sessions")); ctx = context(); }
			await hooks.get("session_start")!({ type: "session_start", reason: cycle ? "new" : "startup" }, ctx);
			if (cycle === 1) {
				notifications.length = 0;
				assert.ok(finishOld, "old worker reached the engine before shutdown");
				finishOld();
				await new Promise<void>((resolve) => setTimeout(resolve, 250));
				assert.ok(notifications.every((message) => !message.includes("stale old output")), "late old completion must not notify the new session");
			}
			const receipt = await tools.get("delegate")!.execute(`delegate-${cycle}`, { agent: "reader", task: `read fixture ${cycle}` }, undefined, undefined, ctx);
			assert.equal(receipt.isError, false, receipt.content?.[0]?.text);
			assert.equal(entries().length, 1, `activation ${cycle} archives the same tracker's new delegate exactly once`);
			const listed = await tools.get("intercom")!.execute(`list-${cycle}`, { action: "results" }, undefined, undefined, ctx);
			assert.equal(listed.isError, false);
			assert.equal(listed.details.results.length, 1);
			const ref = listed.details.results[0].ref;
			assert.ok(ref, "Intercom exposes a retained receipt after each activation");
			assert.ok(receipt.content[0].text.includes(ref), "the actual delegate completion carries that same archived receipt");
			const notices: string[] = [];
			const operator = { ...ctx, ui: { ...ctx.ui, notify: (message: string) => notices.push(message) } };
			await commands.get("agents")!.handler("freshness " + ref, operator);
			assert.match(notices.at(-1)!, /unknown.*bash/i, "permission checks precede any Git access");
			activeTools.push("bash");
			await commands.get("agents")!.handler("freshness " + ref, { ...operator, isProjectTrusted: () => false });
			assert.match(notices.at(-1)!, /unknown.*trust/i);
			await commands.get("agents")!.handler("freshness " + ref, operator);
			assert.match(notices.at(-1)!, /unknown.*receipt/i, "a completed report alone is not verification evidence");
			activeTools = activeTools.filter((name) => name !== "bash");
			const page = await tools.get("intercom")!.execute(`page-${cycle}`, { action: "result", ref }, undefined, undefined, ctx);
			assert.equal(page.isError, false);
			assert.match(page.content[0].text, new RegExp(`durable report ${cycle + 1}`));
			assert.equal(calls, cycle + 1, "retrieval never reruns the delegate");
			if (cycle === 0) {
				await tools.get("delegate")!.execute("old-background", { agent: "reader", task: "old delayed work" }, undefined, undefined, { ...ctx, hasUI: true });
				await new Promise<void>((resolve) => setImmediate(resolve));
			}
			await hooks.get("session_shutdown")!({ type: "session_shutdown", reason: "new" }, ctx);
		}
	} finally { await hooks.get("session_shutdown")!({ type: "session_shutdown", reason: "quit" }, ctx); }
});
