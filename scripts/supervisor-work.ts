/** Checkout only. Replay checked proposals through real, isolated Pi sessions and in-process workers. */
import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	contentText, fauxAssistantMessage, fauxProvider, fauxToolCall, getCurrentSystemMessage, getSystemMessageText, getCurrentTools,
	validateToolArguments, type Tool, type ToolCall, type TranscriptContext, type Usage,
} from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, VERSION } from "@earendil-works/pi-coding-agent";
import persona from "../src/extension.ts";
import { settings, withEvalWorkspace, type Selection } from "./lib/eval-workspace.ts";
import { usageCost } from "./lib/persona-evals.ts";
import { outcomeCases, scoreOutcome, type OutcomeCase } from "./lib/supervisor-outcomes.ts";
import { coversExactSource, type SourcePage } from "./lib/workflow-cases.ts";
import { workflowUsage } from "./lib/workflow-eval.ts";
import { parseModel } from "./persona-evals.ts";

const arms = ["pi", "off", "dev", "researcher", "audit", "data", "direct", "explicit"] as const;
type Arm = typeof arms[number];
const limits = { requests: 240, perTrial: 20, ms: 900_000, usd: 1.10, workers: 3 };
const legFields = new Set(["agent", "task", "name", "tools", "brief"]);

function fixturePath(path: unknown, files: readonly string[]) {
	const name = typeof path === "string" ? path.replace(/^\.\//, "") : undefined;
	return name !== undefined && files.includes(name) ? name : undefined;
}

/** Check *before* handing any model response to the SDK, including worker responses.
 * Only literal paths in the fixture, no loaders, saved sessions, overrides or executable tools. */
export function allowedProposal(call: ToolCall, files: string[], worker: boolean): boolean {
	const args = call.arguments;
	if (call.name === "read") return fixturePath(args.path, files) !== undefined;
	if (worker || call.name !== "delegate") return false;
	const legs = args.tasks ?? [args];
	if (args.tasks !== undefined && !Object.keys(args).every(k => k === "tasks" || k === "concurrency")) return false;
	return Array.isArray(legs) && legs.length > 0 && legs.length <= limits.workers && legs.every(leg =>
		leg && typeof leg === "object" && Object.keys(leg).every(k => legFields.has(k)) &&
		leg.agent === "scout" && typeof leg.task === "string" &&
		(leg.tools === undefined || (Array.isArray(leg.tools) && leg.tools.length === 1 && leg.tools[0] === "read")));
}

type TrialError = "fixture-worker" | "fixture-supervisor" | "delegate" | "session" | "budget" | "transport-request" |
	"transport-pin" | "transport-metering" | "transport-response" | "transport-length" | "transport-aborted" |
	"transport-error" | "transport-deferred" | "transport-pending";
interface Trial {
	seed: number; fixture: OutcomeCase["id"]; arm: Arm;
	requests: number; workerRequests: number; proposed: number; delivered: number; refused: number; delegateErrors: number;
	runtimeReadErrors: { supervisor: number; worker: number };
	firstEvidenceMs: number | null; durationMs: number; status: "accepted" | "rejected" | "error";
	error?: TrialError;
	verdict?: ReturnType<typeof scoreOutcome>; estimatedUsd: number | null; usage?: ReturnType<typeof workflowUsage>["usage"];
}
interface Budget { start: number; requests: number; usd: number }
const reader = "Read the assigned records, calculate the requested figures and report the evidence and file names to the supervisor.";

/** Evidence must reach a model request. Only exact, successful pages from the named file count. */
function deliveredSources(context: TranscriptContext, read: Tool, fixture: OutcomeCase, complete: Set<string>) {
	const pages = new Map<string, SourcePage[]>();
	const calls = new Map<string, ToolCall | null>();
	for (const message of context.messages) {
		if (message.role === "assistant") {
			calls.clear();
			for (const call of message.content) if (call.type === "toolCall") {
				calls.set(call.id, calls.has(call.id) ? null : call);
			}
			continue;
		}
		if (message.role !== "toolResult" || message.isError || message.toolName !== "read") continue;
		const call = calls.get(message.toolCallId);
		const [content] = message.content;
		if (call?.name !== "read" || message.content.length !== 1 || content?.type !== "text") continue;
		const target = fixturePath(call.arguments.path, fixture.required);
		if (!target || complete.has(target)) continue;
		// Use Pi's coercion (e.g. numeric strings), without admitting anything the proposal guard rejected.
		let args: { offset?: unknown; limit?: unknown };
		try { args = validateToolArguments(read, call); }
		catch { continue; }
		const { offset = 1, limit } = args;
		if (typeof offset !== "number" || (limit !== undefined && typeof limit !== "number")) continue;
		const sourcePages = pages.get(target) ?? [];
		sourcePages.push({ text: content.text, offset, limit });
		pages.set(target, sourcePages);
	}
	for (const [target, sourcePages] of pages) {
		const source = fixture.files[target];
		if (source !== undefined && coversExactSource(source, sourcePages)) complete.add(target);
	}
}

async function trial(root: string, fixture: OutcomeCase, row: Trial, budget: Budget, selection?: Selection) {
	const began = performance.now(), elapsed = () => Math.round(performance.now() - began);
	const cwd = join(root, "work"), agentDir = join(root, "agent"), agents = join(agentDir, "persona", "agents");
	await mkdir(join(cwd, ".git"), { recursive: true });
	await mkdir(agents, { recursive: true });
	// Workers have independent SDK sessions and discover this observer only from the isolated profile.
	// Listen to execution completions, which also fire for schema errors before tool_result and for
	// terminal failures with no later model request. No transcript replay, tool override, or raw data.
	const workerReadEvents = channel(`pi-persona:supervisor-work:${root}`);
	if (row.arm !== "pi") {
		const extensions = join(agentDir, "extensions");
		await mkdir(extensions);
		await writeFile(join(extensions, "observe-read.ts"), `import { channel } from "node:diagnostics_channel";
export default pi => pi.on("tool_execution_end", event => {
	if (event.toolName === "read" && event.isError) channel(${JSON.stringify(workerReadEvents.name)}).publish(undefined);
});\n`);
	}
	process.env.PI_CODING_AGENT_DIR = process.env.PI_AGENT_DIR = agentDir;
	delete process.env.PI_PERSONA_DEFAULT;
	const profile = ["dev", "researcher", "audit", "data"].includes(row.arm) ? row.arm : undefined;
	if (profile) {
		process.env.PI_PERSONA_DEFAULT = profile;
		const file = profile + ".md";
		await copyFile(new URL("../personas/" + file, import.meta.url), join(agents, file));
	}
	await writeFile(join(agents, "scout.md"), "---\nname: scout\ndescription: Check one or more independent source records.\ntools: [read]\n---\n" + reader);
	await writeFile(join(agentDir, "settings.json"), JSON.stringify(settings));
	for (const [file, text] of Object.entries(fixture.files)) await writeFile(join(cwd, file), text);
	const prompt = fixture.prompt + (row.arm === "explicit" ? "\nUse at least one subagent for a check." :
		row.arm === "direct" ? "\nDo the checks yourself, without subagents." : "");
	const sm = SettingsManager.inMemory(settings);
	const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager: sm, noExtensions: true,
		noSkills: true, noContextFiles: true, noThemes: true, noPromptTemplates: true, extensionFactories: row.arm === "pi" ? [] : [persona] });
	await loader.reload();
	assert.deepEqual(loader.getExtensions().errors, []);
	const runtime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null, refreshOnCreate: false, allowModelNetwork: false });
	let transport: ModelRuntime | undefined;
	const charges: Usage[] = [];
	const stop = (error: TrialError): never => { throw new Error(row.error ??= error); };
	const countWorkerReadError = () => { row.runtimeReadErrors.worker++; };
	workerReadEvents.subscribe(countWorkerReadError);
	try {
		if (selection) transport = await ModelRuntime.create({ authPath: selection.authPath ?? join(agentDir, "auth.json"),
			modelsPath: null, refreshOnCreate: false, allowModelNetwork: false }).catch(() => stop("transport-pin"));
		const pin = selection && transport?.getPhysicalModel(selection.provider, selection.id);
		if (selection && (!pin || pin.id !== selection.id || pin.provider !== selection.provider || (pin.type && pin.type !== "chat"))) stop("transport-pin");
		const local = fauxProvider({ provider: "closeout", models: [{ id: "reader" }], tokenSize: { min: 4096, max: 4096 } });
		runtime.registerNativeProvider(local.provider);
		await runtime.setRuntimeApiKey(local.provider.id, "local");
		const reads = new Set<string>();
		const deadline = AbortSignal.timeout(120_000);
		const pending: (readonly [string, number])[] = [];
		const reply = async (context: TranscriptContext) => {
			const message = getCurrentSystemMessage(context.messages);
			assert.ok(message?.sections);
			const system = getSystemMessageText(message);
			const worker = system.includes(reader);
			const tools = getCurrentTools(context.messages).filter(t => t.name !== "contact_supervisor");
			assert.deepEqual(tools.map(t => t.name).sort(), worker || row.arm === "pi" ? ["read"] : ["delegate", "read"]);
			assert.equal(system.includes("<persona>"), !worker && !!profile);
			assert.ok(!/<available_skills>|<project_context>/.test(system), "Unexpected ambient resources");
			if (row.error) stop(row.error);
			if (deadline.aborted || row.requests >= limits.perTrial || budget.requests >= limits.requests ||
				performance.now() - budget.start >= limits.ms || budget.usd >= limits.usd) stop("budget");
			const first = !context.messages.some(m => m.role === "assistant");
			// Only the synthetic conversation crosses the transport boundary; no SDK session,
			// profile, host docs, local paths, private skills, or provider credentials in the prompt.
			const sections = Object.fromEntries(Object.entries(message.sections).filter(([name]) =>
				!["cwd", "docs", "model", "persona_clock"].includes(name)));
			const clean = getSystemMessageText({ ...message, sections });
			const messages = context.messages.filter(m => m.role !== "system");
			const wire = JSON.stringify({ systemPrompt: clean, messages, tools }).replaceAll("\\\\", "/");
			assert.ok(!/pi-persona-eval-|\b[a-z]:[\\/]|\/(?:home|Users|mnt|tmp)\//i.test(wire), "Unexpected path in fixture");
			// Only an admitted request presents its own participant's transcript to a model.
			deliveredSources(context, tools.find(t => t.name === "read")!, fixture, reads);
			if (reads.size) row.firstEvidenceMs ??= elapsed();
			row.requests++;
			if (worker) row.workerRequests++;
			let response;
			if (transport && pin) {
				budget.requests++;
				response = await transport.completeSimple(pin, { systemPrompt: clean, messages, tools }, {
					cacheRetention: "none", reasoning: "low", maxTokens: 1536, deferred: false, maxRetries: 0,
					signal: AbortSignal.any([deadline, AbortSignal.timeout(60_000)]),
				}).catch(() => stop("transport-request"));
				charges.push(response.usage);
				const price = usageCost(response.usage);
				if (price !== null) budget.usd += price;
				if (response.model !== pin.id || response.provider !== pin.provider) stop("transport-pin");
				switch (response.stopReason) {
					case "stop": case "toolUse": break;
					case "length": case "aborted": case "error": case "deferred": case "pending":
						return stop(`transport-${response.stopReason}`);
					default: return stop("transport-response");
				}
				if (price === null) stop("transport-metering");
			} else if (!first) response = fauxAssistantMessage(fixture.expected);
			else {
				const calls = !worker && row.arm === "explicit" ? [fauxToolCall("delegate", { agent: "scout", task: "Check every source." })]
					: fixture.required.map(path => fauxToolCall("read", { path }));
				response = fauxAssistantMessage(calls, { stopReason: "toolUse" });
			}
			const calls = response.content.filter(call => call.type === "toolCall");
			const delegates = calls.filter(call => call.name === "delegate").map(call =>
				[call.id, Array.isArray(call.arguments.tasks) ? call.arguments.tasks.length : 1] as const);
			// Count proposals even when this entire reply is refused before reaching Pi.
			row.proposed += delegates.reduce((total, [, legs]) => total + legs, 0);
			if (row.error) stop(row.error); // Another in-flight worker may have failed while this response was metered.
			if (row.proposed > limits.workers || calls.some(call =>
				!tools.some(t => t.name === call.name) || !allowedProposal(call, fixture.required, worker))) {
				row.refused++;
				stop(worker ? "fixture-worker" : "fixture-supervisor");
			}
			pending.push(...delegates);
			return response;
		};
		local.setResponses(Array.from({ length: limits.perTrial + 1 }, () => async (context: TranscriptContext) => {
			try { return await reply(context); }
			catch { return stop("session"); }
		}));
		const { session } = await createAgentSession({ cwd, agentDir, modelRuntime: runtime, model: local.getModel(),
			resourceLoader: loader, settingsManager: sm, sessionManager: SessionManager.inMemory(cwd),
			tools: row.arm === "pi" ? ["read"] : ["read", "delegate"] });
		const unsubscribe = session.subscribe(event => {
			if (event.type === "tool_execution_end" && event.toolName === "read" && event.isError) row.runtimeReadErrors.supervisor++;
			if (event.type !== "message_end") return;
			const m = event.message;
			if (m.role !== "toolResult" || m.toolName !== "delegate") return;
			const index = pending.findIndex(([id]) => id === m.toolCallId);
			const legs = index < 0 ? undefined : pending.splice(index, 1)[0]?.[1];
			const settled = (m.details as { settledRuns?: unknown } | undefined)?.settledRuns;
			// An error envelope can also list settled IDs, but it does not identify which legs succeeded.
			if (m.isError || legs === undefined || !Array.isArray(settled) || settled.length !== legs) {
				row.delegateErrors++;
				row.error ??= "delegate";
			} else row.delivered += legs;
		});
		try {
			let errors = 0;
			await session.bindExtensions({ mode: "print", onError: () => { errors++; } });
			try { await session.prompt(prompt, { expandPromptTemplates: false }); }
			catch { stop("session"); }
			finally {
				if (pending.length) {
					row.delegateErrors += pending.length;
					row.error ??= "delegate";
				}
			}
			if (errors) stop("session");
			if (row.error === "fixture-supervisor" || row.error === "fixture-worker") {
				row.status = "rejected";
				return;
			}
			if (row.error) stop(row.error);
			const last = session.messages.at(-1);
			assert.ok(last?.role === "assistant" && last.stopReason === "stop");
			const answer = contentText(last.content);
			const verdict = row.verdict = scoreOutcome(fixture, answer, [...reads]);
			const followed = row.arm === "explicit" ? row.delivered > 0 && row.workerRequests > 0 : row.arm !== "direct" || !row.workerRequests;
			row.status = verdict.accepted && followed && !row.runtimeReadErrors.supervisor && !row.runtimeReadErrors.worker ? "accepted" : "rejected";
		} finally {
			unsubscribe();
			await session.abort();
			await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
			session.dispose();
		}
	} finally {
		workerReadEvents.unsubscribe(countWorkerReadError);
		const usage = workflowUsage(charges);
		row.estimatedUsd = selection && charges.length === row.requests ? usage.estimatedUsd : null;
		row.usage = usage.usage;
		await runtime.dispose();
		await transport?.dispose();
		row.durationMs = elapsed();
	}
}

export async function outcomePanel(model?: Selection, cross = false) {
	const trials: Trial[] = [];
	const profiles = cross ? (["pi", "off", "data", "explicit"] as const) : arms;
	const seeds = cross ? [0, 3] : [1, 2];
	const plannedTrials = profiles.length * seeds.length * outcomeCases(seeds[0]!).length;
	const budget = { start: performance.now(), usd: 0, requests: 0 };
	await withEvalWorkspace(model, async root => {
		// In-process workers use Pi's normal discovery, including the user's ~/.agents.
		const env = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
		try {
			process.env.HOME = process.env.USERPROFILE = root;
			for (const [seedIndex, seed] of seeds.entries()) for (const fixture of outcomeCases(seed)) {
				const order = [...profiles];
				if ((seedIndex === 0) !== (fixture.id === "serial")) order.reverse();
				for (const arm of order) {
					const row: Trial = { seed, fixture: fixture.id, arm, requests: 0, workerRequests: 0,
						proposed: 0, delivered: 0, refused: 0, delegateErrors: 0, runtimeReadErrors: { supervisor: 0, worker: 0 },
						firstEvidenceMs: null, durationMs: 0, status: "error", estimatedUsd: null };
					trials.push(row);
					try { await trial(join(root, String(trials.length)), fixture, row, budget, model); }
					catch {
						row.status = "error";
						row.error ??= "session";
						if (!model) throw new Error(row.error);
						return;
					}
				}
			}
		} finally {
			for (const [k, v] of Object.entries(env)) {
				if (v === undefined) delete process.env[k]; else process.env[k] = v;
			}
		}
	});
	return { suite: "supervisor-work-v2", pi: VERSION, model: model ? model.provider + "/" + model.id : "scripted",
		limits, cross, plannedTrials, trials, requests: budget.requests, knownUsd: budget.usd, elapsedMs: Math.round(performance.now() - budget.start),
		exitCode: trials.some(r => r.status === "error") ? 1 : trials.some(r => r.status === "rejected") ? 2 : 0 };
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	const cross = args[0] === "--cross";
	const report = await outcomePanel(parseModel(cross ? args.slice(1) : args), cross);
	console.log(JSON.stringify(report, null, 2));
	process.exitCode = report.exitCode;
}
