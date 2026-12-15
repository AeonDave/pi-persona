import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	contentText, fauxAssistantMessage, fauxProvider, fauxToolCall,
	getCurrentSystemPrompt, getCurrentTools, type TranscriptContext,
} from "@earendil-works/pi-ai";
import {
	createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager,
} from "@earendil-works/pi-coding-agent";
import piPersona from "../../src/extension.ts";
import { tempDir } from "../setup/temp-dir.ts";

// Measure the provider-facing declarations, not just registration or the active tool set.
test("empty catalog saves the worker schemas without losing Flow, history or first-call delegation after seed", { timeout: 30_000 }, async () => {
	const root = tempDir("persona-loadout-");
	const cwd = join(root, "workspace"), agentDir = join(root, "profile");
	await mkdir(join(cwd, ".git"), { recursive: true });
	await mkdir(agentDir);
	await writeFile(join(cwd, "note.txt"), "cold read");
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	try {
		const settingsManager = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } });
		const loader = new DefaultResourceLoader({
			cwd, agentDir, settingsManager, extensionFactories: [piPersona],
			noExtensions: true, noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true,
		});
		await loader.reload();
		assert.deepEqual(loader.getExtensions().errors, []);
		const runtime = await ModelRuntime.create({
			authPath: join(agentDir, "auth.json"), modelsPath: null, modelsStorePath: join(agentDir, "models.json"),
			refreshOnCreate: false, allowModelNetwork: false,
		});
		const main = fauxProvider({ provider: "loadout", models: [{ id: "local" }] });
		runtime.registerNativeProvider(main.provider);
		await runtime.setRuntimeApiKey("loadout", "offline-only");
		const { session } = await createAgentSession({
			cwd, agentDir, settingsManager, sessionManager: SessionManager.inMemory(cwd),
			modelRuntime: runtime, model: main.models[0], resourceLoader: loader,
			tools: ["read", "flow", "intercom", "delegate", "council"],
		});
		const requests: TranscriptContext[] = [];
		const reply = (answer: ReturnType<typeof fauxAssistantMessage>) => (ctx: TranscriptContext) => {
			requests.push(ctx);
			return answer;
		};
		const done = reply(fauxAssistantMessage("done"));
		const names = (index: number) => getCurrentTools(requests[index]!.messages).map(t => t.name).sort();
		const flow = (index: number) => getCurrentTools(requests[index]!.messages).find(t => t.name === "flow")!.description;
		const result = (index: number) => {
			const message = requests[index]!.messages.findLast(m => m.role === "toolResult");
			assert.ok(message && !message.isError);
			return contentText(message.content);
		};
		try {
			await session.bindExtensions({});
			const active = session.getActiveToolNames().sort();
			const cold = ["flow", "intercom", "read"];
			assert.deepEqual(active, ["council", "delegate", ...cold]);
			main.setResponses([
				reply(fauxAssistantMessage(fauxToolCall("flow", { script: "return (await tools.read({path: 'note.txt'})).output" }), { stopReason: "toolUse" })),
				reply(fauxAssistantMessage(fauxToolCall("intercom", { action: "results" }), { stopReason: "toolUse" })),
				done,
			]);
			await session.prompt("Read a note in Flow, then list the result.");
			assert.deepEqual(names(0), cold);
			assert.deepEqual(names(2), cold);
			assert.doesNotMatch(flow(0), /tools\.(?:delegate|council)/, "do not teach a call that cannot start");
			assert.match(flow(0), /ok: false/);
			assert.match(result(1), /cold read/);
			assert.match(result(2), /flow · done/);
			assert.deepEqual(session.getActiveToolNames().sort(), active, "projection must not revoke the host grant");

			await session.prompt("/persona seed");
			main.setResponses([
				reply(fauxAssistantMessage(fauxToolCall("delegate", { agent: "scout", task: "Return SCOUT-OK", tools: [] }), { stopReason: "toolUse" })),
				fauxAssistantMessage("SCOUT-OK"), done,
			]);
			await session.prompt("Ask scout now.");
			assert.deepEqual(names(3), active);
			assert.match(flow(3), /tools\.delegate/);
			assert.match(flow(3), /tools\.council/);
			assert.match(getCurrentSystemPrompt(requests[3]!.messages), /- scout /);
			assert.match(result(4), /SCOUT-OK/);
			assert.equal(main.state.callCount, 6, "no extra discovery request");

			const agents = join(agentDir, "persona", "agents"), parked = join(agentDir, "parked");
			await rename(agents, parked);
			await session.prompt("/persona reload");
			main.setResponses([done]);
			await session.prompt("No workers remain.");
			assert.deepEqual(names(5), cold);
			assert.equal(flow(5), flow(0));
			session.setActiveToolsByName(active.filter(name => name !== "council"));
			await rename(parked, agents);
			await session.prompt("/persona reload");
			main.setResponses([done]);
			await session.prompt("Workers returned, but council is off.");
			assert.deepEqual(names(6), ["delegate", ...cold], "reload cannot undo the operator's deselection");
			assert.match(flow(6), /tools\.delegate/);
			assert.doesNotMatch(flow(6), /tools\.council/);

			session.setActiveToolsByName(active.filter(name => name !== "delegate"));
			main.setResponses([done]);
			await session.prompt("Only the council can coordinate workers.");
			assert.deepEqual(names(7), ["council", ...cold]);
			assert.match(flow(7), /tools\.council/);
			assert.doesNotMatch(flow(7), /tools\.delegate|Example/);
		} finally {
			try {
				await session.abort();
				await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
			} finally {
				session.dispose();
				await runtime.settleCredentialWrites();
			}
		}
	} finally {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
	}
});
