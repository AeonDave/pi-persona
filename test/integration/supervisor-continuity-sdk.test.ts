import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { contentText, fauxAssistantMessage, fauxProvider, fauxToolCall, getCurrentSystemMessage, getSystemMessageText, type TranscriptContext } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import piPersona from "../../src/extension.ts";
import { installSupervisorContinuity } from "../../src/extension/supervisor-continuity.ts";
import { tempDir } from "../setup/temp-dir.ts";

type RequestMessages = TranscriptContext["messages"];

const CHECKPOINT = /\[Supervisor continuity\b/;

async function createOfflineRuntime(dir: string): Promise<ModelRuntime> {
	return ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, modelsStorePath: join(dir, "models.json"), refreshOnCreate: false, allowModelNetwork: false });
}

async function addFaux(runtime: ModelRuntime, provider: string, contextWindow: number) {
	const faux = fauxProvider({ provider, models: [{ id: "local", contextWindow }] });
	runtime.registerNativeProvider(faux.provider);
	await runtime.setRuntimeApiKey(provider, "synthetic-key-never-transmitted");
	return faux;
}

async function resourceLoader(dir: string, settings: SettingsManager, extensionFactories: ExtensionFactory[]) {
	const loader = new DefaultResourceLoader({
		cwd: dir, agentDir: dir, settingsManager: settings, extensionFactories,
		noExtensions: true, noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true,
	});
	await loader.reload();
	return loader;
}

function summaryFixture(summary: () => string): ExtensionFactory {
	return (pi) => {
		pi.on("session_before_compact", ({ preparation }) => ({
			compaction: { summary: summary(), firstKeptEntryId: preparation.firstKeptEntryId, tokensBefore: preparation.tokensBefore },
		}));
	};
}

function assertSummaryCheckpoint(messages: RequestMessages, originalSummary: string, expectedRow: string): void {
	const carrying = messages.filter((message) => CHECKPOINT.test(
		message.role === "system" ? getSystemMessageText(message) : contentText(message.content),
	));
	assert.equal(carrying.length, 1, "the provider gets exactly one checkpoint");
	const message = carrying[0]!;
	assert.equal(message.role, "user", "Pi renders its native compaction summary through the user role");
	const body = contentText(message.content);
	const summary = /<summary>\n([\s\S]+)\n<\/summary>/.exec(body);
	assert.ok(summary, "the checkpoint belongs to Pi's native compaction summary");
	assert.ok(summary[1]!.startsWith(originalSummary), "the original summary is preserved");
	const lines = summary[1]!.split("\n");
	assert.equal(lines.filter((line) => CHECKPOINT.test(line)).length, 1, "the current checkpoint is attributed exactly once");
	assert.match(summary[1]!, /\[Supervisor continuity from the pi-persona runtime\b/);
	assert.ok(lines.includes(expectedRow), "the checkpoint contains the expected run");
}

test("compaction and reopen keep the original start and refresh the latest age, even without timer", async (t) => {
	const start = Date.parse("2026-10-22T10:00:00Z");
	t.mock.timers.enable({ apis: ["Date"], now: start });
	const dir = tempDir("persona-clock-resume-");
	const sessions = join(dir, "sessions");
	const original = SessionManager.create(dir, sessions);
	const clocks: string[] = [];
	const anchors: string[] = [];
	async function run(manager: SessionManager, compact: boolean) {
		const runtime = await createOfflineRuntime(dir);
		const main = await addFaux(runtime, "clock-main", 16_000);
		const settings = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false, reserveTokens: 16, keepRecentTokens: 1 } });
		const loader = await resourceLoader(dir, settings, [piPersona, summaryFixture(() => "Summary with no time information.")]);
		const capture = ({ messages }: TranscriptContext) => {
			anchors.push(getCurrentSystemMessage(messages)?.sections?.persona_clock ?? "");
			const users = messages.filter(message => message.role === "user").map(message => contentText(message.content));
			clocks.push(users.findLast(body => body.includes("Current clock: UTC")) ?? "");
			return fauxAssistantMessage("ok");
		};
		main.setResponses([capture, capture]);
		const { session } = await createAgentSession({
			cwd: dir, agentDir: dir, model: main.models[0]!, modelRuntime: runtime, settingsManager: settings,
			resourceLoader: loader, sessionManager: manager, tools: [],
		});
		try {
			await session.bindExtensions({});
			if (compact) {
				await session.prompt("First prompt. ".repeat(100));
				await session.compact();
				assert.ok(manager.getEntries().some(entry => entry.type === "compaction"));
				t.mock.timers.setTime(start + 900_000);
			}
			await session.prompt("Continue.");
		} finally {
			await session.abort();
			await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
			session.dispose();
			await runtime.settleCredentialWrites();
		}
	}
	await run(original, true);
	t.mock.timers.setTime(start + 3_600_000);
	await run(SessionManager.open(original.getSessionFile()!, sessions), false);
	assert.match(anchors[0] ?? "", /2026-10-22T10:00Z/);
	assert.deepEqual(anchors, [anchors[0], anchors[0], anchors[0]]);
	assert.match(clocks[0] ?? "", /10:00:00Z.*age <15m/);
	assert.match(clocks[1] ?? "", /10:15:00Z.*age 15m/);
	assert.match(clocks[2] ?? "", /11:00:00Z.*age 1h/);
});

test("native manual compaction delivers the real Persona run after each compaction", { timeout: 30_000 }, async () => {
	const dir = tempDir("persona-continuity-sdk-");
	const personaPrompt = "This is the test supervisor's persona.";
	const agentsDir = join(dir, ".pi", "agents");
	await mkdir(agentsDir, { recursive: true });
	await writeFile(join(agentsDir, "continuity-supervisor.md"), "---\nname: continuity-supervisor\npersona: true\nsystemPromptMode: replace\n---\n" + personaPrompt + "\n");
	await writeFile(join(agentsDir, "continuity-scout.md"), "---\nname: continuity-scout\nmodel: continuity-worker/local\ntools: []\n---\nOffline test worker.\n");

	const runtime = await createOfflineRuntime(dir);
	const main = await addFaux(runtime, "continuity-main", 16_000);
	const worker = await addFaux(runtime, "continuity-worker", 16_000);
	let releaseWorker!: () => void;
	const holdWorker = new Promise<void>((resolve) => { releaseWorker = resolve; });
	worker.setResponses([async () => {
		await holdWorker;
		return fauxAssistantMessage("worker completed");
	}]);

	const requests: RequestMessages[] = [];
	main.setResponses([
		(context) => {
			requests.push(structuredClone(context.messages));
			return fauxAssistantMessage(fauxToolCall("delegate", {
				agent: "continuity-scout", task: "Check the fixture.", name: "offline-scout",
			}, { id: "launch-1" }), { stopReason: "toolUse" });
		},
		...Array.from({ length: 7 }, () => (context: TranscriptContext) => {
			requests.push(structuredClone(context.messages));
			return fauxAssistantMessage("offline answer");
		}),
	]);
	const manager = SessionManager.inMemory(dir);
	for (let i = 0; i < 3; i++) {
		manager.appendMessage({ role: "user", content: "x ".repeat(200), timestamp: 100 + i * 2 });
		manager.appendMessage(fauxAssistantMessage("previous answer"));
	}
	const settings = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false, reserveTokens: 16, keepRecentTokens: 1 } });
	let summary = "";
	const loader = await resourceLoader(dir, settings, [piPersona, summaryFixture(() => summary)]);
	const { session } = await createAgentSession({
		cwd: dir, agentDir: dir, model: main.models[0]!, modelRuntime: runtime, settingsManager: settings,
		resourceLoader: loader, sessionManager: manager, tools: ["delegate"],
	});
	try {
		const uiContext = { ...session.extensionRunner.getUIContext() };
		await session.bindExtensions({ mode: "rpc", uiContext });
		await session.prompt("/persona continuity-supervisor");
		await session.prompt("Launch the scout.");
		const launch = requests[1]?.find((message) => message.role === "toolResult" && message.toolCallId === "launch-1");
		assert.ok(launch, "the supervisor executed delegate");
		const runId = /Launched async run ([A-Za-z0-9_.:-]+)/.exec(contentText(launch.content))?.[1];
		assert.ok(runId, contentText(launch.content));

		for (let cycle = 1; cycle <= 3; cycle++) {
			const before = main.state.callCount;
			// Pi 1.7's event looks up an entry by summary text; exercise the identical-summary case.
			summary = cycle <= 2 ? "same offline summary" : "new offline summary";
			await session.compact();
			assert.equal(main.state.callCount, before, "manual compaction produces no supervisor request");
			const prompt = "Continue with the scout running. Cycle " + cycle;
			await session.prompt(prompt);
			const first = requests.at(-1)!;
			const system = first.find((message) => message.role === "system");
			assert.ok(system);
			assert.ok(getSystemMessageText(system).startsWith(personaPrompt), "the real Persona prompt survives compaction");
			assert.equal(first.filter((message) => message.role === "user" && contentText(message.content) === prompt).length, 1);
			assertSummaryCheckpoint(first, summary, "run " + runId + " offline-scout running");
			assert.doesNotMatch(JSON.stringify(manager.getEntries()), CHECKPOINT);
			assert.doesNotMatch(JSON.stringify(session.messages), CHECKPOINT);

			await session.prompt("Continue again. Cycle " + cycle);
			assert.equal(main.state.callCount, before + 2);
			assert.doesNotMatch(JSON.stringify(requests.at(-1)), CHECKPOINT);
		}
		assert.equal(manager.getEntries().filter((entry) => entry.type === "compaction").length, 3);
		assert.equal(worker.state.callCount, 1, "the worker stayed live throughout the supervisor compactions");
	} finally {
		releaseWorker();
		await session.abort();
		await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
		session.dispose();
	}
});

test("native automatic compaction inside a tool loop keeps the persona section and injects at the next request", async () => {
	const dir = tempDir("persona-continuity-auto-");
	const requests: RequestMessages[] = [];
	let compactions = 0;
	let starts = 0;
	let status: "queued" | "running" = "queued";
	const runtime = await createOfflineRuntime(dir);
	const faux = await addFaux(runtime, "continuity-auto-faux", 2000);
	faux.setResponses([
		(context) => {
			requests.push(structuredClone(context.messages));
			return fauxAssistantMessage(fauxToolCall("large_output", {}, { id: "call-1" }), { stopReason: "toolUse" });
		},
		(context) => {
			requests.push(structuredClone(context.messages));
			return fauxAssistantMessage("offline answer");
		},
	]);
	const manager = SessionManager.inMemory(dir);
	const settings = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: true, reserveTokens: 100, keepRecentTokens: 1 } });
	const personaSection = "The supervisor persona's section.";
	const summary = "automatic summary";
	const loader = await resourceLoader(dir, settings, [(pi) => {
		installSupervisorContinuity(pi, () => ({ runs: [{ id: "run-2", status }], asks: [] }));
		// Persona contributes its prompt as a section, the way pi-persona does.
		pi.on("before_agent_start", (event) => {
			starts++;
			event.systemPromptOptions.sections.persona = personaSection;
		});
		pi.on("session_compact", () => {
			compactions++;
			status = "running";
		});
		pi.registerTool({
			name: "large_output", label: "Large output", description: "Generate synthetic data", parameters: Type.Object({}),
			execute: async () => ({ content: [{ type: "text", text: "large output ".repeat(2000) }], details: {} }),
		});
	}, summaryFixture(() => summary)]);
	const { session } = await createAgentSession({
		cwd: dir, agentDir: dir, model: faux.models[0]!, modelRuntime: runtime, settingsManager: settings,
		resourceLoader: loader, sessionManager: manager, tools: ["large_output"],
	});
	try {
		await session.bindExtensions({ mode: "rpc" });
		await session.prompt("Call large_output and answer.");
		assert.ok(compactions > 0, "the real host performed automatic compaction");
		assert.equal(starts, 1, "tool-loop continuation has no before_agent_start");
		assert.equal(requests.length, 2);
		assert.doesNotMatch(JSON.stringify(requests[0]), CHECKPOINT);
		const system = getCurrentSystemMessage(requests[1]!);
		assert.ok(system);
		assert.match(getSystemMessageText(system), /<persona>\nThe supervisor persona's section\.\n<\/persona>/, "the section survives compaction");
		assertSummaryCheckpoint(requests[1]!, summary, "run run-2 running");
		assert.doesNotMatch(JSON.stringify(manager.getEntries()), CHECKPOINT);
	} finally {
		await session.abort();
		await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
		session.dispose();
	}
});
