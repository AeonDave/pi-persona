import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fauxAssistantMessage, fauxProvider, getCurrentSystemMessage, getSystemMessageText } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import piPersona from "../../src/extension.ts";
import { tempDir } from "../setup/temp-dir.ts";

for (const source of ["native", "resolver", "empty"] as const) for (const delegate of [false, true]) {
	test(`supervisor skill orientation reaches the provider with ${source} discovery, delegate=${delegate}, and leaves custom wakes unpatched`, { timeout: 30_000 }, async () => {
		const dir = tempDir("pi-persona-skill-orientation-");
		const agentsDir = join(dir, ".pi", "agents");
		await mkdir(agentsDir, { recursive: true });
		const deny = delegate ? "" : "tools:\n  deny: [delegate]\n";
		await writeFile(join(agentsDir, "editor.md"), `---\nname: editor\npersona: true\n${deny}---\nEdit technical prose.`);
		await writeFile(join(agentsDir, "operator.md"), "---\nname: operator\ndescription: General bounded task executor.\n---\nExecute one bounded task.");
		if (source === "native") {
			const skillDir = join(dir, "skills", "plain-language");
			await mkdir(skillDir, { recursive: true });
			await writeFile(join(skillDir, "SKILL.md"), "---\nname: plain-language\ndescription: Edit a paragraph for clarity.\n---\nUse everyday words.");
		}
		const runtime = await ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, modelsStorePath: join(dir, "models.json"), refreshOnCreate: false, allowModelNetwork: false });
		const provider = "orientation-faux";
		const faux = fauxProvider({ provider, models: [{ id: "local" }] });
		runtime.registerNativeProvider(faux.provider);
		await runtime.setRuntimeApiKey(provider, "local-fixture");
		const requests: string[] = [];
		faux.setResponses(Array.from({ length: 3 }, () => (context) => {
			// The prompt the model has: the first system message plus every section patch since.
			const system = getCurrentSystemMessage(context.messages);
			assert.ok(system);
			requests.push(getSystemMessageText(system));
			return fauxAssistantMessage("Done.");
		}));
		const settings = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } });
		let api!: ExtensionAPI;
		const loader = new DefaultResourceLoader({
			cwd: dir, agentDir: dir, settingsManager: settings, noExtensions: true,
			noSkills: source !== "native", noPromptTemplates: true, noContextFiles: true, noThemes: true,
			extensionFactories: [piPersona, (pi) => {
				api = pi;
				if (source === "resolver") pi.registerTool({
					name: "find_procedure", label: "Find procedure", description: "Find a matching installed skill.",
					parameters: Type.Object({}), execute: async () => { throw new Error("Unexpected automatic lookup"); },
				});
			}],
		});
		await loader.reload();
		const { session } = await createAgentSession({ cwd: dir, agentDir: dir, model: faux.models[0]!, modelRuntime: runtime, settingsManager: settings, resourceLoader: loader, sessionManager: SessionManager.inMemory(dir), tools: ["read", ...(delegate ? ["delegate"] : []), ...(source === "resolver" ? ["find_procedure"] : [])] });
		const orientation = /first substantive user request/i;
		try {
			await session.bindExtensions({ mode: "rpc" });
			await session.prompt("/persona off");
			await session.prompt("Hello.");
			assert.doesNotMatch(requests[0]!, orientation, "no active persona");
			await session.prompt("/persona editor");
			await session.prompt("Edit this paragraph.");
			const request = requests[1]!;
			assert.match(request, /Edit technical prose/);
			assert.match(request, orientation);
			const skillOrientation = request.match(/On the first substantive user request[\s\S]*?new expertise\./i)?.[0] ?? "";
			assert.ok(skillOrientation, "orientation is included in the provider-facing system prompt");
			assert.match(skillOrientation, /before substantive work or delegation/i);
			assert.match(skillOrientation, /match by description/i);
			assert.match(skillOrientation, /scope.*deliverable.*project\/version.*exclusions/i);
			assert.match(skillOrientation, /not name similarity/i);
			assert.match(skillOrientation, /inspect.*uncertain/i);
			assert.match(skillOrientation, /new expertise/i);
			assert.match(skillOrientation, /reuse .*already loaded/i);
			assert.match(skillOrientation, /explicit.*request/i);
			assert.match(skillOrientation, /installed mandatory procedures/i);
			assert.match(skillOrientation, /correct mismatches/i);
			assert.match(skillOrientation, /if none fit.*continue/i);
			assert.doesNotMatch(skillOrientation, /skill_search|tool_search|automatic(?:ally)? loader/i);
			assert.equal(/that worker's `skills` field only to exact installed names/i.test(request), delegate);
			assert.equal(api.getActiveTools().includes("delegate"), delegate);
			assert.equal(request.includes("<name>plain-language</name>"), source === "native");
			assert.equal(api.getActiveTools().includes("find_procedure"), source === "resolver");
			const settled = new Promise<void>((resolve) => {
				const unsubscribe = session.subscribe((event) => {
					if (event.type === "agent_end") { unsubscribe(); resolve(); }
				});
			});
			api.sendMessage({ customType: "fixture-wake", content: "Background work finished.", display: false }, { triggerTurn: true });
			await settled;
			assert.equal(requests.length, 3, "each explicit turn made one request");
			// The orientation is standing and scopes itself to user requests; dropping it for a custom wake
			// would patch the prompt twice for every background completion.
			assert.equal(requests[2], request, "a custom wake sees the same prompt, with no section patch");
		} finally {
			await session.abort();
			await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
			session.dispose();
		}
	});
}
