/** Checkout only. Capture Pi's effective declarations; never execute a provider's proposed calls. */
import assert from "node:assert/strict";
import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, getCurrentSystemPrompt, getCurrentTools, type Tool } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { settings } from "./eval-workspace.ts";

const names = ["read", "bash", "edit", "write", "grep", "find", "ls", "show_image", "code_outline", "models",
	"script", "monitor", "timer", "intercom", "delegate", "council", "flow"];

/** One headless profile, no filesystem discovery, no real model or host credentials. */
export async function declarations(root: string, extension: ExtensionFactory): Promise<Tool[]> {
	return (await captureLoadout(root, extension, names)).tools;
}

export async function captureLoadout(root: string, extension: ExtensionFactory, grants: string[]) {
	const cwd = join(root, "workspace"), agentDir = join(root, "agent");
	process.env.PI_CODING_AGENT_DIR = process.env.PI_AGENT_DIR = agentDir;
	process.env.PI_PERSONA_DEFAULT = "dev";
	const dir = join(agentDir, "persona", "agents");
	await mkdir(cwd, { recursive: true });
	await mkdir(dir, { recursive: true });
	for (const file of ["personas/dev.md", "agents/operator.md", "agents/scout.md"]) {
		await copyFile(new URL("../../" + file, import.meta.url), join(dir, file.split("/")[1]!));
	}
	const sm = SettingsManager.inMemory(settings);
	const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager: sm, noExtensions: true, noContextFiles: true,
		noSkills: true, noThemes: true, noPromptTemplates: true, extensionFactories: [extension] });
	await loader.reload();
	assert.deepEqual(loader.getExtensions().errors, []);
	const runtime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null,
		allowModelNetwork: false, refreshOnCreate: false });
	const fake = fauxProvider({ provider: "tool-schema-fixture", models: [{ id: "local" }] });
	runtime.registerNativeProvider(fake.provider);
	await runtime.setRuntimeApiKey(fake.provider.id, "synthetic");
	let captured: Tool[] = [], guidance = "";
	fake.setResponses([context => {
		captured = getCurrentTools(context.messages);
		// Isolate the stable Persona section, never the temporary cwd, profile or full prompt.
		guidance = getCurrentSystemPrompt(context.messages).match(/<persona_runtime>\n([\s\S]*?)\n<\/persona_runtime>/)?.[1] ?? "";
		return fauxAssistantMessage("done");
	}]);
	const { session } = await createAgentSession({ cwd, agentDir, resourceLoader: loader, modelRuntime: runtime, model: fake.getModel(),
		sessionManager: SessionManager.inMemory(cwd), settingsManager: sm, tools: grants });
	try {
		let errors = 0;
		await session.bindExtensions({ mode: "print", onError: () => { errors++; } });
		await session.prompt("Reply done.", { expandPromptTemplates: false });
		assert.equal(errors, 0);
		assert.deepEqual(captured.map(t => t.name).sort(), [...grants].sort());
		return { tools: captured, guidance };
	} finally {
		await session.abort();
		try { await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }); }
		finally { session.dispose(); }
	}
}

/** Compare validators, not copies of prose. A property literally named description is still a field. */
export function schemaShape(schema: unknown): unknown {
	return JSON.parse(JSON.stringify(schema, (_key, value) => {
		if (!value || typeof value !== "object" || Array.isArray(value)) return value;
		const { description, ...fields } = value;
		const node = typeof description === "string" ? fields : value;
		if (Object.keys(node).every(k => k === "anyOf" || k === "~optional") && Array.isArray(node.anyOf) && node.anyOf.length &&
			node.anyOf.every((v: Record<string, unknown>) => v?.type === "string" && typeof v.const === "string" && Object.keys(v).length === 2)) {
			const { anyOf, ...metadata } = node;
			return { ...metadata, type: "string", enum: anyOf.map((v: { const: string }) => v.const) };
		}
		return node;
	}));
}
