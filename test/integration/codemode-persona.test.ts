/**
 * Native offline regression: a REAL Pi1 session, the REAL pi-persona extension factory and the
 * REAL builtin `codemode` extension (QuickJS), driven by a local faux provider. No cloud calls,
 * no credentials, no operator profile: every auth/model/cache/workspace/temp path is a throwaway
 * directory created (and removed) here.
 *
 * The behaviour under test is the nesting contract of the delegation nudge. A codemode script's
 * `tools.read()` runs the FULL tool pipeline (permission gate, telemetry, `tool_result` hooks) but
 * Pi records the nested result on the CALLING call — only the script's printed output reaches the
 * model. So a nested read of a >`singleHeavyChars` file must NOT trip the "fat one-shot dump"
 * nudge, must NOT mint a `pi-persona-nudge` card, and must NOT consume a step of the by-hand
 * streak; the OUTER codemode result is what the model reads and it alone drives the nudge.
 *
 * Everything asserted here is host-produced: the nested marker is the `parentToolCallId` the real
 * agent loop sets, the nudge/card assertions come from the real hook plus the real `appendEntry`,
 * and the content assertions come from the context of the real next provider request. Positive
 * controls (a 3-step sweep, and a direct >`singleHeavyChars` read of the very same file) prove the
 * nudge path is armed in this session, so a silent nested result can never be mistaken for a
 * disarmed harness or a persona that never activated.
 */

import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { contentText, fauxAssistantMessage, fauxProvider, fauxToolCall, getSystemMessageText, resolveTranscript, type TranscriptContext } from "@earendil-works/pi-ai";
import {
	createAgentSession,
	createCodemodeExtension,
	createPowerShellToolDefinition,
	DefaultResourceLoader,
	ModelRuntime,
	SessionManager,
	SettingsManager,
	type AgentSession,
	type ExtensionFactory,
	type ExtensionUIContext,
	type ToolDefinition,
	type ToolResultEvent,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import piPersona from "../../src/extension.ts";
import { commitLedgerEvent, loadLedger } from "../../src/exocom/ledger.ts";
import { endpoint, ledgerPath, workspaceHash } from "../../src/exocom/paths.ts";
import { ExocomPlane } from "../../src/exocom/plane.ts";
import { readAll } from "../../src/exocom/registry.ts";
import { TELEMETRY_EVENT_NAME } from "../../src/telemetry/contract.ts";

/** The nudge's own marker, as rendered by the production renderer (`core/nudge.ts`). */
const CHECKPOINT = "delegation checkpoint";
/** A string that exists ONLY inside the heavy file the script reads. */
const HEAVY = "HEAVYPAYLOAD";

interface CapturedResult {
	toolName: string;
	toolCallId: string;
	parentToolCallId?: string | undefined;
	chars: number;
	isError: boolean;
	/** `pi-persona-nudge` cards already appended when this result's hooks finished. */
	nudgesBefore: number;
	/** 1-based index among MODEL-VISIBLE results; -1 for a nested one. */
	modelVisibleIndex: number;
}

interface Contentish {
	role: string;
	content: unknown;
}

function textOf(message: Contentish): string {
	const content = message.content;
	if (typeof content === "string") return content;
	if (Array.isArray(content)) {
		return content.map((block) => {
			const text = (block as { text?: unknown }).text;
			return typeof text === "string" ? text : "";
		}).join("");
	}
	return "";
}

/** Text of the newest tool result in a provider request — what the model actually received. */
function lastToolResultText(messages: readonly Contentish[]): string {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i];
		if (message && message.role === "toolResult") return textOf(message);
	}
	return "";
}

function rpcUIContext(notifications: string[]): ExtensionUIContext {
	// Pi derives ExtensionContext.hasUI from bindExtensions({ mode: "rpc" }); these methods only
	// satisfy the host surface. `notify` is load-bearing: it is how a real `/persona` switch
	// reports back, which is how the test proves a persona is actually active.
	return {
		select: async () => undefined,
		confirm: async () => false,
		input: async () => undefined,
		notify: (message) => { notifications.push(message); },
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
	setResponses: ReturnType<typeof fauxProvider>["setResponses"];
	dispose: () => Promise<void>;
	notifications: string[];
	results: CapturedResult[];
	nudges: string[];
	telemetryTypes: string[];
}

/**
 * A real session carrying the real pi-persona extension and the real builtin codemode extension,
 * loaded through the PUBLIC `DefaultResourceLoader` — no hand-built ResourceLoader stub, no fake
 * hooks, no production test seam. The observer is an ordinary extension factory registered
 * alongside them; it only records what the host hands it.
 */
async function harness(options: { persona: string; tools: string[]; cwd: string; agentDir: string; customTools?: ToolDefinition[]; codemode?: "on" | "only"; builtinCodemode?: boolean; excludeTools?: string[] }): Promise<Harness> {
	const notifications: string[] = [];
	const results: CapturedResult[] = [];
	const nudges: string[] = [];
	const telemetryTypes: string[] = [];
	let modelVisible = 0;
	let disposal: Promise<void> | undefined;

	const observer: ExtensionFactory = (pi) => {
		pi.events.on(TELEMETRY_EVENT_NAME, (event: unknown) => {
			if (event && typeof event === "object" && "type" in event && typeof event.type === "string") telemetryTypes.push(event.type);
		});
		pi.on("tool_result", (event: ToolResultEvent) => {
			const text = event.content.map((block) => (block.type === "text" ? block.text : "")).join("");
			const nested = typeof event.parentToolCallId === "string" && event.parentToolCallId.length > 0;
			results.push({
				toolName: event.toolName,
				toolCallId: event.toolCallId,
				parentToolCallId: event.parentToolCallId,
				chars: text.length,
				isError: event.isError,
				nudgesBefore: nudges.length,
				modelVisibleIndex: nested ? -1 : ++modelVisible,
			});
		});
	};

	const settings = SettingsManager.inMemory({
		retry: { enabled: false },
		compaction: { enabled: false },
		codemode: { mode: options.codemode ?? "on" },
	});
	const loader = new DefaultResourceLoader({
		cwd: options.cwd,
		agentDir: options.agentDir,
		settingsManager: settings,
		extensionFactories: [piPersona, options.builtinCodemode
			? { name: "codemode", factory: createCodemodeExtension(), replaceable: true, builtin: true }
			: createCodemodeExtension(), observer],
		noContextFiles: true,
		noSkills: true,
		noPromptTemplates: true,
		noThemes: true,
	});
	await loader.reload();

	const runtime = await ModelRuntime.create({
		authPath: join(options.agentDir, "synthetic-auth.json"),
		modelsPath: null,
		modelsStorePath: join(options.agentDir, "synthetic-models-store.json"),
		refreshOnCreate: false,
		allowModelNetwork: false,
	});
	const faux = fauxProvider({
		provider: "persona-codemode-test",
		models: [{ id: "offline" }, { id: "second", name: "Second offline model" }],
	});
	runtime.registerNativeProvider(faux.provider);
	await runtime.setRuntimeApiKey("persona-codemode-test", "synthetic-key-never-transmitted");
	const model = runtime.getModel("persona-codemode-test", "offline");
	assert.ok(model, "the local faux model is registered on the runtime");

	const { session } = await createAgentSession({
		cwd: options.cwd,
		agentDir: options.agentDir,
		model,
		modelRuntime: runtime,
		resourceLoader: loader,
		sessionManager: SessionManager.inMemory(options.cwd),
		settingsManager: settings,
		tools: options.tools,
		...(options.excludeTools && { excludeTools: options.excludeTools }),
		...(options.customTools && { customTools: options.customTools }),
	});
	session.subscribe((event) => {
		const entry = event.type === "entry_appended" ? event.entry : undefined;
		if (entry && entry.type === "custom" && entry.customType === "pi-persona-nudge") {
			const data = entry.data as { content?: unknown } | undefined;
			nudges.push(typeof data?.content === "string" ? data.content : "");
		}
	});
	await session.bindExtensions({ uiContext: rpcUIContext(notifications), mode: "rpc" });
	await session.prompt(`/persona ${options.persona}`);

	return {
		session,
		setResponses: faux.setResponses,
		notifications,
		results,
		nudges,
		telemetryTypes,
		dispose: () => disposal ??= (async () => {
			try {
				await session.abort();
				// SDK dispose disconnects listeners; it does not emit the host lifecycle. Join the
				// extension's terminal writes and lease cleanup before removing its temporary profile.
				await session.extensionRunner?.emit({ type: "session_shutdown", reason: "quit" });
			} finally {
				session.dispose();
			}
		})(),
	};
}

async function scaffold(root: string): Promise<{ cwd: string; agentDir: string }> {
	const cwd = join(root, "workspace");
	const agentDir = join(root, "agent");
	await mkdir(join(cwd, ".pi", "agents"), { recursive: true });
	await writeFile(join(cwd, ".pi", "agents", "read-helper.md"), "---\nname: read-helper\ntools: [read]\n---\nRead the assigned file and report relevant facts.\n");
	await mkdir(agentDir, { recursive: true });
	return { cwd, agentDir };
}

async function exists(path: string): Promise<boolean> {
	try {
		await stat(path);
		return true;
	} catch {
		return false;
	}
}

async function exocomScaffold(t: TestContext) {
	// Scope both Unix endpoints to a short private TMPDIR, even when macOS supplies a long path.
	const root = await mkdtemp(join(process.platform === "win32" ? tmpdir() : "/tmp", "pp-exo-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const { cwd, agentDir } = await scaffold(root);
	const settings = { PI_CODING_AGENT_DIR: agentDir, PI_PERSONA_EXOCOM: "1", ...(process.platform !== "win32" && { TMPDIR: root }) };
	for (const [key, value] of Object.entries(settings)) {
		const previous = process.env[key];
		t.after(() => {
			if (previous === undefined) delete process.env[key];
			else process.env[key] = previous;
		});
		process.env[key] = value;
	}
	await writeFile(join(cwd, ".pi", "agents", "review-peer.md"), "---\nname: review-peer\npersona: true\n---\nReview the current work.\n");
	return { cwd, agentDir };
}

for (const builtinCodemode of [false, true]) {
	test(`native codemode only (${builtinCodemode ? "CLI builtin" : "SDK inline"}): an addressed peer can answer an Exocom ask while nested writes stay gated`, { timeout: 30_000 }, async (t) => {
		const { cwd, agentDir } = await exocomScaffold(t);
		const hash = workspaceHash(cwd);
		const file = ledgerPath(agentDir, hash);
		const sender = "reviewer";
		const answers: string[] = [];
		const peer = new ExocomPlane({ agentDir, hash, identity: { session_id: sender, name: "Reviewer", persona: "", purpose: "",
			color: "", model: "offline", cwd, endpoint: endpoint(agentDir, hash, sender, process.platform) },
			getCard: () => ({ name: "Reviewer", persona: "", model: "offline", context_pct: 0, inbox: 0 }), onInbound: () => ({ accepted: true }),
			onSemantic: (frame) => { if (frame.kind === "answer") answers.push(frame.evidence); return { accepted: true }; } });
		let h: Harness | undefined;
		try {
			await peer.start();
			h = await harness({ persona: "review-peer", cwd, agentDir, codemode: "only", builtinCodemode, tools: ["codemode", "write", "exocom_answer"] });
			assert.equal(h.session.getAllTools().find((tool) => tool.name === "codemode")?.sourceInfo.source, builtinCodemode ? "builtin" : "inline");
			const recipient = h.session.sessionManager.getSessionId();
			assert.ok(peer.listPeers().some((entry) => entry.session_id === recipient));
			// Record a durable ask with its optional wake deferred. The next ordinary turn must be able to close it.
			assert.ok(commitLedgerEvent(file, { kind: "ask", ask_id: "ready", work_key: "review", question: "Ready?",
				from_session: sender, from_name: "Reviewer", to_session: recipient, msg_id: "ask", ts: new Date().toISOString() }).ok);
			const calls = [
				'try { await tools.write({path:"before.txt",content:"early"}); } catch (e) { text("NESTED WRITE: " + e.message); }',
				'await tools.exocom_answer({ask_id:"ready",work_key:"review",ok:true,evidence:"Ready to proceed"});',
				'await tools.write({path:"after.txt",content:"ready"});',
			];
			const replies: string[] = [];
			let visibleTools: string[] = [];
			h.setResponses([...calls.map((code, index) => (context: TranscriptContext) => {
				replies.push(lastToolResultText(context.messages));
				if (index === 0) {
					const head = resolveTranscript(context, false).messages[0];
					if (head?.role === "system") visibleTools = head.toolsAdded?.map((tool) => tool.name) ?? [];
				}
				return fauxAssistantMessage(fauxToolCall("codemode", { code }, { id: `cm-${index}` }), { stopReason: "toolUse" });
			}), () => fauxAssistantMessage("done")]);
			await h.session.prompt("Check the pending question, answer it, then resume writing.");
			assert.deepEqual(visibleTools, ["codemode"]);
			assert.match(replies[1] ?? "", /NESTED WRITE: .*pending ask/i);
			assert.equal(await exists(join(cwd, "before.txt")), false);
			assert.deepEqual(answers, ["Ready to proceed"]);
			assert.equal(loadLedger(file).asks.length, 0);
			assert.equal(await exists(join(cwd, "after.txt")), true);

			// A resolved question changes one section. Presence updates alone must leave
			// the reusable system prefix and tool declarations untouched.
			const { session } = h;
			const patches = () => session.messages.filter((message) => message.role === "system");
			const initial = patches().length;
			h.setResponses([fauxAssistantMessage("ok"), fauxAssistantMessage("ok")]);
			await h.session.prompt("Continue after the answer.");
			assert.equal(patches().length, initial + 1);
			assert.deepEqual(patches().at(-1)?.sections, { persona_exocom_pending: null });
			peer.setProfile({ capabilities: ["review"], availability: "busy" });
			await h.session.prompt("Same peer, new availability.");
			assert.equal(patches().length, initial + 1);
		} finally {
			try { await h?.dispose(); } finally { await peer.stop(); }
		}
	});
}

test("Exocom keeps a session out of the peer pool when its host tool selection excludes answering", async (t) => {
	const { cwd, agentDir } = await exocomScaffold(t);
	for (const selection of [{ tools: ["read"] }, { tools: ["read", "exocom_*"], excludeTools: ["exocom_answer"] }]) {
		const h = await harness({ persona: "review-peer", cwd, agentDir, ...selection });
		try {
			assert.ok(h.session.getCallableToolNames().includes("read"));
			assert.equal(h.session.getAllTools().some((tool) => tool.name === "exocom_answer"), false);
			assert.deepEqual(h.session.getActiveToolNames().filter((name) => name.startsWith("exocom_")), []);
			assert.deepEqual(readAll(agentDir, workspaceHash(cwd)).map((peer) => peer.session_id), []);
			assert.ok(h.notifications.some((message) => message.includes("exocom_answer")), h.notifications.join("\n"));
		} finally { await h.dispose(); }
	}
});

test("native codemode: a fulfilled script cannot hide a rejected edit; clean and failed scripts keep Pi's receipts", { timeout: 90_000 }, async () => {
	const root = await mkdtemp(join(tmpdir(), "pi-persona-codemode-edit-"));
	const { cwd, agentDir } = await scaffold(root);
	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	let h: Harness | undefined;
	try {
		await writeFile(join(cwd, ".pi", "agents", "native-probe.md"), "---\nname: native-probe\npersona: true\n---\nCheck the edits.\n");
		await writeFile(join(cwd, "first.txt"), "old");
		await writeFile(join(cwd, "second.txt"), "different");
		h = await harness({ persona: "native-probe", tools: ["edit", "codemode"], cwd, agentDir, builtinCodemode: true });
		const edit = (file: string, before: string) => `tools.edit({path:"${file}.txt",edits:[{oldText:"${before}",newText:"new"}]})`;
		const first = edit("first", "old"), stale = edit("second", "PRIVATE_STALE_NEEDLE");
		const scripts = [
			`await Promise.allSettled([${first}, ${stale}]); return "batch processed";`,
			`return await ${edit("second", "different")};`,
			`return await ${stale};`,
		];
		const received: string[] = [];
		h.setResponses([...scripts.map((code, index) => (context: { messages: readonly Contentish[] }) => {
			if (index) received.push(lastToolResultText(context.messages));
			return fauxAssistantMessage(fauxToolCall("codemode", { code }, { id: `batch-${index}` }), { stopReason: "toolUse" });
		}), (context) => {
			received.push(lastToolResultText(context.messages));
			return fauxAssistantMessage("done");
		}]);
		await h.session.prompt("Apply the batch and check the receipts.");
		assert.deepEqual(h.results.filter(r => r.toolName === "edit").map(r => r.isError).sort(), [false, false, true, true]);
		assert.deepEqual(h.results.filter(r => r.toolName === "codemode").map(r => r.isError), [false, false, true]);
		assert.match(received[0]!, /batch processed/);
		assert.match(received[0]!, /edit\/write.*#2 edit error/);
		assert.doesNotMatch(received[0]!, /PRIVATE_STALE_NEEDLE|second\.txt/);
		assert.match(received[1]!, /Successfully replaced/);
		assert.match(received[2]!, /Script error:/);
		for (const text of received.slice(1)) assert.doesNotMatch(text, /\[pi-persona\] edit\/write/);
		assert.deepEqual(h.nudges, [], "a status receipt is not a delegation reminder");
	} finally {
		await h?.dispose();
		if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
		await rm(root, { recursive: true, force: true });
	}
});

test("native codemode preserves PowerShell exit data, timeout rejection and intercom routing errors", { timeout: 90_000 }, async () => {
	const root = await mkdtemp(join(tmpdir(), "pi-persona-ps-contract-"));
	const { cwd, agentDir } = await scaffold(root);
	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	let h: Harness | undefined;
	try {
		await writeFile(join(cwd, ".pi", "agents", "native-probe.md"), "---\nname: native-probe\npersona: true\n---\nCheck the results.\n");
		const shell = createPowerShellToolDefinition(cwd, { operations: {
			async exec(command, _cwd, { onData }) {
				if (command === "slow") throw new Error("timeout:5");
				onData(Buffer.from("fixture output\r\n"));
				return { exitCode: 2 };
			},
		} });
		h = await harness({ persona: "native-probe", tools: ["intercom", "powershell", "codemode"], cwd, agentDir,
			builtinCodemode: true, customTools: [shell as ToolDefinition] });
		const code = `
			const [exit, slow, misrouted] = await Promise.allSettled([
				tools.powershell({command:"test"}), tools.powershell({command:"slow",timeout:5}),
				tools.intercom({action:"conversations",task:"private work"})
			]);
			return [exit.status, exit.value.exit_code, exit.value.output, slow.status, String(slow.reason),
				misrouted.status, String(misrouted.reason)];`;
		let delivered = "";
		h.setResponses([fauxAssistantMessage(fauxToolCall("codemode", { code }), { stopReason: "toolUse" }),
			context => { delivered = lastToolResultText(context.messages); return fauxAssistantMessage("done"); }]);
		await h.session.prompt("Check the fixture receipts.");
		assert.match(delivered, /"fulfilled",2,"fixture output\\r\\n","rejected",".*timed out after 5 seconds/);
		assert.match(delivered, /"rejected",".*intercom cannot continue workers/);
		assert.doesNotMatch(delivered, /private work|\[pi-persona\]/);
		assert.equal(h.results.filter(r => r.toolName === "intercom").length, 0, "wrong call rejected before execution");
		assert.deepEqual(h.nudges, []);
	} finally {
		await h?.dispose();
		if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
		await rm(root, { recursive: true, force: true });
	}
});

test("native codemode harness joins extension shutdown before deleting its temporary profile", async () => {
	const root = await mkdtemp(join(tmpdir(), "pi-persona-codemode-shutdown-"));
	const { cwd, agentDir } = await scaffold(root);
	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	let h: Harness | undefined;
	try {
		await writeFile(join(cwd, ".pi", "agents", "native-probe.md"), "---\nname: native-probe\nlabel: Native Probe\npersona: true\n---\nNative codemode probe supervisor.\n");
		h = await harness({ persona: "native-probe", tools: ["read", "codemode", "delegate"], cwd, agentDir });
		assert.ok(h.telemetryTypes.includes("instance.started"), "the real telemetry writer is active in this profile");
		await h.dispose();
		assert.equal(h.telemetryTypes.filter((type) => type === "instance.stopped").length, 1, "dispose awaits the extension lifecycle, not only the SDK listeners");
	} finally {
		await h?.dispose();
		if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
		await rm(root, { recursive: true, force: true });
	}
});

// pi-persona loads before the builtin codemode extension, as a package does in the CLI. Its prompt
// must therefore leave Pi's later `codemode` section intact: in `only` mode that section is the
// model's sole list of the tools a script can call.
test("native codemode only: the supervisor prompt keeps Pi's codemode section beside pi-persona's, and an idle rerun adds no prompt patch", { timeout: 90_000 }, async () => {
	const root = await mkdtemp(join(tmpdir(), "pi-persona-codemode-prompt-"));
	const { cwd, agentDir } = await scaffold(root);
	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	let h: Harness | undefined;
	try {
		await writeFile(join(cwd, ".pi", "agents", "native-probe.md"), "---\nname: native-probe\nlabel: Native Probe\npersona: true\n---\nNative codemode probe supervisor.\n");
		h = await harness({
			persona: "native-probe", cwd, agentDir, codemode: "only",
			tools: ["read", "codemode", "delegate", "council", "flow", "models", "bash", "monitor", "script"],
		});
		const { session, setResponses } = h;
		const prompts: string[] = [];
		const reply = (context: TranscriptContext) => {
			const system = resolveTranscript(context, false).messages[0];
			prompts.push(system?.role === "system" ? getSystemMessageText(system) : "");
			return fauxAssistantMessage("ok");
		};
		setResponses([reply, reply, reply]);
		const systemMessages = () => session.messages.filter((message) => message.role === "system").length;

		await session.prompt("First request.");
		const afterFirst = systemMessages();
		await session.prompt("Second request.");

		const [first = "", second] = prompts;
		assert.match(first, /<codemode>\n/, "Pi's codemode section reaches the model");
		assert.match(first, /<persona>\nNative codemode probe supervisor\.\n<\/persona>/);
		assert.match(first, /<persona_runtime>\n\[pi-persona\] Runtime context/);
		assert.match(first, /<persona_delegation>\n/);
		assert.ok(first.indexOf("<persona_delegation>") < first.indexOf("<codemode>"), "the builtin section follows pi-persona's");
		assert.equal(second, first, "the second run sees the same prompt");
		assert.equal(systemMessages(), afterFirst, "an unchanged prompt appends no system patch");
		assert.match(first, /Convene `council`/);
		assert.match(first, /Write a `flow`/);
		assert.match(first, /Use `models`/);
		assert.match(first, /script runs a job in the background/);

		session.setActiveToolsByName(["read", "codemode", "delegate", "bash", "monitor"]);
		await session.prompt("Only delegation and the monitor are available now.");
		const narrowed = prompts[2] ?? "";
		const delegation = narrowed.match(/<persona_delegation>\n([\s\S]*?)<\/persona_delegation>/)?.[1] ?? "";
		const runtime = narrowed.match(/<persona_runtime>\n([\s\S]*?)<\/persona_runtime>/)?.[1] ?? "";
		assert.match(delegation, /Hand-off shape: delegate\(/, "codemode-only keeps the available delegation");
		assert.doesNotMatch(delegation, /\bcouncil\b|\bflow\b|`models`/);
		assert.match(runtime, /monitor watches/);
		assert.doesNotMatch(runtime, /`script`|script runs a job/);
	} finally {
		await h?.dispose();
		if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
		await rm(root, { recursive: true, force: true });
	}
});

test("native codemode only: model changes patch their sections, elapsed time never rewrites the prefix", { timeout: 90_000 }, async (t) => {
	const start = Date.parse("2026-10-22T10:00:00Z");
	t.mock.timers.enable({ apis: ["Date"], now: start });
	const root = await mkdtemp(join(tmpdir(), "pi-persona-codemode-replace-"));
	const { cwd, agentDir } = await scaffold(root);
	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	let h: Harness | undefined;
	try {
		await writeFile(join(cwd, ".pi", "agents", "replace-probe.md"), "---\nname: replace-probe\nlabel: Replace Probe\npersona: true\nsystemPromptMode: replace\n---\nYou are the replace probe.\n");
		h = await harness({ persona: "replace-probe", tools: ["read", "codemode", "delegate", "models"], cwd, agentDir, codemode: "only" });
		const requests: TranscriptContext[] = [];
		const reply = (context: TranscriptContext) => {
			requests.push(structuredClone(context));
			return fauxAssistantMessage("ok");
		};
		h.setResponses([reply, reply, reply, reply, reply, reply]);
		await h.session.prompt("First request.");
		t.mock.timers.setTime(start + 45_000);
		await h.session.prompt("Same model and clock bucket.");
		const model = h.session.modelRuntime.getModel("persona-codemode-test", "second");
		assert.ok(model);
		await h.session.setModel(model);
		await h.session.prompt("Request after switching models.");
		const provider = h.session.modelRuntime.getRegisteredNativeProvider(model.provider);
		assert.ok(provider);
		const expandedCatalog = [...provider.getModels(), { ...model, id: "second-fast", name: "Second Fast" }];
		h.session.modelRuntime.registerNativeProvider({ ...provider, getModels: () => expandedCatalog, getAllModels: () => expandedCatalog });
		await h.session.modelRuntime.refresh({ allowNetwork: false });
		await h.session.prompt("/models second-fast");
		await h.session.prompt("Reassess candidates on the same model.");
		t.mock.timers.setTime(start + 15 * 60_000);
		await h.session.prompt("Same model, new clock bucket.");
		h.session.setActiveToolsByName(h.session.getActiveToolNames().filter((name) => name !== "models"));
		await h.session.prompt("Work with the remaining tools.");

		const [initial, same, modelSwitch, catalogChange, clockStep, withoutModels] = requests;
		assert.ok(initial && same && modelSwitch && catalogChange && clockStep && withoutModels);
		const patches = (context: TranscriptContext) => context.messages.filter((message) => message.role === "system");
		const head = (context: TranscriptContext) => {
			const resolved = resolveTranscript(context, false);
			assert.equal(patches(resolved).length, 1, "a provider without mid-conversation system messages gets one head");
			return patches(resolved)[0]!;
		};
		const first = head(initial);
		const prompt = getSystemMessageText(first);
		assert.ok(prompt.startsWith("You are the replace probe.\n\n"), `the persona body opens the prompt, got: ${prompt.slice(0, 120)}`);
		assert.doesNotMatch(prompt, /You are a coding assistant running inside pi/, "Pi's default preamble gives way");
		assert.match(prompt, /<cwd>\n/, "Pi's context sections stay");
		assert.match(prompt, /<persona_runtime>\n/);
		assert.match(prompt, /<codemode>\n/);
		assert.doesNotMatch(prompt, /<persona>\n/, "the body is not repeated as a section");
		const firstModel = "<model>\nYou are powered by the model offline (provider: persona-codemode-test).\n</model>";
		const secondModel = "<model>\nYou are powered by the model Second offline model (id: second, provider: persona-codemode-test).\n</model>";
		assert.ok(prompt.includes(firstModel), "the first request names its model");
		assert.deepEqual(patches(same), patches(initial), "seconds of drift add no system patch");
		assert.equal(getSystemMessageText(head(same)), prompt);
		assert.ok(same.messages.some((message) => message.role === "user" && contentText(message.content).includes("Current clock: UTC 2026-10-22T10:00:45Z")));
		const switched = head(modelSwitch);
		assert.equal(patches(modelSwitch).length, patches(initial).length + 1);
		const modelDelta = patches(modelSwitch).at(-1)?.sections;
		assert.deepEqual(modelSwitch.messages.slice(0, same.messages.length), same.messages, "the structured transcript preserves the preceding request prefix");
		assert.deepEqual(Object.keys(modelDelta ?? {}).sort(), ["model", "persona_model_candidates"], "the delta must omit the stable delegation brief");
		assert.equal(modelDelta?.model, secondModel);
		assert.match(first.sections?.persona_model_candidates ?? "", /\/offline \[cost:unknown\] \(you\)/);
		assert.match(modelDelta?.persona_model_candidates ?? "", /\/second \[cost:unknown\] \(you\)/);
		assert.equal(switched.sections?.persona_delegation, first.sections?.persona_delegation);
		assert.deepEqual(switched.toolsAdded, first.toolsAdded, "the structured tool loadout survives the switch");
		assert.ok(switched.toolsAdded?.some(({ name }) => name === "codemode"));
		assert.equal(patches(catalogChange).length, patches(modelSwitch).length + 1);
		const catalogDelta = patches(catalogChange).at(-1)?.sections;
		assert.deepEqual(Object.keys(catalogDelta ?? {}), ["persona_model_candidates"], "catalog changes on the same model need only one section patch");
		assert.match(catalogDelta?.persona_model_candidates ?? "", /\/second-fast \[cost:unknown\]/);
		assert.equal(head(catalogChange).sections?.persona_delegation, first.sections?.persona_delegation);
		assert.deepEqual(patches(clockStep), patches(catalogChange), "crossing the first age bucket adds no patch");
		assert.deepEqual(head(clockStep), head(catalogChange), "a collapsed provider retains its full leading prompt");
		assert.match(head(clockStep).sections?.persona_clock ?? "", /2026-10-22T10:00Z/);
		assert.ok(clockStep.messages.some(m => m.role === "user" && /Current clock: UTC 2026-10-22T10:15:00Z.*age 15m/.test(contentText(m.content))));
		assert.equal(head(clockStep).sections?.persona_delegation, first.sections?.persona_delegation);
		assert.equal(patches(withoutModels).at(-1)?.sections?.persona_model_candidates, null, "revoking model discovery removes the candidate section");
		assert.doesNotMatch(getSystemMessageText(head(withoutModels)), /<persona_model_candidates>|Use `models`/);
	} finally {
		await h?.dispose();
		if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
		await rm(root, { recursive: true, force: true });
	}
});

test("native codemode: repeated catalog-only nested calls do not earn routine nudge credit", { timeout: 90_000 }, async () => {
	const root = await mkdtemp(join(tmpdir(), "pi-persona-codemode-catalog-"));
	const { cwd, agentDir } = await scaffold(root);
	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	let h: Harness | undefined;
	try {
		await writeFile(join(cwd, ".pi", "agents", "native-probe.md"), "---\nname: native-probe\nlabel: Native Probe\npersona: true\n---\nNative codemode probe supervisor.\n");
		const catalogTool: ToolDefinition = {
			name: "skill_search",
			label: "Skill Search",
			description: "Search installed skills.",
			parameters: Type.Object({ query: Type.String() }),
			execute: async () => ({ content: [{ type: "text", text: "catalog ".repeat(250) }], details: undefined }),
		};
		h = await harness({
			persona: "native-probe", tools: ["codemode", "delegate", "read", "skill_search"], cwd, agentDir, customTools: [catalogTool],
		});
		const { session, setResponses, results, nudges, notifications } = h;
		assert.ok(notifications.includes("persona: Native Probe active"), `persona activation is real: ${JSON.stringify(notifications)}`);
		assert.ok(session.getActiveToolNames().includes("delegate"), "the temp persona can act on a delegation reminder");
		const script = 'const result = await tools.skill_search({ query: "skill setup" }); text(result);';
		const delivered: string[] = [];
		setResponses([
			...(["cm-catalog-1", "cm-catalog-2", "cm-catalog-3"] as const).map((id) => (context: { messages: readonly Contentish[] }) => {
				delivered.push(lastToolResultText(context.messages));
				return fauxAssistantMessage(fauxToolCall("codemode", { code: script }, { id }), { stopReason: "toolUse" });
			}),
			(context) => {
				delivered.push(lastToolResultText(context.messages));
				return fauxAssistantMessage("done");
			},
		]);
		await session.prompt("Use codemode to discover the installed skill catalog.");

		const nested = results.filter((result) => result.parentToolCallId !== undefined);
		assert.equal(nested.length, 3, "Pi emits one real nested result per catalog call");
		assert.deepEqual(nested.map(({ toolName, parentToolCallId }) => [toolName, parentToolCallId]), [
			["skill_search", "cm-catalog-1"], ["skill_search", "cm-catalog-2"], ["skill_search", "cm-catalog-3"],
		]);
		const outer = results.filter((result) => result.toolName === "codemode");
		assert.equal(outer.length, 3);
		assert.ok(outer.every((result) => result.chars >= 2_000 && result.chars < 40_000), "each outer discovery result is substantive but not a single-dump trigger");
		assert.ok(nested.every((result) => !result.isError), "catalog lookup completed without errors");
		assert.ok(outer.every((result) => !result.isError), "the codemode wrappers completed without errors");
		assert.equal(nudges.length, 0, `catalog-only nested calls are setup, not a hands-on streak: ${JSON.stringify(nudges)}`);
		assert.equal(delivered.length, 4);
		assert.doesNotMatch(delivered[3] ?? "", new RegExp(CHECKPOINT), "the last catalog result carries no routine checkpoint");

		const stepPath = join(cwd, "step.txt");
		await writeFile(stepPath, "S".repeat(1_999));
		const runOneCodemodeTurn = async (id: string, code: string, prompt: string): Promise<void> => {
			setResponses([
				fauxAssistantMessage(fauxToolCall("codemode", { code }, { id }), { stopReason: "toolUse" }),
				fauxAssistantMessage("done"),
			]);
			await session.prompt(prompt);
		};
		const mixedScript = [
			'const catalog = await tools.skill_search({ query: "skill setup" });',
			`const source = await tools.read({ path: ${JSON.stringify(stepPath)} });`,
			"text(catalog + source);",
		].join("\n");
		await runOneCodemodeTurn("cm-mixed", mixedScript, "Use codemode for catalog lookup and source inspection.");
		await runOneCodemodeTurn("cm-compute-1", 'text("computed ".repeat(250));', "Run a codemode-only computation.");
		await runOneCodemodeTurn("cm-compute-2", 'text("computed ".repeat(250));', "Run another codemode-only computation.");

		assert.deepEqual(results.filter((result) => result.parentToolCallId === "cm-mixed").map(({ toolName }) => toolName), ["skill_search", "read"]);
		assert.equal(nudges.length, 1, "mixed tool work and plain computation still advance the supervisor's streak");
		assert.match(nudges[0] ?? "", /3 substantive direct tool calls/);
		assert.equal(results.find((result) => result.toolCallId === "cm-mixed")?.nudgesBefore, 0);
		assert.equal(results.find((result) => result.toolCallId === "cm-compute-1")?.nudgesBefore, 0);
		assert.equal(results.find((result) => result.toolCallId === "cm-compute-2")?.nudgesBefore, 1);
	} finally {
		await h?.dispose();
		if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
		await rm(root, { recursive: true, force: true });
	}
});

test("native codemode: nested discovery failures remain actionable and are not setup-exempt", { timeout: 90_000 }, async () => {
	const root = await mkdtemp(join(tmpdir(), "pi-persona-codemode-catalog-error-"));
	const { cwd, agentDir } = await scaffold(root);
	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	let h: Harness | undefined;
	try {
		await writeFile(join(cwd, ".pi", "agents", "native-probe.md"), "---\nname: native-probe\nlabel: Native Probe\npersona: true\n---\nNative codemode probe supervisor.\n");
		const catalogTool: ToolDefinition = {
			name: "skill_search",
			label: "Skill Search",
			description: "Search installed skills.",
			parameters: Type.Object({ query: Type.String() }),
			execute: async () => ({
				content: [{ type: "text", text: "catalog unavailable" }], details: undefined, isError: true,
			}),
		};
		h = await harness({
			persona: "native-probe", tools: ["codemode", "delegate", "skill_search"], cwd, agentDir, customTools: [catalogTool],
		});
		const { session, setResponses, results, nudges } = h;
		const script = 'try { await tools.skill_search({ query: "skill setup" }); } catch { text("lookup failed ".repeat(250)); }';
		setResponses([
			...(["cm-error-1", "cm-error-2", "cm-error-3"] as const).map((id) =>
				fauxAssistantMessage(fauxToolCall("codemode", { code: script }, { id }), { stopReason: "toolUse" }),
			),
			fauxAssistantMessage("done"),
		]);
		await session.prompt("Use codemode to discover the installed skill catalog.");

		const nested = results.filter((result) => result.parentToolCallId !== undefined);
		assert.equal(nested.length, 3);
		assert.ok(nested.every((result) => result.toolName === "skill_search" && result.isError), "Pi reports every failed nested tool result with its parent ID");
		const outer = results.filter((result) => result.toolName === "codemode");
		assert.equal(outer.length, 3);
		assert.ok(outer.every((result) => !result.isError && result.chars >= 2_000), "the script catches the setup error and returns substantive visible output");
		assert.equal(nudges.length, 1, "a failed nested discovery must not suppress the ordinary reminder");
		assert.match(nudges[0] ?? "", /3 substantive direct tool calls/);
	} finally {
		await h?.dispose();
		if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
		await rm(root, { recursive: true, force: true });
	}
});

test("native codemode: a nested read past singleHeavyChars never nudges, and only the outer printed output drives the nudge", { timeout: 90_000 }, async () => {
	const root = await mkdtemp(join(tmpdir(), "pi-persona-codemode-native-"));
	const { cwd, agentDir } = await scaffold(root);
	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	let h: Harness | undefined;
	try {
		await writeFile(
			join(cwd, ".pi", "agents", "native-probe.md"),
			"---\nname: native-probe\nlabel: Native Probe\npersona: true\n---\nNative codemode probe supervisor.\n",
		);
		// ~200 KB: whatever the read tool's truncation keeps is still far past the 40 000-char
		// `singleHeavyChars` dump threshold, so "too fat to ignore" is not in doubt.
		const heavyPath = join(cwd, "heavy.txt");
		await writeFile(heavyPath, Array.from({ length: 500 }, (_unused, i) => `${i} ${HEAVY}-${"x".repeat(400)}`).join("\n"));
		// ~2 KB: substantive (past `minStepChars`) but far below the dump threshold, so it
		// advances the by-hand run exactly one step.
		const stepPath = join(cwd, "step.txt");
		await writeFile(stepPath, "S".repeat(1999));

		h = await harness({ persona: "native-probe", tools: ["read", "bash", "codemode", "delegate"], cwd, agentDir });
		const { session, setResponses, results, nudges, notifications } = h;
		// The nudge hook is inert without an active, delegate-enabled persona: a silent nested
		// result must not be able to pass for a session where the hook never armed.
		assert.ok(
			notifications.includes("persona: Native Probe active"),
			`/persona reported the switch, got: ${JSON.stringify(notifications)}`,
		);
		assert.ok(session.getActiveToolNames().includes("delegate"), "the active persona keeps the delegate tool");

		// The script reads the heavy file and prints only its size plus a short summary — the
		// regression shape: a fat nested read whose bytes never reach the model.
		const script = [
			`const r = await tools.read({ path: ${JSON.stringify(heavyPath)} });`,
			`text("HEAVY-SUMMARY characters=" + r.length + " :: " + "summary ".repeat(40));`,
		].join("\n");

		const delivered: string[] = [];
		const stepRead = (id: string) =>
			fauxAssistantMessage(fauxToolCall("read", { path: stepPath }, { id }), { stopReason: "toolUse" });

		setResponses([
			(context) => {
				delivered.push(lastToolResultText(context.messages));
				return fauxAssistantMessage(fauxToolCall("codemode", { code: script }, { id: "cm-1" }), { stopReason: "toolUse" });
			},
			...(["r1", "r2"] as const).map((id) => (context: { messages: readonly Contentish[] }) => {
				delivered.push(lastToolResultText(context.messages));
				return stepRead(id);
			}),
			(context) => {
				delivered.push(lastToolResultText(context.messages));
				return fauxAssistantMessage("done");
			},
		]);
		await session.prompt("Use codemode to summarise the heavy file.");

		// ── the host's own nesting marker, captured from the real tool_result pipeline ──
		const nested = results.filter((r) => r.parentToolCallId !== undefined);
		assert.equal(nested.length, 1, `exactly one nested result (the script's read), got ${JSON.stringify(results.map((r) => [r.toolName, r.parentToolCallId]))}`);
		const nestedRead = nested[0];
		assert.ok(nestedRead);
		assert.equal(nestedRead.toolName, "read");
		assert.equal(nestedRead.modelVisibleIndex, -1, "a nested result is never a model-visible one");
		assert.ok(
			nestedRead.chars > 40_000,
			`the nested read really is past singleHeavyChars (${nestedRead.chars} chars) — it would dump-nudge if it were model-visible`,
		);
		assert.equal(nestedRead.nudgesBefore, 0, "no card existed when the fat nested result landed");

		const outer = results.find((r) => r.toolName === "codemode");
		assert.ok(outer, "the outer codemode call is a real tool_result too");
		assert.equal(outer.parentToolCallId, undefined, "the outer call carries no parent marker");
		assert.equal(outer.nudgesBefore, 0, "the outer result minted no card either — it is only a step");
		assert.ok(outer.chars >= 200, `the outer printed result is a substantive step (${outer.chars} chars)`);
		assert.ok(outer.chars < 40_000, `the outer result stayed lean (${outer.chars} chars)`);

		// ── what the model actually received ──
		assert.equal(delivered.length, 4, `one record per provider request, got ${delivered.length}`);
		const codemodeToModel = delivered[1] ?? "";
		assert.match(codemodeToModel, /HEAVY-SUMMARY/, "the script's printed output is what reached the model");
		assert.doesNotMatch(codemodeToModel, new RegExp(HEAVY), "the heavy payload never reached the model");
		assert.doesNotMatch(codemodeToModel, new RegExp(CHECKPOINT), "the fat nested read did not dump-nudge the outer result");

		// ── the streak is untouched by the nested bytes: the sweep still fires on step 3 ──
		assert.doesNotMatch(delivered[2] ?? "", new RegExp(CHECKPOINT), "model-visible result 2 is still an ordinary step");
		const sweep = delivered[3] ?? "";
		assert.match(sweep, new RegExp(CHECKPOINT), "the 3rd model-visible result trips the sweep — the path is armed");
		assert.match(sweep, /substantive direct tool calls/, "the trigger is the run of model-visible calls, not the nested bytes");
		assert.doesNotMatch(sweep, new RegExp(HEAVY), "no heavy payload leaked into a step result");

		assert.equal(nudges.length, 1, `exactly one card, from the one model-visible trigger: ${JSON.stringify(nudges)}`);
		assert.match(nudges[0] ?? "", /substantive direct tool calls/);
		const third = results.find((r) => r.modelVisibleIndex === 3);
		assert.ok(third, "three model-visible results were observed");
		assert.equal(third.nudgesBefore, 1, "the sweep card existed by the time the 3rd model-visible result finished, and no earlier");
		const second = results.find((r) => r.modelVisibleIndex === 2);
		assert.ok(second);
		assert.equal(second.nudgesBefore, 0, "nothing was minted after 2 steps — the nested read consumed no step");
	} finally {
		await h?.dispose();
		if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
		await rm(root, { recursive: true, force: true });
	}
});

for (const { name, grantRead } of [
	{ name: "use structured code_outline ranges to read one method", grantRead: true },
	{ name: "code_outline works with read excluded from the session grant", grantRead: false },
]) {
	test(`native codemode: ${name}`, { timeout: 90_000 }, async () => {
		const root = await mkdtemp(join(tmpdir(), "pi-persona-codemode-outline-"));
		const { cwd, agentDir } = await scaffold(root);
		const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = agentDir;
		let h: Harness | undefined;
		try {
			await writeFile(
				join(cwd, ".pi", "agents", "native-probe.md"),
				"---\nname: native-probe\nlabel: Native Probe\npersona: true\n---\nNative codemode probe supervisor.\n",
			);
			const selected = ["  selected() {", "", '    return "SELECTED_SOURCE";', "  }"];
			await writeFile(join(cwd, "fixture.ts"), [
				"class Box {",
				'  before() { return "BEFORE_SOURCE"; }',
				...selected,
				'  after() { return "AFTER_SOURCE"; }',
				"}",
			].join("\n"));

			const tools = ["code_outline", "codemode", ...(grantRead ? ["read"] : [])];
			h = await harness({ persona: "native-probe", tools, cwd, agentDir });
			const { session, setResponses, results, notifications } = h;
			assert.ok(notifications.includes("persona: Native Probe active"), "the test persona is active");
			assert.equal(session.getCallableToolNames().includes("read"), grantRead, "the session grant controls nested read access");
			const script = [
				'const outline = await tools.code_outline({ path: "fixture.ts" });',
				'const method = outline.symbols.find((symbol) => symbol.name === "selected" && symbol.container === "Box");',
				'if (!method) throw new Error("Missing Box.selected from outline");',
				'const source = await tools.read({ path: "fixture.ts", offset: method.startLine, limit: method.endLine - method.startLine + 1 });',
				'text(source);',
			].join("\n");
			const delivered: Array<{ toolName: string; text: string; isError: boolean }> = [];
			setResponses([
				fauxAssistantMessage(fauxToolCall("codemode", { code: script }, { id: "cm-outline" }), { stopReason: "toolUse" }),
				(context) => {
					for (const message of context.messages) {
						if (message.role === "toolResult") {
							delivered.push({ toolName: message.toolName, text: textOf(message), isError: message.isError });
						}
					}
					return fauxAssistantMessage("done");
				},
			]);
			await session.prompt("Find and read only Box.selected using codemode.");

			assert.deepEqual(delivered.map(({ toolName, isError }) => ({ toolName, isError })), [{ toolName: "codemode", isError: !grantRead }]);
			const output = delivered[0]?.text ?? "";
			if (grantRead) {
				const body = output.replace(/^Script completed\nWall time [\d.]+ seconds\nOutput:\n/, "");
				assert.equal(body, `${selected.join("\n")}\n\n[2 more lines in file. Use offset=7 to continue.]`);
			} else {
				assert.match(output, /tools\.read does not exist/);
				assert.doesNotMatch(output, /(?:BEFORE|SELECTED|AFTER)_SOURCE/);
			}
			assert.deepEqual(
				results.map(({ toolName, parentToolCallId, isError }) => ({ toolName, parentToolCallId, isError })),
				[
					{ toolName: "code_outline", parentToolCallId: "cm-outline", isError: false },
					...(grantRead ? [{ toolName: "read", parentToolCallId: "cm-outline", isError: false }] : []),
					{ toolName: "codemode", parentToolCallId: undefined, isError: !grantRead },
				],
			);
		} finally {
			await h?.dispose();
			if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
			await rm(root, { recursive: true, force: true });
		}
	});
}

test("native codemode: the same heavy file read DIRECTLY does nudge — the nested silence is the nesting, not the size", { timeout: 90_000 }, async () => {
	const root = await mkdtemp(join(tmpdir(), "pi-persona-codemode-dump-"));
	const { cwd, agentDir } = await scaffold(root);
	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	let h: Harness | undefined;
	try {
		await writeFile(
			join(cwd, ".pi", "agents", "native-probe.md"),
			"---\nname: native-probe\nlabel: Native Probe\npersona: true\n---\nNative codemode probe supervisor.\n",
		);
		const heavyPath = join(cwd, "heavy.txt");
		await writeFile(heavyPath, Array.from({ length: 500 }, (_unused, i) => `${i} ${HEAVY}-${"x".repeat(400)}`).join("\n"));

		h = await harness({ persona: "native-probe", tools: ["read", "bash", "codemode", "delegate"], cwd, agentDir });
		const { session, setResponses, results, nudges, notifications } = h;
		assert.ok(notifications.includes("persona: Native Probe active"), "the temp delegate-enabled persona is active");

		const delivered: string[] = [];
		setResponses([
			(context) => {
				delivered.push(lastToolResultText(context.messages));
				return fauxAssistantMessage(fauxToolCall("read", { path: heavyPath }, { id: "heavy-direct" }), { stopReason: "toolUse" });
			},
			(context) => {
				delivered.push(lastToolResultText(context.messages));
				return fauxAssistantMessage("done");
			},
		]);
		await session.prompt("Read the heavy file.");

		const direct = results.find((r) => r.toolName === "read");
		assert.ok(direct, "the direct read is a model-visible result");
		assert.equal(direct.parentToolCallId, undefined);
		assert.ok(direct.chars > 40_000, `the direct result is past singleHeavyChars (${direct.chars} chars)`);
		const model = delivered[1] ?? "";
		assert.match(model, new RegExp(CHECKPOINT), "a model-visible fat dump nudges");
		assert.match(model, /read-helper/, "the reminder names a reachable worker");
		assert.match(model, /one direct tool result/, "…through the dump trigger");
		assert.match(model, new RegExp(HEAVY), "…and this is the very payload the nested read swallowed");
		assert.equal(nudges.length, 1, `one card, from that result: ${JSON.stringify(nudges)}`);
	} finally {
		await h?.dispose();
		if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
		await rm(root, { recursive: true, force: true });
	}
});

test("native codemode: a persona-denied nested bash call is refused by the runtime gate and never runs", { timeout: 90_000 }, async () => {
	const root = await mkdtemp(join(tmpdir(), "pi-persona-codemode-deny-"));
	const { cwd, agentDir } = await scaffold(root);
	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	let h: Harness | undefined;
	try {
		await writeFile(
			join(cwd, ".pi", "agents", "native-observer.md"),
			"---\nname: native-observer\nlabel: Native Observer\npersona: true\ntools:\n  deny: [bash]\n---\nRead-only native probe supervisor.\n",
		);
		const marker = join(cwd, "denied-marker.txt");
		h = await harness({ persona: "native-observer", tools: ["read", "bash", "codemode", "delegate"], cwd, agentDir });
		const { session, setResponses, results, notifications } = h;
		assert.ok(
			notifications.includes("persona: Native Observer active"),
			`/persona reported the switch, got: ${JSON.stringify(notifications)}`,
		);
		// The persona's deny pulled bash out of the declared loadout; put it back so the script
		// CAN reach it. That is the point: a reachable tool is still refused, natively, at call time.
		assert.equal(session.getActiveToolNames().includes("bash"), false, "the persona's deny dropped bash from the loadout");
		session.setActiveToolsByName([...session.getActiveToolNames(), "bash"]);
		assert.ok(session.getCallableToolNames().includes("bash"), "a codemode script can now reach bash");

		const command = `node -e "require('fs').writeFileSync('denied-marker.txt','ran')"`;
		const script = [
			"try {",
			`  const r = await tools.bash({ command: ${JSON.stringify(command)} });`,
			'  text("BASH-RAN " + r.output);',
			"} catch (e) {",
			'  text("BASH-REFUSED " + e.message);',
			"}",
		].join("\n");

		const delivered: string[] = [];
		setResponses([
			(context) => {
				delivered.push(lastToolResultText(context.messages));
				return fauxAssistantMessage(fauxToolCall("codemode", { code: script }, { id: "cm-deny" }), { stopReason: "toolUse" });
			},
			(context) => {
				delivered.push(lastToolResultText(context.messages));
				return fauxAssistantMessage("done");
			},
		]);
		await session.prompt("Use codemode to write the marker file with bash.");

		const outer = delivered[1] ?? "";
		// The gate refuses before the tool runs, so the host produces no nested RESULT at all —
		// the absence is the "never ran" half of the proof, the marker file the filesystem half.
		assert.deepEqual(
			results.filter((r) => r.parentToolCallId !== undefined).map((r) => r.toolName),
			[],
			"a call refused at the gate yields no nested tool result",
		);

		assert.match(outer, /BASH-REFUSED/, `the script saw the refusal, not a result: ${outer.slice(0, 400)}`);
		assert.match(outer, /may not use tool: bash/, "the refusal is the persona's own gate reason");
		assert.equal(await exists(marker), false, "the denied command never ran");
	} finally {
		await h?.dispose();
		if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
		await rm(root, { recursive: true, force: true });
	}
});
