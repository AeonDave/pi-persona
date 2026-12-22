import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

import { createEventBus, SessionManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import piPersona from "../../src/extension.ts";
import { tempDir } from "../setup/temp-dir.ts";

// biome-ignore lint: a deliberately loose mock of the Pi ExtensionAPI surface
type AnyFn = (...args: any[]) => any;

function makeMockPi(initialActive: string[]) {
	const hooks: Record<string, AnyFn> = {};
	const tools: Record<string, unknown> = {};
	const commands: Record<string, { handler: AnyFn }> = {};
	const flags: Record<string, boolean | string> = {};
	let activeTools = [...initialActive];
	const pi = {
		on: (event: string, handler: AnyFn) => { hooks[event] = handler; },
		registerTool: (definition: { name: string }) => { tools[definition.name] = definition; },
		events: createEventBus(),
		registerToolRenderer() {},
		registerMarkdownTransformer() {},
		registerMessageRenderer: () => {},
		registerEntryRenderer: () => {},
		appendEntry: () => {},
		registerCommand: (name: string, definition: { handler: AnyFn }) => { commands[name] = definition; },
		registerShortcut: () => {},
		registerFlag: (name: string, options: { default?: boolean | string }) => { flags[name] = options.default ?? false; },
		getSettings: () => ({}),
		getFlag: (name: string) => flags[name],
		sendMessage: () => {},
		getAllTools: () => [...new Set([...activeTools, ...Object.keys(tools)])].map((name) => ({ name })),
		getActiveTools: () => [...activeTools],
		setActiveTools: (names: string[]) => { activeTools = [...names]; },
		getThinkingLevel: () => "medium",
		setThinkingLevel: () => {},
		setModel: async () => true,
	};
	return {
		pi: pi as unknown as ExtensionAPI,
		setActiveTools: (names: string[]) => { activeTools = [...names]; },
		fire: (event: string, ...args: unknown[]) => {
			const handler = hooks[event];
			if (!handler) throw new Error(`no hook: ${event}`);
			return handler(...args);
		},
		cmd: (name: string, args: string, ctx: unknown) => {
			const command = commands[name];
			if (!command) throw new Error(`no command: ${name}`);
			return command.handler(args, ctx);
		},
	};
}

async function delegationPrompt(options: {
	name: string;
	toolsBlock?: string;
	activeTools: string[];
	activateModelsAfterPersona?: boolean;
}): Promise<string> {
	const cwd = tempDir("pi-persona-model-brief-");
	const agentDir = tempDir("pi-persona-model-brief-agentdir-");
	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	const agentsDir = path.join(cwd, ".pi", "agents");
	fs.mkdirSync(agentsDir, { recursive: true });
	fs.writeFileSync(path.join(agentsDir, "worker.md"), "---\nname: worker\ndescription: bounded helper\n---\nA focused worker.");
	fs.writeFileSync(path.join(agentsDir, `${options.name}.md`),
		`---\nname: ${options.name}\npersona: true\n${options.toolsBlock ?? ""}---\nSupervise delegated work.`);
	const m = makeMockPi(options.activeTools);
	piPersona(m.pi);
	const sessionManager = SessionManager.inMemory(cwd);
	sessionManager.newSession({ id: `brief-${options.name}` });
	const ctx = {
		cwd,
		hasUI: false,
		isProjectTrusted: () => true,
		model: undefined,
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
		hasPendingMessages: () => false,
		ui: { setStatus: () => {}, notify: () => {}, select: async () => undefined },
	};
	try {
		await m.fire("session_start", {}, ctx);
		await m.cmd("persona", options.name, ctx);
		if (options.activateModelsAfterPersona) m.setActiveTools([...options.activeTools, "models"]);
		const systemPromptOptions = { sections: {} as Record<string, string> };
		m.fire("before_agent_start", { messageType: "user", prompt: "Plan.", systemPrompt: "BASE", systemPromptOptions }, ctx);
		return Object.values(systemPromptOptions.sections).join("\n\n");
	} finally {
		await m.fire("session_shutdown", {}, ctx);
		if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
	}
}

test("an unrestricted persona keeps model discovery and truthful omission guidance when the host tool is active", async () => {
	const prompt = await delegationPrompt({
		name: "open-host",
		activeTools: ["read", "grep", "delegate", "models"],
	});
	assert.match(prompt, /Use `models` for targeted lookup or explicit refresh/);
	assert.match(prompt, /reuse cached current-provider candidates across turns and tasks; reassess on model\/provider change/);
	assert.match(prompt, /Omitting `model` keeps the saved per-persona role\/agent assignment, then agent frontmatter, then engine default—not necessarily the supervisor model/);
	assert.match(prompt, /Override with the supervisor's exact provider\/id only when explicitly authorized/);
	assert.doesNotMatch(prompt, /omit `model` and inherit your current working supervisor model/);
});

test("the persona capability gate suppresses model discovery even if the host marks the tool active", async () => {
	const prompt = await delegationPrompt({
		name: "locked-host",
		toolsBlock: "tools:\n  allow: [delegate]\n",
		activeTools: ["read", "grep", "delegate", "models"],
		activateModelsAfterPersona: true,
	});
	assert.doesNotMatch(prompt, /`models`/, "the effective persona gate wins even if the host lists the tool active");
	assert.match(prompt, /Model sizing:[\s\S]*least expensive known fit for the task/i, "model sizing advice remains");
	assert.match(prompt, /Omitting `model` keeps the saved per-persona role\/agent assignment/);
	assert.doesNotMatch(prompt, /omit `model` and inherit your current working supervisor model/);
});

test("an inactive host models tool is omitted for an unrestricted persona", async () => {
	const prompt = await delegationPrompt({
		name: "host-inactive",
		activeTools: ["read", "grep", "delegate"],
	});
	assert.doesNotMatch(prompt, /`models`/, "an inactive host tool is not presented as callable");
	assert.match(prompt, /Model sizing:[\s\S]*least expensive known fit for the task/i, "model sizing advice remains");
	assert.match(prompt, /Omitting `model` keeps the saved per-persona role\/agent assignment/);
	assert.doesNotMatch(prompt, /omit `model` and inherit your current working supervisor model/);
});
