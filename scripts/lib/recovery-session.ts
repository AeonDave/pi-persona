/** One isolated Pi fork. Tool dispatch is scripted. Only the pinned delegate
 * inference turns are metered. */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { contentText, fauxAssistantMessage, fauxProvider, fauxToolCall, getSystemMessageText, type AssistantMessage } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, type SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import persona from "../../src/extension.ts";
import { fenceUntrusted } from "../../src/core/fence.ts";
import { MAX_TOKENS, PERSONA, settings, TIMEOUT_MS, type Selection } from "./eval-workspace.ts";
import { usageCost } from "./persona-evals.ts";

type Step = "review";
export interface Call {
	step: Step;
	role: "worker";
	tokens: number | null;
	estimatedUsd: number | null;
	elapsedMs?: number;
	cacheRead?: number | null;
}
const offline = { provider: "locker-worker", id: "offline" };

export function spend(calls: Call[]) {
	const total = (key: "estimatedUsd" | "tokens") => calls.reduce<number | null>((sum, c) =>
		sum === null || c[key] === null ? null : sum + c[key], 0);
	return { totalTokens: total("tokens"), estimatedUsd: total("estimatedUsd") };
}

/** A missing observation invalidates its total, not the measurements from earlier calls. */
export function failureUsage(calls: Call[]) {
	return {
		...spend(calls),
		knownTokens: calls.reduce((sum, c) => sum + (c.tokens ?? 0), 0),
		knownUsd: calls.reduce((sum, c) => sum + (c.estimatedUsd ?? 0), 0),
		missingTokens: calls.filter(c => c.tokens === null).length,
		missingPrices: calls.filter(c => c.estimatedUsd === null).length,
	};
}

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
	infer(name: Step, task: string, canned: string): Promise<string>;
}

interface PilotSession {
	cwd: string;
	agentDir: string;
	model: Selection | undefined;
	ref: string;
	phase: string;
	maxCalls: number;
	denied?: "delegate" | undefined;
}

export async function runSession<T>(workspace: PilotSession, manager: SessionManager, calls: Call[], work: (actions: Actions) => Promise<T>) {
	const { cwd, agentDir, model, ref, denied, phase, maxCalls } = workspace;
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
			assert.ok(context.messages.every(msg => msg.role !== "system" || !msg.toolsAdded?.length), "worker received tools");
			const task = active.task;
			assert.ok(context.messages.some(msg => msg.role === "user" && contentText(msg.content).includes(task)), "missing task at model boundary");
			assert.ok(context.messages.every(msg => msg.role !== "system" || !/<project_instructions |<available_skills>/.test(getSystemMessageText(msg))),
				"unexpected ambient resources in the prompt");
			calls.push(active.call);
			const timeout = AbortSignal.timeout(TIMEOUT_MS);
			const events = stream(m, context, { ...opts, cacheRetention: "none", deferred: false,
				maxTokens: Math.min(MAX_TOKENS, m.maxTokens), signal: opts?.signal ? AbortSignal.any([opts.signal, timeout]) : timeout });
			active.response = events.result();
			return events;
		};
		const settingsManager = SettingsManager.inMemory(settings);
		const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager, extensionFactories: [persona],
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
				assert.equal(result.isError, tool === denied, `${tool} returned an unexpected status in ${phase}`);
				return text.trim();
			}
			if (denied) {
				const refusal = await invoke(denied, { agent: "analyst", task: "Do not run.", tools: [], model: ref });
				assert.ok(refusal?.includes(`Tool ${denied} not found`), "expected a host tool denial");
				assert.equal(calls.length, 0);
				return "denied" as const;
			}
			async function infer(name: Step, task: string, canned: string) {
				const start = performance.now();
				const call: Call = { step: name, role: "worker", tokens: null, estimatedUsd: null, cacheRead: null };
				const attempt: Attempt = { call, task };
				active = attempt;
				if (!model) local.setResponses([fauxAssistantMessage(canned)]);
				try {
					const report = await invoke("delegate", { agent: "analyst", model: ref, tools: [], thinking: "off", task });
					assert.ok(report, "missing delegate report");
					const msg = await attempt.response;
					assert.ok(msg && msg.stopReason === "stop" && msg.provider === pin.provider && msg.model === pin.id, "incomplete model response");
					const answer = contentText(msg.content).trim();
					// A settled blank review is malformed. Pi renders that body without a fence.
					const emptyReview = !answer || answer === "(no output)";
					const delivered = emptyReview ? report.includes("\n(no output)") : answer && report.includes(fenceUntrusted(answer));
					assert.ok(delivered, "worker answer not delivered");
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
			return work({ infer });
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
