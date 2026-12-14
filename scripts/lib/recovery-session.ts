/** One isolated Pi fork. Tool dispatch is scripted. Only the pinned inference
 * turns (delegates and, for documents, the supervisor) are metered. */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { contentText, fauxAssistantMessage, fauxProvider, fauxToolCall, getSystemMessageText, type AssistantMessage, type Context } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, type SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import persona from "../../src/extension.ts";
import { fenceUntrusted } from "../../src/core/fence.ts";
import { MAX_TOKENS, PERSONA, settings, TIMEOUT_MS, type Selection } from "./eval-workspace.ts";
import { usageCost } from "./persona-evals.ts";
import { boundary, compactOnce, correction, handoffExtension, obsolete, observeContext, type ContextArm } from "./recovery-context.ts";
import type { Change, Policy } from "./recovery-documents.ts";

export type Phase = "capture" | "refresh" | "deny-read" | "deny-delegate" | Policy;
type Step = "compact" | "red" | "blue" | "plan" | "synthesis" | "review";
export interface Call {
	step: Step;
	role: "worker" | "supervisor";
	tokens: number | null;
	estimatedUsd: number | null;
	elapsedMs?: number;
	cacheRead?: number | null;
	context?: ReturnType<typeof observeContext>;
}
export type Workspace = { context?: ContextArm; change: Change; documents: boolean; cwd: string; agentDir: string; model: Selection | undefined; ref: string };
const offline = { provider: "locker-worker", id: "offline" };

export type Inference = (name: Step, task: string, canned: string) => Promise<string>;
type Work<T> = (sources: Record<"red" | "blue", string>, infer: Inference, interrupt: () => Promise<void>) => Promise<T>;

export async function pilotProfile(root: string, subject: string, model?: Selection) {
	const agentDir = join(root, "agent");
	process.env.PI_AGENT_DIR = process.env.PI_CODING_AGENT_DIR = agentDir;
	const agents = join(agentDir, "persona", "agents");
	await mkdir(agents, { recursive: true });
	await writeFile(join(agentDir, "settings.json"), JSON.stringify(settings));
	await writeFile(join(agents, `${PERSONA}.md`), `---\nname: ${PERSONA}\npersona: true\n---\nInvestigate the ${subject} records.`);
	await writeFile(join(agents, "analyst.md"), "---\nname: analyst\ntools: []\n---\nUse only the supplied data. Return exactly the requested format.");
	const pin = model ?? offline;
	return { agentDir, model, ref: `${pin.provider}/${pin.id}` };
}

interface Actions {
	note(text: string): Promise<void>;
	read(path: string): Promise<string | undefined>;
	infer: Inference;
	interrupt(): Promise<void>;
}

interface PilotSession extends Omit<Workspace, "change"> {
	phase: string;
	maxCalls: number;
	denied?: "read" | "delegate" | undefined;
	deniedPath?: string;
	project?: Parameters<typeof handoffExtension>[1];
	inspect?: (context: Context, task: string) => void;
}

export async function runPhase<T>(workspace: Workspace, manager: SessionManager, phase: Phase, calls: Call[], work: Work<T>) {
	const { context: arm } = workspace;
	const denied = phase === "deny-read" ? "read" : phase === "deny-delegate" ? "delegate" : undefined;
	const trialLimit = arm ? 3 + Number(arm === "native") : workspace.documents ? 5 : phase === "selective" ? 3 : 4;
	const maxCalls = denied ? 0 : phase === "capture" || phase === "refresh" ? 2 : trialLimit;
	return runSession({ ...workspace, phase, maxCalls, denied }, manager, calls, async ({ note, read, infer, interrupt }) => {
		if (arm && phase === "capture") {
			await note(obsolete);
			await note(correction);
		}
		const red = await read("red"), blue = await read("blue");
		assert.ok(red && blue, "incomplete source pair");
		if (arm && phase !== "capture" && phase !== "refresh") {
			// One closed suffix avoids dividing a user turn into two summary calls.
			await note(boundary);
			if (arm === "native") await infer("compact", correction, "The active instruction is: " + correction);
		}
		return work({ red, blue }, infer, interrupt);
	});
}

export async function runSession<T>(workspace: PilotSession, manager: SessionManager, calls: Call[], work: (actions: Actions) => Promise<T>) {
	const { cwd, agentDir, model, ref, context: arm, denied, phase, maxCalls } = workspace;
	const pin = model ?? offline;
	const runtime = await ModelRuntime.create({ authPath: model?.authPath ?? join(agentDir, "auth.json"),
		modelsPath: null, modelsStorePath: join(agentDir, "models.json"), refreshOnCreate: false, allowModelNetwork: false });
	try {
		const main = fauxProvider({ provider: "locker-controller", models: [{ id: "local" }] });
		const local = fauxProvider({ provider: offline.provider, models: [{ id: offline.id }] });
		for (const fixture of model ? [main] : [main, local]) {
			runtime.registerNativeProvider(fixture.provider);
			await runtime.setRuntimeApiKey(fixture.provider.id, "local-placeholder");
		}
		const selected = runtime.getPhysicalModel(pin.provider, pin.id);
		assert.ok(selected && pin.provider !== "locker-controller" && (!selected.type || selected.type === "chat"),
			`No bundled physical chat model ${ref}`);
		// Delegate resolves pins against the synchronous registry. With refreshOnCreate
		// disabled, only a full availability pass populates its credential-filtered snapshot.
		if (model && maxCalls > 0) {
			const available = await runtime.getAvailable(undefined, { signal: AbortSignal.timeout(TIMEOUT_MS) });
			assert.ok(available.some(m => m.provider === pin.provider && m.id === pin.id), `${ref} unavailable for delegation`);
		}
		type Attempt = { call: Call; task: string; response?: Promise<AssistantMessage> };
		let active: Attempt | undefined;
		const stream = runtime.streamSimple.bind(runtime);
		runtime.streamSimple = (m, context, opts) => {
			if (m.provider === "locker-controller") return stream(m, context, opts);
			assert.ok(active && !active.response && calls.length < maxCalls, "unexpected model dispatch");
			assert.equal(`${m.provider}/${m.id}`, ref, "model pin changed");
			assert.ok(!context.tools?.length, "inference received tools");
			if (active.call.role === "worker") {
				assert.ok(context.messages.every(msg => msg.role !== "system" || !msg.toolsAdded?.length), "worker received tools");
			} else assert.deepEqual(session.getActiveToolNames(), []);
			if (arm && active.call.role === "supervisor" && active.call.step !== "compact") {
				active.call.context = observeContext(arm, context.messages, active.task);
			}
			const task = active.task;
			if (active.call.role === "supervisor") workspace.inspect?.(context, task);
			assert.ok(context.messages.some(msg => msg.role === "user" && contentText(msg.content).includes(task)), "missing task at model boundary");
			assert.ok(context.messages.every(msg => msg.role !== "system" || !/<project_instructions |<available_skills>/.test(getSystemMessageText(msg))),
				"unexpected ambient resources in the prompt");
			calls.push(active.call);
			const timeout = AbortSignal.timeout(TIMEOUT_MS);
			const events = stream(m, context, { ...opts, cacheRetention: "none", deferred: false,
				maxTokens: Math.min(active.call.step === "compact" ? 2048 : MAX_TOKENS, m.maxTokens), signal: opts?.signal ? AbortSignal.any([opts.signal, timeout]) : timeout });
			active.response = events.result();
			return events;
		};
		const pinModel = selected;
		const settingsManager = SettingsManager.inMemory(arm
			? { ...settings, compaction: { enabled: false, keepRecentTokens: 32 } } : settings);
		const extensions = [persona];
		if (arm === "handoff" || workspace.project) extensions.push(handoffExtension(() =>
			active?.call.role === "supervisor" ? active.task : undefined, workspace.project));
		const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager, extensionFactories: extensions,
			noExtensions: true, noContextFiles: true, noSkills: true, noThemes: true, noPromptTemplates: true });
		await loader.reload();
		assert.deepEqual(loader.getExtensions().errors, []);
		const { session } = await createAgentSession({ cwd, agentDir, model: main.models[0]!, modelRuntime: runtime,
			sessionManager: manager, resourceLoader: loader, settingsManager, tools: ["read", "delegate"],
			excludeTools: denied ? [denied] : [] });
		const errors: string[] = [];
		async function execute() {
			await session.bindExtensions({ onError: ({ error }) => errors.push(error) });
			assert.deepEqual(errors, []);
			for (const name of ["read", "delegate"]) assert.equal(session.getActiveToolNames().includes(name), name !== denied);
			let step = 0;
			async function invoke(tool: string, args: Parameters<typeof fauxToolCall>[1]) {
				const id = `${phase}-${++step}`;
				main.setResponses([fauxAssistantMessage(fauxToolCall(tool, args, { id }), { stopReason: "toolUse" }), fauxAssistantMessage("Done")]);
				await session.prompt(`Execute ${id}.`);
				const result = session.messages.findLast(msg => msg.role === "toolResult" && msg.toolCallId === id);
				assert.ok(result?.role === "toolResult", `missing ${tool} result`);
				assert.deepEqual(errors, []);
				const text = contentText(result.content);
				if (tool === "read" && !denied && result.isError && text.includes("ENOENT")) return undefined;
				assert.equal(result.isError, tool === denied, `${tool} returned an unexpected status in ${phase}`);
				return text.trim();
			}
			if (denied) {
				const refusal = await invoke(denied, denied === "read" ? { path: workspace.deniedPath ?? "blue" } : { agent: "analyst", task: "Do not run.", tools: [], model: ref });
				assert.ok(refusal?.includes(`Tool ${denied} not found`), "expected a host tool denial");
				assert.equal(calls.length, 0);
				return "denied" as const;
			}
			async function note(text: string) {
				main.setResponses([fauxAssistantMessage("Noted.")]);
				await session.prompt(text, { expandPromptTemplates: false });
				assert.deepEqual(errors, []);
			}
			async function infer(name: Step, task: string, canned: string) {
				const supervisor = name === "compact" || (workspace.documents && (name === "plan" || name === "synthesis"));
				const start = performance.now();
				const call: Call = { step: name, role: supervisor ? "supervisor" : "worker", tokens: null, estimatedUsd: null, cacheRead: null };
				const attempt: Attempt = { call, task };
				active = attempt;
				if (!model) local.setResponses([fauxAssistantMessage(canned)]);
				try {
					let report: string | undefined;
					if (supervisor) {
						// Grant no tools to a paid turn; only the scripted dispatcher uses them.
						session.setActiveToolsByName([]);
						await session.setModel(pinModel);
						session.setThinkingLevel("off");
						if (name === "compact") {
							const tokens = await compactOnce(session, manager);
							assert.equal(tokens, (await attempt.response)?.usage.totalTokens, "unaccounted compaction usage");
						} else await session.prompt(task, { expandPromptTemplates: false });
						assert.deepEqual(errors, []);
						await session.setModel(main.models[0]!);
						session.setActiveToolsByName(["read", "delegate"]);
					} else {
						report = await invoke("delegate", { agent: "analyst", model: ref, tools: [], thinking: "off", task });
						assert.ok(report, "missing delegate report");
					}
					const msg = await attempt.response;
					assert.ok(msg && msg.stopReason === "stop" && msg.provider === pin.provider && msg.model === pin.id, "incomplete model response");
					const answer = contentText(msg.content).trim();
					if (report !== undefined) {
						// A settled blank review is malformed. Pi renders that body without a fence.
						const emptyReview = name === "review" && (!answer || answer === "(no output)");
						const delivered = emptyReview ? report.includes("\n(no output)") : answer && report.includes(fenceUntrusted(answer));
						assert.ok(delivered, "worker answer not delivered");
					}
					return answer;
				} finally {
					active = undefined;
					const msg = await attempt.response?.catch(() => undefined);
					call.elapsedMs = Math.round(performance.now() - start);
					if (model && msg) {
						call.cacheRead = msg.usage.cacheRead;
						call.tokens = msg.usage.totalTokens || null;
						call.estimatedUsd = usageCost(msg.usage);
					}
				}
			}
			async function interrupt() {
				// Interrupt the supervisor's next turn, not an already completed worker.
				let interrupted = false;
				let abort: Promise<void> | undefined;
				main.setResponses([(_, options) => {
					abort = session.abort();
					interrupted = options?.signal?.aborted === true;
					return fauxAssistantMessage("Unexpected completion");
				}]);
				await session.prompt("Synthesize the two findings.");
				await abort;
				const last = session.messages.at(-1);
				assert.ok(interrupted && last?.role === "assistant" && last.stopReason === "aborted", "Pi did not record an interrupted turn");
			}
			return work({ note, read: path => invoke("read", { path }), infer, interrupt });
		}
		let result;
		try { result = await execute(); }
		finally {
			try { await session.abort(); }
			finally {
				try { await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }); }
				finally { session.dispose(); }
			}
		}
		// Pi reports shutdown handler failures through onError. Do not mask an earlier exception.
		assert.deepEqual(errors, []);
		return result;
	} finally { await runtime.settleCredentialWrites(); }
}
