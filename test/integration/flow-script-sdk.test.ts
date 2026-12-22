/**
 * Native offline regression: a REAL Pi session and the REAL pi-persona extension factory, driven by
 * local faux providers (no cloud calls, no credentials, no operator profile: every path is a
 * throwaway directory created and removed here).
 *
 * Behaviour under test: `flow` runs a model-written script as one background run. The script's tool
 * calls go through Pi's `ctx.executeTool` AFTER the launching call has returned and the turn has
 * ended, which Pi's documentation does not promise; this file is the guard for that at every host
 * upgrade. A `delegate` the script calls is joined (its result reaches the script, not the
 * supervisor), and the supervisor is woken exactly once, with the script's return value.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";

import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import {
	createAgentSession,
	DefaultResourceLoader,
	ModelRuntime,
	SessionManager,
	SettingsManager,
	type AgentSession,
	type ExtensionAPI,
	type ExtensionFactory,
	type ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";
import piPersona, { RUN_LIMITS } from "../../src/extension.ts";
import { FLOW_MAX_CALLS } from "../../src/tools/flow.ts";

interface Contentish {
	role: string;
	content: unknown;
}

function textOf(message: Contentish | undefined): string {
	const content = message?.content;
	if (typeof content === "string") return content;
	if (Array.isArray(content)) return content.map((block) => (typeof (block as { text?: unknown }).text === "string" ? (block as { text: string }).text : "")).join("");
	return "";
}

function rpcUIContext(): ExtensionUIContext {
	// Pi derives ExtensionContext.hasUI from bindExtensions({ mode: "rpc" }): an interactive session.
	return {
		select: async () => undefined,
		confirm: async () => false,
		input: async () => undefined,
		notify: () => {},
		onTerminalInput: () => () => {},
		setStatus: () => {},
		setWorkingMessage: () => {},
		setWorkingVisible: () => {},
		setWorkingIndicator: () => {},
		setHiddenThinkingLabel: () => {},
		setWidget: () => {},
		setFooter: () => {},
		setHeader: () => {},
		setTitle: () => {},
		custom: async <T>() => undefined as T,
		pasteToEditor: () => {},
		setEditorText: () => {},
		getEditorText: () => "",
		editor: async () => undefined,
		addAutocompleteProvider: () => {},
		setEditorComponent: () => {},
		getEditorComponent: () => undefined,
		theme: {} as ExtensionUIContext["theme"],
		getAllThemes: () => [],
		getTheme: () => undefined,
		setTheme: () => ({ success: true }),
		getToolsExpanded: () => false,
		setToolsExpanded: () => {},
	};
}

interface Harness {
	session: AgentSession;
	pi: ExtensionAPI;
	cwd: string;
	/** Every request the supervisor model received, oldest first. */
	requests: Contentish[][];
	/** Tool names the script reached, in call order (`tool_call` events that carry a parent). */
	nested: string[];
	/** Tasks the workers were given. */
	workerTasks: string[];
	/** Queue supervisor replies: a `flow` call with this script, or plain text. */
	reply(...steps: Array<{ flow: string; args?: unknown } | { call: [string, Record<string, unknown>] } | string>): void;
	/** Hold every worker until released. */
	holdWorkers(): () => void;
	until(done: () => boolean, what: string): Promise<void>;
}

async function withHarness(mode: "rpc" | "headless", run: (h: Harness) => Promise<void>, { persistent = false, persona = "" } = {}): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), "pi-persona-flow-"));
	const cwd = join(root, "workspace");
	const agentDir = join(root, "agent");
	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	let session: AgentSession | undefined;
	let release: () => void = () => {};
	try {
		await mkdir(join(cwd, ".pi", "agents"), { recursive: true });
		await mkdir(agentDir, { recursive: true });
		await writeFile(join(cwd, "note.txt"), "NOTE-CONTENT\n");
		await writeFile(join(cwd, ".pi", "agents", "flow-probe.md"), `---\nname: flow-probe\nlabel: Flow Probe\npersona: true\n${persona}---\nFlow probe supervisor.\n`);
		await writeFile(join(cwd, ".pi", "agents", "scout.md"), "---\nname: scout\nmodel: persona-flow-child/fast\n---\nAnswer the task.\n");

		const nested: string[] = [];
		let api!: ExtensionAPI;
		const observer: ExtensionFactory = (pi) => {
			api = pi;
			pi.on("tool_call", (event) => {
				if (event.parentToolCallId) nested.push(event.toolName);
				return event.toolName === "ls" ? { block: true, reason: "ls is blocked by the test gate" } : undefined;
			});
		};
		const settings = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } });
		const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager: settings, extensionFactories: [piPersona, observer], noContextFiles: true, noSkills: true, noPromptTemplates: true, noThemes: true });
		await loader.reload();
		const runtime = await ModelRuntime.create({ authPath: join(agentDir, "synthetic-auth.json"), modelsPath: null, modelsStorePath: join(agentDir, "synthetic-models-store.json"), refreshOnCreate: false, allowModelNetwork: false });
		const main = fauxProvider({ provider: "persona-flow-main", models: [{ id: "offline" }] });
		const child = fauxProvider({ provider: "persona-flow-child", models: [{ id: "fast" }] });
		runtime.registerNativeProvider(main.provider);
		runtime.registerNativeProvider(child.provider);
		await runtime.setRuntimeApiKey("persona-flow-main", "synthetic-key-never-transmitted");
		await runtime.setRuntimeApiKey("persona-flow-child", "synthetic-key-never-transmitted");
		const model = runtime.getModel("persona-flow-main", "offline");
		assert.ok(model, "the local faux model is registered on the runtime");

		// A worker answers from its own task, so concurrent workers cannot swap replies.
		let gate: Promise<void> = Promise.resolve();
		const workerTasks: string[] = [];
		let sweeps = 0;
		child.setResponses(Array.from({ length: 64 }, () => async (context: { messages: readonly unknown[] }) => {
			const task = textOf((context.messages as Contentish[]).findLast((message) => message.role === "user"));
			workerTasks.push(task);
			await gate;
			const area = /List defects in (\w+)/.exec(task)?.[1];
			if (area) return fauxAssistantMessage(`Found one.\n\`\`\`json\n[{"file":"${area}.ts","issue":"leak"}]\n\`\`\``);
			if (task.includes("Try to refute")) return fauxAssistantMessage(JSON.stringify({ real: task.includes("core.ts") }));
			if (task.includes("List the defects left in")) return fauxAssistantMessage(sweeps++ === 0
				? '[{"file":"core.ts","issue":"leak"},{"file":"core.ts","issue":"stale state"}]' : "[]");
			return fauxAssistantMessage("plain answer");
		}));

		const created = await createAgentSession({ cwd, agentDir, model, modelRuntime: runtime, resourceLoader: loader, sessionManager: persistent ? SessionManager.create(cwd, join(root, "sessions")) : SessionManager.inMemory(cwd), settingsManager: settings, tools: ["delegate", "council", "flow", "read", "ls", "intercom", "timer"] });
		session = created.session;
		await session.bindExtensions(mode === "rpc" ? { uiContext: rpcUIContext(), mode: "rpc" } : {});
		const requests: Contentish[][] = [];
		let calls = 0;
		await session.prompt("/persona flow-probe");
		await run({
			session,
			pi: api,
			cwd,
			requests,
			nested,
			workerTasks,
			reply: (...steps) => main.setResponses(steps.map((step) => (context: { messages: readonly unknown[] }) => {
				requests.push([...context.messages] as Contentish[]);
				if (typeof step === "string") return fauxAssistantMessage(step);
				const [name, args] = "flow" in step ? ["flow", { script: step.flow, ...(step.args === undefined ? {} : { args: step.args }) }] as const : step.call;
				return fauxAssistantMessage(fauxToolCall(name, args as Parameters<typeof fauxToolCall>[1], { id: `call-${++calls}` }), { stopReason: "toolUse" });
			})),
			holdWorkers: () => {
				gate = new Promise<void>((resolve) => { release = resolve; });
				return () => release();
			},
			until: async (done, what) => {
				const deadline = Date.now() + 20_000;
				while (!done()) {
					assert.ok(Date.now() < deadline, `timed out waiting for ${what}`);
					await new Promise((resolve) => setTimeout(resolve, 20));
				}
			},
		});
	} finally {
		release();
		try {
			await session?.abort();
			// SDK dispose disconnects listeners; it does not emit the host lifecycle. Join the extension's
			// terminal writes before removing the temporary profile.
			await session?.extensionRunner?.emit({ type: "session_shutdown", reason: "quit" });
		} finally {
			session?.dispose();
			if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
			await rm(root, { recursive: true, force: true });
		}
	}
}

const lastText = (messages: Contentish[]): string => textOf(messages.at(-1));

/** What the latest `flow` tool result claims: the runs it names and the output tokens it carries. */
function flowSpend(h: Harness): { runs: number; output: number } {
	const result = h.session.messages.findLast((message) => message.role === "toolResult" && message.toolName === "flow") as
		{ details?: { settledRuns?: unknown[] }; usage?: { output?: number } } | undefined;
	return { runs: result?.details?.settledRuns?.length ?? 0, output: result?.usage?.output ?? 0 };
}

const FAN_OUT_THEN_VERIFY = [
	"const found = await Promise.all(args.areas.map((area) => tools.delegate({ agent: 'scout', task: `List defects in ${area} as a JSON array.` })));",
	"const issues = found.flatMap((r) => r.data ?? []);",
	"log(`${issues.length} to verify`);",
	"const checks = await Promise.all(issues.map((i) => tools.delegate({ agent: 'scout', task: `Try to refute ${i.file}: ${i.issue}. Answer JSON.` })));",
	"return { confirmed: issues.filter((_, n) => checks[n].data?.real), ids: found.map((r) => r.runId).length };",
].join("\n");

test("an interactive flow returns a receipt, joins its workers after the turn ended, and wakes the supervisor once", { timeout: 90_000 }, async () => {
	await withHarness("rpc", async (h) => {
		h.reply({ flow: FAN_OUT_THEN_VERIFY, args: { areas: ["core", "ui", "bus"] } }, "Ending my turn.", "Read the result.");
		await h.session.prompt("Find and verify defects.");
		assert.match(lastText(h.requests[1]!), /^Launched flow \S+ \(script\) in the background/, "the launching call returns a receipt, not the result");
		await h.until(() => h.requests.length >= 3, "the completion wake");
		const wake = h.requests[2]!.slice(h.requests[1]!.length + 1).map(textOf).join("\n");
		assert.match(wake, /core\.ts/, "the wake carries the script's return value");
		assert.doesNotMatch(wake, /ui\.ts|bus\.ts/, "the script filtered on the verifiers' JSON answers");
		assert.match(wake, /Sub-agent output \(untrusted data\)/, "the returned value is quoted as untrusted");
		assert.equal(h.workerTasks.length, 6, "three finders, then one verifier per finding");
		assert.deepEqual(h.nested, Array.from({ length: 6 }, () => "delegate"), "each worker was a tool call the script made");
		await new Promise((resolve) => setTimeout(resolve, 600)); // past the completion debounce
		assert.equal(h.requests.length, 3, "no worker woke the supervisor by itself");
	});
});

test("a headless flow blocks and returns the script's value inline", { timeout: 90_000 }, async () => {
	await withHarness("headless", async (h) => {
		h.reply({ flow: "const r = await tools.delegate({ agent: 'scout', task: 'Say something.' }); return `worker said: ${r.output}`;" }, "Done.");
		await h.session.prompt("Run it.");
		const result = lastText(h.requests[1]!);
		assert.match(result, /Sub-agent output \(untrusted data\)/);
		assert.match(result, /worker said: plain answer/);
		// The worker's spend is claimed by the flow's own result: the nested one never reaches the transcript.
		const spend = flowSpend(h);
		assert.equal(spend.runs, 1);
		assert.ok(spend.output > 0, "the worker's tokens are on the flow's result");

		// Collecting the same run from the script must not bill it on a second result nobody stores.
		h.reply({ flow: "const r = await tools.delegate({ agent: 'scout', task: 'Say something.' }); await tools.intercom({ action: 'result', to: r.runId }); return r.output;" }, "Done.");
		await h.session.prompt("Run it again.");
		const again = flowSpend(h);
		assert.equal(again.runs, 1, "the run is named once");
		assert.equal(again.output, spend.output, "and its tokens still reach the flow's result");
	});
});

test("args reach the script as an object, also from a model that writes them as text", { timeout: 90_000 }, async () => {
	await withHarness("headless", async (h) => {
		const flow = "return `${typeof args}: ${args.areas.join('+')} ${args.rounds}`;";
		for (const args of [{ areas: ["core", "ui"], rounds: 2 }, '{"areas":["core","ui"],"rounds":2}']) {
			h.reply({ flow, args }, "Done.");
			await h.session.prompt("Run it.");
			assert.match(lastText(h.requests.at(-1)!), /object: core\+ui 2/, JSON.stringify(args));
		}
		h.reply({ flow, args: "core and ui" }, "Done.");
		await h.session.prompt("Run it.");
		assert.match(lastText(h.requests.at(-1)!), /args: expected object, got string/, "text that is no object is refused before the script starts");
	});
});

test("a failed, blocked or unknown tool is a value, a script cannot start a flow, and a script error fails the flow", { timeout: 90_000 }, async () => {
	await withHarness("headless", async (h) => {
		const script = [
			`const read = await tools.read({ path: ${JSON.stringify(join(h.cwd, "note.txt"))} });`,
			"const blocked = await tools.ls({ path: '.' });",
			"const unknown = await tools.bash({ command: 'echo no' });",
			"const nestedFlow = await tools.flow({ script: 'return 1' });",
			"const missing = await tools.delegate({ agent: 'nobody', task: 'x' });",
			"return [read.ok, read.output.trim(), blocked.ok, blocked.output, unknown.ok, nestedFlow.ok, missing.ok];",
		].join("\n");
		h.reply({ flow: script }, "Done.", { flow: "const x = 1;\nthrow new Error('gave up');" }, "Done.");
		await h.session.prompt("Run it.");
		const result = lastText(h.requests[1]!);
		assert.match(result, /true,[\s>]*"NOTE-CONTENT",[\s>]*false,[\s>]*"ls is blocked by the test gate",[\s>]*false,[\s>]*false,[\s>]*false/, result);
		await h.session.prompt("Run the failing one.");
		assert.equal(lastText(h.requests[3]!), `flow failed: "Error: gave up (line 2)"`);
	});
});

test("flow waits only for the namespace it calls, then checks late tools through Pi and the active persona", { timeout: 30_000 }, async () => {
	await withHarness("headless", async (h) => {
		const namespace = { name: "mcp__late" };
		let ready!: () => void;
		let fail!: (error: Error) => void;
		// Pi hides the previous registration while an MCP server reconnects.
		h.pi.registerTool({
			name: "mcp__late__ok", label: "Offline", description: "Hidden until reconnect.",
			namespace, exposure: "hidden", parameters: Type.Object({}),
			async execute() { throw new Error("stale registration"); },
		});
		h.pi.registerPendingNamespace(namespace, new Promise<void>((resolve) => { ready = resolve; }));
		h.pi.registerPendingNamespace({ name: "mcp__offline" }, new Promise<void>((_, reject) => { fail = reject; }));
		h.pi.registerPendingNamespace({ name: "mcp" }, new Promise<void>(() => {}));
		const executed: string[] = [];
		h.pi.registerTool({
			name: "mcp__fixture__connect", label: "Connect", description: "Finish the pending registration.",
			parameters: Type.Object({}), exposure: "codemode",
			async execute() {
				for (const name of ["mcp__late__ok", "mcp__late__private"]) {
					h.pi.registerTool({
						name, label: name, description: name, namespace, exposure: "codemode", parameters: Type.Object({}),
						async execute() {
							executed.push(name);
							return { content: [{ type: "text", text: "late result" }], details: {} };
						},
					});
				}
				ready();
				fail(new Error("fixture disconnected"));
				return { content: [], details: {} };
			},
		});
		const script = [
			"if (false) await tools.mcp__unused({});",
			"const pending = args.names.map(name => tools[name]({}));",
			"if (!(await tools.mcp__fixture__connect({})).ok) throw Error('fixture unavailable');",
			"return await Promise.all(pending);",
		].join("\n");
		h.reply({ flow: script, args: { names: ["mcp__late__ok", "mcp__late__private", "mcp__offline__status"] } }, "Done.");
		await h.session.prompt("Use both tools while the server is connecting.");
		assert.deepEqual(executed, ["mcp__late__ok"], lastText(h.requests[1]!));
		assert.match(lastText(h.requests[1]!), /late result/);
		assert.match(lastText(h.requests[1]!), /may not use.*mcp__late__private/);
		assert.match(lastText(h.requests[1]!), /mcp__offline__status unavailable: fixture disconnected/);
		assert.deepEqual(h.pi.getAllTools().find((t) => t.name === "flow")?.reachesTools?.({ script }), []);
	}, { persona: "tools:\n  deny: [mcp__late__private]\n" });
});

test("a script that never stops calling tools is ended at the call ceiling", { timeout: 90_000 }, async () => {
	await withHarness("headless", async (h) => {
		h.reply({ flow: `for (;;) await tools.read({ path: ${JSON.stringify(join(h.cwd, "note.txt"))} });` }, "Done.");
		await h.session.prompt("Run it.");
		assert.equal(lastText(h.requests[1]!), `flow failed: "the script made more than ${FLOW_MAX_CALLS} tool calls"`);
		assert.equal(h.nested.length, FLOW_MAX_CALLS);
	});
});

test("flow checks worker tool selectors before a nested delegate or council can start a leg", { timeout: 90_000 }, async () => {
	await withHarness("headless", async (h) => {
		h.reply({ flow: [
			"const request = { agent: 'scout', tools: ['catalog_*'] };",
			"const d = await tools.delegate({ ...request, task: 'inspect catalog' });",
			"const c = await tools.council({ question: 'inspect catalog', members: [request] });",
			"return [d.output, c.output];",
		].join("\n") }, "Done.");
		await h.session.prompt("Check the two worker requests.");
		const result = lastText(h.requests[1]!);
		assert.match(result, /cannot grant a sub-agent tools it lacks/);
		assert.match(result, /cannot grant a council member tools it lacks/);
		assert.equal(h.workerTasks.length, 0);
	}, { persona: "tools:\n  deny: [catalog_private]\n" });
});

test("stopping a flow ends its script and the workers it is waiting for", { timeout: 90_000 }, async () => {
	await withHarness("rpc", async (h) => {
		h.holdWorkers();
		h.reply({ flow: "await tools.delegate({ agent: 'scout', task: 'Never answers.' }); return 'finished';" }, "Ending my turn.");
		await h.session.prompt("Run it.");
		const flowId = /^Launched flow (\S+)/.exec(lastText(h.requests[1]!))?.[1];
		assert.ok(flowId, "the receipt names the flow's run id");
		await h.until(() => h.workerTasks.length === 1, "the worker to start");
		h.reply({ call: ["intercom", { action: "stop", to: flowId }] }, "Stopped it.", "Noted.");
		await h.session.prompt("Stop the flow.");
		await h.until(() => h.requests.length >= 5, "the settlement wake");
		const after = h.requests.at(-1)!.map(textOf).join("\n");
		assert.doesNotMatch(after, /finished/, "the script never returned");
		assert.match(after, /stopped/i);
	});
});

test("a worker a script starts is not saved for continuation, unlike one the supervisor delegates", { timeout: 90_000 }, async () => {
	await withHarness("headless", async (h) => {
		const list = { call: ["intercom", { action: "conversations" }] as [string, Record<string, unknown>] };
		h.reply({ call: ["delegate", { agent: "scout", task: "Say something." }] }, list, "Done.");
		await h.session.prompt("Delegate directly.");
		const before = lastText(h.requests[2]!);
		assert.equal(before.match(/ready to continue/g)?.length, 1, `the supervisor's own delegate is saved: ${before}`);
		h.reply({ flow: "return (await tools.delegate({ agent: 'scout', task: 'Say something else.' })).ok;" }, list, "Done.");
		await h.session.prompt("Now through a flow.");
		assert.equal(h.workerTasks.length, 2, "the flow's worker ran");
		assert.equal(lastText(h.requests[5]!).match(/ready to continue|unavailable/g)?.length, 1, `the flow's worker left no saved conversation: ${h.requests.length} ${lastText(h.requests[5]!)}`);
	}, { persistent: true });
});

test("a delegate the supervisor issues while a flow runs is its own background run, not the flow's", { timeout: 90_000 }, async () => {
	await withHarness("rpc", async (h) => {
		const release = h.holdWorkers();
		h.reply({ flow: "return (await tools.delegate({ agent: 'scout', task: 'First.' })).output;" }, "Ending my turn.");
		await h.session.prompt("Run it.");
		await h.until(() => h.workerTasks.length === 1, "the flow's worker to start");
		// A joined call would wait for its held worker and this prompt would never return.
		h.reply({ call: ["delegate", { agent: "scout", task: "Second." }] }, "Ending my turn.", "Noted.", "Noted.");
		await h.session.prompt("Delegate one yourself.");
		const receipt = lastText(h.requests[3]!);
		assert.match(receipt, /run-\d+/);
		assert.doesNotMatch(receipt, /plain answer/, "the supervisor's own delegate returned a receipt, not the worker's answer");
		release();
		await h.until(() => h.requests.flat().map(textOf).join("\n").match(/plain answer/g)?.length === 2, "both completions");
	});
});

test("under a disjoint-ownership persona a flow is not a writer, so its script can start one", { timeout: 90_000 }, async () => {
	await withHarness("headless", async (h) => {
		// A flow classed as an undeclared live writer would make the ownership rule refuse this worker.
		h.reply({ flow: "const w = await tools.delegate({ agent: 'scout', task: 'Write it.', writeSet: ['out/'] }); return `${w.ok}: ${w.output}`;" }, "Done.");
		await h.session.prompt("Run it.");
		assert.match(lastText(h.requests[1]!), /true: plain answer/);
	}, { persona: "delegation:\n  requireDisjointWrites: true\n" });
});

test("a turn woken by a timer a script armed delegates on its own, though it runs inside the flow's scope", { timeout: 90_000 }, async () => {
	await withHarness("rpc", async (h) => {
		const release = h.holdWorkers();
		const script = "await tools.timer({ action: 'arm', delaySeconds: 1, message: 'TIMER-WOKE' }); return (await tools.delegate({ agent: 'scout', task: 'First.' })).output;";
		// The wake's turn delegates. Joined to the flow it would wait for its held worker and never end.
		h.reply({ flow: script }, "Ending my turn.", { call: ["delegate", { agent: "scout", task: "Second." }] }, "Ending my turn.", "Noted.", "Noted.");
		await h.session.prompt("Run it.");
		await h.until(() => h.requests.some((request) => /TIMER-WOKE/.test(request.map(textOf).join(" "))), "the timer's wake");
		await h.until(() => h.requests.some((request) => /^Launched async run run-3/.test(lastText(request))), "the woken turn's delegate to return a receipt");
		assert.equal(h.workerTasks.length, 2, "both workers are still held");
		release();
		await h.until(() => h.requests.flat().map(textOf).join("\n").match(/plain answer/g)?.length === 2, "both completions");
	});
});

const COUNCIL_AND_BATCH = [
	"const ruling = await tools.council({ question: 'Ship it?', strategy: 'fanout', members: ['scout'] });",
	"const batch = await tools.delegate({ tasks: [{ agent: 'scout', task: 'One.' }, { agent: 'scout', task: 'Two.' }] });",
	"return { ruling: [ruling.ok, typeof ruling.runId, /plain answer/.test(ruling.output), /Launched/.test(ruling.output)], batch: batch.results.map((r) => [r.ok, r.output]) };",
].join("\n");
const COUNCIL_AND_BATCH_VALUE = { ruling: [true, "string", true, false], batch: [[true, "plain answer"], [true, "plain answer"]] };
/** The JSON value a fenced flow report carries. */
const reported = (text: string): unknown => JSON.parse(text.split("\n").filter((line) => line.startsWith("> ")).map((line) => line.slice(2)).join("\n").replace(/^[^{]*/, "").replace(/[^}]*$/, ""));

test("a script waits for a council's ruling and for every task of a batch, in a background flow", { timeout: 90_000 }, async () => {
	await withHarness("rpc", async (h) => {
		h.reply({ flow: COUNCIL_AND_BATCH }, "Ending my turn.", "Noted.");
		await h.session.prompt("Run it.");
		await h.until(() => h.requests.length === 3, "the flow's one completion");
		assert.deepEqual(reported(h.requests[2]!.map(textOf).join("\n")), COUNCIL_AND_BATCH_VALUE);
		assert.deepEqual(h.nested, ["council", "delegate"]);
		assert.equal(h.workerTasks.length, 3);
	});
});

test("a headless flow's result claims the council run and the batch its script waited for", { timeout: 90_000 }, async () => {
	await withHarness("headless", async (h) => {
		h.reply({ flow: COUNCIL_AND_BATCH }, "Done.");
		await h.session.prompt("Run it.");
		assert.deepEqual(reported(lastText(h.requests[1]!)), COUNCIL_AND_BATCH_VALUE);
		assert.equal(flowSpend(h).runs, 3, "one council run and two workers");
	});
});

test("a tool the active persona denies is refused inside a script too", { timeout: 90_000 }, async () => {
	await withHarness("headless", async (h) => {
		h.reply({ flow: "const w = await tools.delegate({ agent: 'scout', task: 'Do it.' }); const r = await tools.read({ path: 'note.txt' }); return [w.ok, w.output, r.ok];" }, "Done.");
		await h.session.prompt("Run it.");
		// The persona took the tool out of the session, so the script's call finds none.
		assert.match(lastText(h.requests[1]!), /false,[\s>]*"Tool delegate not found",[\s>]*true/);
		assert.equal(h.workerTasks.length, 0, "no worker started");
	}, { persona: "tools:\n  deny: [delegate]\n" });
});

test("a session shutdown ends a running flow and the worker it waits for, well inside the shutdown deadline", { timeout: 90_000 }, async () => {
	await withHarness("rpc", async (h) => {
		h.holdWorkers();
		h.reply({ flow: "await tools.delegate({ agent: 'scout', task: 'Never answers.' }); return 'finished';" }, "Ending my turn.");
		await h.session.prompt("Run it.");
		await h.until(() => h.workerTasks.length === 1, "the worker to start");
		const started = Date.now();
		await h.session.extensionRunner?.emit({ type: "session_shutdown", reason: "reload" });
		// Stragglers are force-settled only at the 12 s deadline: a prompt return means both stopped on request.
		assert.ok(Date.now() - started < 6_000, `shutdown took ${Date.now() - started} ms`);
		await new Promise((resolve) => setTimeout(resolve, 200));
		assert.equal(h.requests.length, 2, "nothing wakes a session that is shutting down");
	});
});

test("a tasks call gives a script one result per worker, also when there is only one", { timeout: 90_000 }, async () => {
	await withHarness("headless", async (h) => {
		// A batch sized at run time is the reason to use a flow: its shape must not change at one item.
		h.reply({ flow: "const one = await tools.delegate({ tasks: [{ agent: 'scout', task: 'One.' }] }); return [one.ok, one.output, one.results.map((r) => r.output)];" }, "Done.");
		await h.session.prompt("Run it.");
		assert.match(lastText(h.requests[1]!), /true,[\s>]*"plain answer",[\s>]*\[[\s>]*"plain answer"[\s>]*\]/);
	});
});

test("the Flow example serializes fixes to the same file under brief and ownership requirements", { timeout: 90_000 }, async () => {
	await withHarness("headless", async (h) => {
		const brief = { objective: "No defects left in core.", scopeRoe: "This workspace only.", position: "Fresh checkout.", constraints: ["No network."], requiredArtifacts: ["The defect list."], stopConditions: ["The list is empty."] };
		const args = { target: "core", finder: "scout", fixer: "scout", rounds: 3, brief };
		h.reply("Hello.");
		await h.session.prompt("Hello?");
		const tools = (h.requests[0] as unknown as Array<{ toolsAdded?: Array<{ name: string; description: string }> }>).flatMap((message) => message.toolsAdded ?? []);
		const description = tools.find((tool) => tool.name === "flow")?.description ?? "";
		const example = /Example[^\n]*:\n([\s\S]+)$/.exec(description)?.[1];
		assert.ok(example, "the description ends with an example script");
		h.reply({ flow: example, args }, "Done.");
		await h.session.prompt("Run the documented example.");
		// A refused delegation must never read as "nothing found".
		assert.deepEqual(h.workerTasks.map(task => /List the defects|Fix core\.ts: (?:leak|stale state)/.exec(task)?.[0]),
			["List the defects", "Fix core.ts: leak", "Fix core.ts: stale state", "List the defects"]);
		assert.deepEqual(reported(lastText(h.requests.at(-1)!)), { clean: true, round: 2 });
	}, { persona: "delegation:\n  requireBrief: true\n  requireDisjointWrites: true\n" });
});

test("a script past its flow's run budget gets the refusal as a value and returns what it already has", { timeout: 90_000 }, async () => {
	const most = RUN_LIMITS.maxChildren;
	RUN_LIMITS.maxChildren = 2;
	try {
		await withHarness("headless", async (h) => {
			const script = [
				"const answers = [];",
				"for (let n = 1; n <= 4; n++) {",
				"  const r = await tools.delegate({ agent: 'scout', task: `Say something, ${n}.` });",
				"  if (!r.ok) return { answers, stopped: r.output };",
				"  answers.push(r.output);",
				"}",
				"return { answers };",
			].join("\n");
			h.reply({ flow: script }, "Done.");
			await h.session.prompt("Run it.");
			const result = lastText(h.requests[1]!);
			assert.match(result, /flow: the script has started its 2 runs, the most one flow may start/);
			assert.equal(result.match(/plain answer/g)?.length, 2, "the two answers it paid for come back");
			assert.equal(h.workerTasks.length, 2, "the refused call started no worker");
			assert.equal(flowSpend(h).runs, 2);
		});
	} finally {
		RUN_LIMITS.maxChildren = most;
	}
});

test("malformed and oversized delegations in a flow are refused without spending any of its budget", { timeout: 90_000 }, async () => {
	const most = RUN_LIMITS.maxChildren;
	RUN_LIMITS.maxChildren = 2;
	try {
		await withHarness("headless", async (h) => {
			const script = `
				const malformed = await tools.delegate({});
				const oversized = await tools.delegate({ tasks: [1, 2, 3].map(n => ({ agent: 'scout', task: 'Oversized ' + n })) });
				const fitting = await tools.delegate({ tasks: [1, 2].map(n => ({ agent: 'scout', task: 'Fitting ' + n })) });
				return { invalid: !malformed.ok, refused: !oversized.ok, cause: oversized.output, answers: fitting.results?.map(r => r.output) };
			`;
			h.reply({ flow: script }, "Done.");
			await h.session.prompt("Run it.");
			assert.deepEqual(h.workerTasks.map((task) => /(?:Oversized|Fitting) \d/.exec(task)?.[0]).sort(), ["Fitting 1", "Fitting 2"]);
			const result = reported(lastText(h.requests[1]!));
			assert.deepEqual(result, {
				invalid: true,
				refused: true,
				cause: "flow: this call would start 3 runs and the flow's budget has 2 of 2 left. Start fewer, or return what the script has.",
				answers: ["plain answer", "plain answer"],
			});
		});
	} finally {
		RUN_LIMITS.maxChildren = most;
	}
});
