import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type TranscriptContext } from "@earendil-works/pi-ai";
import {
	createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager,
	type AgentSession, type ExtensionFactory, type ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";
import piPersona from "../../src/extension.ts";

const READY = "[pi-persona] Reports ready";
const REPORTS = ["FIRST_WORKER_PRIVATE_BODY", "LAST_WORKER_PRIVATE_BODY"] as const;
const READS = ["independent-first.txt", "independent-last.txt"] as const;
const NOTES = ["FIRST_INDEPENDENT_READ", "LAST_INDEPENDENT_READ"] as const;

function transcript(context: TranscriptContext): string[] {
	return context.messages.map(({ content }) => typeof content === "string" ? content
		: content.flatMap((block) => "text" in block ? [block.text] : []).join("\n"));
}

const runIds = (text: string) => text.match(/\brun-[a-z0-9]+\b/g) ?? [];

function rpcUI(): ExtensionUIContext {
	// Pi 1.10 needs a UI context as well as mode: "rpc" for ctx.hasUI.
	const noop = () => {};
	const noAnswer = async () => undefined;
	return {
		select: noAnswer, confirm: async () => false, input: noAnswer, notify: noop, onTerminalInput: () => noop,
		setStatus: noop, setWorkingMessage: noop, setWorkingVisible: noop, setWorkingIndicator: noop,
		setHiddenThinkingLabel: noop, setWidget: noop, setFooter: noop, setHeader: noop, setTitle: noop,
		custom: async <T>() => undefined as T, pasteToEditor: noop, setEditorText: noop, getEditorText: () => "",
		editor: noAnswer, addAutocompleteProvider: noop, setEditorComponent: noop, getEditorComponent: () => undefined,
		theme: {} as ExtensionUIContext["theme"], getAllThemes: () => [], getTheme: () => undefined,
		setTheme: () => ({ success: true }), getToolsExpanded: () => false, setToolsExpanded: noop,
	};
}

test("a settled batch is announced within a busy RPC turn and only uncollected work wakes it later", { timeout: 25_000 }, async () => {
	const root = await mkdtemp(join(tmpdir(), "pi-persona-ready-"));
	const cwd = join(root, "workspace");
	const agentDir = join(root, "agent");
	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	let session: AgentSession | undefined;
	const releases = REPORTS.map(() => {
		let resolve!: () => void;
		const promise = new Promise<void>(done => { resolve = done; });
		return { promise, resolve };
	});
	const events = new EventEmitter();
	const deadline = new AbortController();
	const archived: string[] = [];
	const settledAfter: number[] = [];
	const requests: string[][] = [];
	let starts = 0;
	let workerRequests = 0;
	const readsStarted: string[] = [];
	// Failure bound only: the production notifier uses unref'ed timers; every advance below is event-driven.
	const timeout = setTimeout(() => deadline.abort(new Error(
		`RPC scenario stalled: ${requests.length} supervisor requests, ${workerRequests} worker requests, reads [${readsStarted}], archived [${archived}], settled after requests [${settledAfter}]`,
	)), 15_000);
	try {
		const agents = join(cwd, ".pi", "agents");
		await mkdir(agents, { recursive: true });
		await mkdir(agentDir);
		await writeFile(join(agents, "ready-probe.md"), "---\nname: ready-probe\npersona: true\n---\nReadiness probe.\n");
		await writeFile(join(agents, "scout.md"), "---\nname: scout\nmodel: ready-child/offline\n---\nComplete your task.\n");
		await Promise.all(READS.map((path, i) => writeFile(join(cwd, path), NOTES[i]!)));

		const observedPersona: ExtensionFactory = (pi) => piPersona({
			...pi,
			appendEntry(type, data) {
				pi.appendEntry(type, data);
				// Synchronize on the actual durable terminal report, not stream completion, which
				// precedes tracker settlement. This observer neither supplies nor consumes readiness.
				if (type !== "pi-persona-terminal-result") return;
				const record = data as { body: string; originRunId?: string; status: string };
				if (!record.originRunId) return;
				const phase = REPORTS.findIndex((report) => record.body.includes(report));
				if (phase < 0 || record.status !== "done") {
					deadline.abort(new Error(`Unexpected terminal report for ${record.originRunId} (${record.status}): ${record.body}`));
					return;
				}
				archived.push(record.originRunId);
				events.emit(`report:${phase}`);
			},
		});
		const observeTurn: ExtensionFactory = (pi) => {
			pi.on("agent_start", () => { starts++; });
			pi.on("agent_settled", () => {
				settledAfter.push(requests.length);
				if (settledAfter.length === 2) events.emit("wake settled");
			});
			pi.on("tool_call", async (event) => {
				if (event.toolName !== "read") return;
				const phase = READS.findIndex((path) => event.input.path === path);
				if (phase < 0) return;
				readsStarted.push(READS[phase]!);
				const saved = once(events, `report:${phase}`, { signal: deadline.signal });
				releases[phase]!.resolve();
				await saved;
			});
		};
		const settings = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } });
		const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager: settings,
			extensionFactories: [observedPersona, observeTurn], noContextFiles: true, noSkills: true,
			noPromptTemplates: true, noThemes: true });
		await loader.reload();
		const runtime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null,
			modelsStorePath: join(agentDir, "models-store.json"), refreshOnCreate: false, allowModelNetwork: false });
		const main = fauxProvider({ provider: "ready-main", models: [{ id: "offline" }] });
		const child = fauxProvider({ provider: "ready-child", models: [{ id: "offline" }] });
		for (const [provider, faux] of [["ready-main", main], ["ready-child", child]] as const) {
			runtime.registerNativeProvider(faux.provider);
			await runtime.setRuntimeApiKey(provider, "synthetic-offline-key");
		}
		const tasks = ["Check the first branch.", "Check the last branch."];
		const answerWorker = async (context: TranscriptContext) => {
			workerRequests++;
			const text = transcript(context).join("\n");
			const phase = tasks.findIndex((task) => text.includes(task));
			assert.ok(phase >= 0, `unexpected worker task: ${text}`);
			await releases[phase]!.promise;
			return fauxAssistantMessage(REPORTS[phase]!);
		};
		child.setResponses([answerWorker, answerWorker]);

		const model = runtime.getModel("ready-main", "offline");
		assert.ok(model);
		({ session } = await createAgentSession({ cwd, agentDir, model, modelRuntime: runtime,
			resourceLoader: loader, settingsManager: settings, sessionManager: SessionManager.create(cwd, join(root, "sessions")),
			tools: ["delegate", "read", "intercom"] }));
		await session.bindExtensions({ mode: "rpc", uiContext: rpcUI() });
		await session.prompt("/persona ready-probe");

		let ids: string[] = [];
		const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
			fauxAssistantMessage(fauxToolCall(name, args, { id: `ready-test-${requests.length}` }), { stopReason: "toolUse" });
		const after = (reply: (texts: string[]) => ReturnType<typeof fauxAssistantMessage>) => (context: TranscriptContext) => {
			const texts = transcript(context);
			requests.push(texts);
			return reply(texts);
		};
		main.setResponses([
			after(() => call("delegate", { tasks: tasks.map((task) => ({ agent: "scout", task })) })),
			after((texts) => {
				const receipt = texts.find((text) => text.includes("Launched 2 background legs as one batch:")) ?? "";
				ids = [...new Set(runIds(receipt))];
				assert.equal(ids.length, 2, `expected an interactive delegate receipt, got: ${receipt}`);
				return call("read", { path: READS[0] });
			}),
			after(() => call("read", { path: READS[1] })),
			// Collect one report during the tool loop. Leave the other for the idle notifier.
			after(() => call("intercom", { action: "result", to: ids[0]! })),
			after(() => fauxAssistantMessage("Done with independent work.")),
			after(() => fauxAssistantMessage("Received the outstanding report.")),
			after(() => fauxAssistantMessage("Unexpected extra request.")),
		]);
		await Promise.all([
			once(events, "wake settled", { signal: deadline.signal }),
			session.prompt("Delegate two checks while independently reading both files."),
		]);
		await session.waitForIdle();

		assert.deepEqual(archived, ids, "the first leg settled alone, then the last leg settled");
		assert.equal(workerRequests, 2, "readiness must not launch or restart a worker");
		assert.equal(session.sessionManager.getBranch().filter(entry =>
			entry.type === "custom_message" && entry.customType === "pi-persona-reports-ready").length, 1, "one hint, not one per tool");
		assert.equal(starts, 2, "one operator turn and one idle wake");
		assert.deepEqual(settledAfter, [5, 6], "the four tool calls stayed in the operator turn; the wake took one request");
		assert.equal(requests.length, 6);
		const incomplete = requests[2]!.join("\n");
		const busy = requests[3]!.join("\n");
		const collected = requests[4]!.join("\n");
		const wake = requests[5]!.join("\n");
		assert.ok(incomplete.includes(NOTES[0]));
		assert.ok(busy.includes(NOTES[1]));
		assert.ok(!incomplete.includes(READY), "an incomplete batch is not ready");
		for (const body of REPORTS) {
			assert.ok(!incomplete.includes(body), "an incomplete batch reveals no report body");
			assert.ok(!busy.includes(body), "the busy readiness signal reveals no report body");
		}
		assert.ok(collected.includes(REPORTS[0]), "intercom result returns the first body before idle");
		assert.ok(!collected.includes(REPORTS[1]), "the other body waits for the idle wake");
		assert.equal(wake.split(REPORTS[0]).length, 2, "the collected body occurs only in the earlier tool result");
		assert.equal(wake.split(REPORTS[1]).length, 2, "the idle wake supplies the outstanding body exactly once");

		const signal = requests[3]!.filter((text) => text.includes(READY)).join("\n");
		assert.ok(signal, `missing ${READY} in the provider request immediately after the final independent read (settled: ${ids.join(", ")})`);
		assert.ok(Buffer.byteLength(signal, "utf8") <= 2_048, "the readiness signal is bounded for two legs");
		assert.deepEqual([...new Set(runIds(signal))].sort(), [...ids].sort(), "readiness names both settled runs");
	} finally {
		clearTimeout(timeout);
		deadline.abort();
		for (const release of releases) release.resolve();
		try {
			await session?.abort();
			await session?.extensionRunner?.emit({ type: "session_shutdown", reason: "quit" });
		} finally {
			session?.dispose();
			if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
			await rm(root, { recursive: true, force: true });
		}
	}
});
