import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import {
	contentText, fauxAssistantMessage, fauxProvider, fauxToolCall,
	getCurrentSystemPrompt, getCurrentTools, type TranscriptContext,
} from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { settings, withEvalWorkspace } from "../../scripts/lib/eval-workspace.ts";
import persona from "../../src/extension.ts";
import { rpcUI } from "../setup/target-rpc-ui.ts";

// Use the model's view after all section patches, not the extension's initial return value.
test("seeded neutral and off present the same contract across switches and follow-ups", { timeout: 30_000 }, async () => {
	await withEvalWorkspace(undefined, async (root, cwd) => {
		delete process.env.PI_PERSONA_DEFAULT;
		const agentDir = join(root, "profile");
		process.env.PI_CODING_AGENT_DIR = process.env.PI_AGENT_DIR = agentDir;
		await mkdir(agentDir);
		const settingsManager = SettingsManager.inMemory(settings);
		const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager,
			noExtensions: true, noContextFiles: true, noSkills: true, noThemes: true, noPromptTemplates: true,
			extensionFactories: [persona, pi => pi.registerTool({
				name: "ledger", label: "Ledger", description: "Read a synthetic ledger.", parameters: Type.Object({}),
				execute: async () => ({ content: [{ type: "text", text: "row\n".repeat(1_000) }], details: {} }),
			})],
		});
		await loader.reload();
		assert.deepEqual(loader.getExtensions().errors, []);
		const runtime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null,
			modelsStorePath: join(agentDir, "models.json"), allowModelNetwork: false, refreshOnCreate: false });
		const fake = fauxProvider({ provider: "supervisor-fixture", models: [{ id: "local" }] });
		runtime.registerNativeProvider(fake.provider);
		await runtime.setRuntimeApiKey(fake.provider.id, "fixture");
		const grants = ["council", "delegate", "flow", "intercom", "ledger", "read"];
		const { session } = await createAgentSession({ cwd, agentDir, settingsManager, resourceLoader: loader,
			model: fake.getModel(), modelRuntime: runtime, sessionManager: SessionManager.inMemory(cwd), tools: grants });
		const errors: string[] = [];
		const requests: TranscriptContext[] = [];
		const capture = (context: TranscriptContext) => { requests.push(context); return fauxAssistantMessage("42"); };
		async function ask(command?: string) {
			if (command) await session.prompt("/persona " + command);
			const before = requests.length;
			fake.setResponses([capture]);
			await session.prompt("What is six times seven?");
			assert.equal(requests.length, before + 1);
			const messages = requests.at(-1)!.messages;
			return { system: getCurrentSystemPrompt(messages), tools: getCurrentTools(messages) };
		}
		try {
			await session.bindExtensions({ mode: "rpc", uiContext: rpcUI(), onError: e => errors.push(e.error) });
			const empty = await ask();
			assert.deepEqual(empty.tools.map(t => t.name).sort(), ["flow", "intercom", "ledger", "read"]);
			assert.deepEqual(session.getActiveToolNames().sort(), grants);
			const initial = await ask("seed");
			assert.deepEqual(initial.tools.map(t => t.name).sort(), grants);
			assert.match(initial.system, /- scout .*tools=read/);
			assert.doesNotMatch(initial.system, /<persona>|first substantive user request/i);
			assert.deepEqual(await ask(), initial);
			assert.doesNotMatch(initial.system, /Reach for `delegate`|Default to an early hand-off|Work directly by default/);
			for (const { description } of initial.tools) {
				assert.doesNotMatch(description, /Keep quick or tightly coupled work local|Prefer a matching council|otherwise convene when/);
			}
			const dev = await ask("dev");
			assert.match(dev.system, /<persona>\s*You are Dev/);
			assert.match(dev.system, /six fields/);
			assert.deepEqual(await ask(), dev);
			fake.setResponses([
				fauxAssistantMessage(fauxToolCall("delegate", { agent: "scout", task: "Read a note." }), { stopReason: "toolUse" }),
				capture,
			]);
			await session.prompt("Delegate without a brief.");
			const refusal = requests.at(-1)!.messages.findLast(m => m.role === "toolResult");
			assert.ok(refusal?.role === "toolResult" && refusal.isError && refusal.toolName === "delegate");
			assert.match(contentText(refusal.content), /requires a complete brief; missing or empty: objective, scopeRoe/);
			const researcher = await ask("researcher");
			assert.match(researcher.system, /<persona>\s*You are Researcher/);
			assert.match(researcher.system, /Work directly by default/);
			assert.doesNotMatch(researcher.system, /You are Dev|six fields/);
			assert.deepEqual(await ask("dev"), dev);
			assert.deepEqual(await ask("off"), initial);

			const dir = join(agentDir, "persona", "agents");
			await writeFile(join(dir, "restricted.md"), "---\nname: restricted\npersona: true\ntools:\n  deny: [ledger, delegate]\n---\nUse the statement only.");
			await session.prompt("/persona reload");
			const restricted = await ask("restricted");
			assert.ok(!restricted.tools.some(t => t.name === "ledger" || t.name === "delegate"));
			assert.doesNotMatch(restricted.system, /<persona_delegation>/);
			const restored = await ask("off");
			// Restoring a removed host tool can change its order in Pi's loadout.
			const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
			assert.deepEqual(restored.tools.toSorted(byName), initial.tools.toSorted(byName));
			assert.doesNotMatch(restored.system, /Use the statement only/);

			fake.setResponses([...Array.from({ length: 4 }, () =>
				fauxAssistantMessage(fauxToolCall("ledger", {}), { stopReason: "toolUse" })), capture]);
			await session.prompt("Read the ledger four times.");
			const results = requests.at(-1)!.messages.filter(m => m.role === "toolResult" && m.toolName === "ledger");
			assert.equal(results.length, 4);
			for (const r of results) assert.equal(contentText(r.content), "row\n".repeat(1_000));
			assert.deepEqual(errors, []);
		} finally {
			await session.abort();
			await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
			session.dispose();
			await runtime.dispose();
		}
	});
});
