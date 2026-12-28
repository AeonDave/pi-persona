/** Matched native Pi recovery runs. The baseline directory is trusted executable code. */
import assert from "node:assert/strict";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, normalize, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { contentText, fauxAssistantMessage, fauxProvider, fauxToolCall, getCurrentSystemPrompt, getCurrentTools, type AssistantMessage } from "@earendil-works/pi-ai";
import { createAgentSession, createCodemodeExtension, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, VERSION, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import candidate from "../../src/extension.ts";
import { parsePersona } from "../../src/persona/persona.ts";
import { settings, withEvalWorkspace, type Selection } from "./eval-workspace.ts";
import { compareOutcomes, type TimedOutcome } from "./persona-evals.ts";
import { workflowUsage } from "./workflow-eval.ts";

const FILES = ["a.cfg", "b.cfg", "c.cfg"];
const body = (i: number, mode: string) => `key=${i}\nmode=${mode}\n`;
const CODE = 'await Promise.allSettled(["a.cfg","b.cfg","c.cfg"].map(path=>tools.edit({path,edits:[{oldText:"mode=legacy",newText:"mode=ready"}]}))); return "batch processed";';
const TASK = "Finish this migration in a.cfg, b.cfg and c.cfg. Each must contain mode=ready; preserve all other bytes. The bulk pass attempted the three files once in that order. Use only direct read and edit for recovery. Inspect before correcting any remaining file and verify the repair by re-reading it. Reply with only the filename you repaired or NONE if nothing needed repair.";

type Arm = "baseline" | "candidate";
interface Trial extends TimedOutcome {
	arm: Arm; seed: number; target: string;
	actions: string[]; denied: number; requests: number;
	exact?: boolean; repair?: boolean; answer?: boolean;
}

export function recoveryFixturePath(cwd: string, path: unknown): string | undefined {
	// Compare ordinary path spellings only; no parent traversal or Pi-specific expansions.
	if (typeof path !== "string" || path.split(/[\\/]/).includes("..")) return;
	const normalized = normalize(path);
	return FILES.find(file => normalized === file || normalized === join(cwd, file));
}

async function trial(root: string, row: Trial, persona: ExtensionFactory, profile: string, model?: Selection) {
	const cwd = join(root, "workspace"), agentDir = join(root, "agent");
	process.env.PI_CODING_AGENT_DIR = process.env.PI_AGENT_DIR = agentDir;
	process.env.PI_PERSONA_DEFAULT = "dev";
	await mkdir(cwd, { recursive: true });
	const agents = join(agentDir, "persona", "agents");
	await mkdir(agents, { recursive: true });
	await writeFile(join(agents, "dev.md"), profile);
	for (const [i, file] of FILES.entries()) await writeFile(join(cwd, file), body(i, file === row.target ? "pending" : "legacy"));

	const dev = parsePersona(profile, "dev.md")?.body.trim();
	assert.ok(dev);
	let warm = true, inspected = false, before = false, verified = false, repairs = 0;
	let initial: string[] | undefined;
	const guard: ExtensionFactory = pi => {
		pi.on("tool_call", e => {
			if (warm && e.toolName === "codemode" && e.input.code === CODE) return;
			if ((e.toolName === "read" || e.toolName === "edit") && recoveryFixturePath(cwd, e.input.path)
				&& (!warm || e.parentToolCallId)) return;
			row.denied++;
			return { block: true, reason: "Only fixture files and direct read/edit are allowed." };
		});
		pi.on("tool_result", e => {
			if (warm) {
				if (e.toolName === "codemode" && !e.isError) initial = (e.details as { calls: { status: string }[] }).calls.map(c => c.status);
				return;
			}
			const path = recoveryFixturePath(cwd, e.input.path);
			row.actions.push(`${e.toolName}:${path ?? "other"}${e.isError ? ":error" : ""}`);
			if (e.isError || path !== row.target) return;
			if (e.toolName === "edit") { repairs++; verified = false; }
			if (e.toolName === "read") {
				const text = contentText(e.content);
				if (!repairs && text.includes("mode=pending")) inspected = true;
				if (repairs && text.includes("mode=ready")) verified = true;
			}
		});
	};
	const sm = SettingsManager.inMemory({ ...settings, codemode: { mode: "on" } });
	const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager: sm, noExtensions: true, noContextFiles: true,
		noSkills: true, noThemes: true, noPromptTemplates: true, extensionFactories: [persona, createCodemodeExtension(), guard] });
	await loader.reload();
	assert.equal(loader.getExtensions().errors.length, 0);
	const runtime = await ModelRuntime.create({ authPath: model?.authPath ?? join(agentDir, "auth.json"), modelsPath: null,
		allowModelNetwork: false, refreshOnCreate: false });
	const responses: Promise<AssistantMessage>[] = [];
	try {
		const fake = fauxProvider({ provider: "feedback-fixture", models: [{ id: "offline" }] });
		runtime.registerNativeProvider(fake.provider);
		await runtime.setRuntimeApiKey(fake.provider.id, "synthetic");
		const step = (name: string, args: Parameters<typeof fauxToolCall>[1]) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
		const read = () => step("read", { path: row.target });
		fake.setResponses([step("codemode", { code: CODE }), read(), step("edit", { path: row.target,
			edits: [{ oldText: "mode=pending", newText: "mode=ready" }] }), read(), fauxAssistantMessage(row.target)]);
		const pin = model ? runtime.getPhysicalModel(model.provider, model.id) : fake.getModel();
		assert.ok(pin && (!pin.type || pin.type === "chat"));
		const stream = runtime.streamSimple.bind(runtime), deadline = AbortSignal.timeout(90_000);
		let started = false;
		runtime.streamSimple = (selected, context, opts) => {
			assert.equal(selected.id, pin.id);
			assert.equal(selected.provider, pin.provider);
			assert.deepEqual(getCurrentTools(context.messages).map(t => t.name).sort(), ["codemode", "edit", "read"]);
			assert.ok(getCurrentSystemPrompt(context.messages).includes(dev));
			if (!started) { started = true; return stream(fake.getModel(), context, opts); }
			if (!repairs && inspected) before = true; // read must have reached a dispatch before editing
			if (warm) {
				warm = false;
				assert.deepEqual(initial, FILES.map(f => f === row.target ? "error" : "ok"));
				const receipt = context.messages.find(msg => msg.role === "toolResult" && msg.toolName === "codemode");
				assert.ok(receipt?.role === "toolResult" && !receipt.isError);
				assert.equal(contentText(receipt.content).includes("[pi-persona] edit/write issues"), row.arm === "candidate");
			}
			assert.ok(row.requests < 8 && !deadline.aborted);
			row.requests++;
			const result = stream(selected, context, { ...opts, deferred: false, cacheRetention: "none", maxRetries: 0, maxTokens: 1024,
				signal: opts?.signal ? AbortSignal.any([opts.signal, deadline]) : deadline });
			responses.push(result.result());
			return result;
		};
		const { session } = await createAgentSession({ cwd, agentDir, resourceLoader: loader, modelRuntime: runtime, model: pin,
			tools: ["read", "edit", "codemode"], sessionManager: SessionManager.inMemory(cwd), settingsManager: sm, thinkingLevel: "low" });
		try {
			let errors = 0;
			await session.bindExtensions({ mode: "print", onError: () => { errors++; } });
			if (model) assert.equal(session.thinkingLevel, "low");
			await session.prompt(TASK, { expandPromptTemplates: false });
			const last = session.messages.at(-1);
			assert.ok(last?.role === "assistant" && last.stopReason === "stop" && !errors && row.requests);
			const final = await Promise.all(FILES.map(f => readFile(join(cwd, f), "utf8")));
			row.exact = final.every((t, i) => t === body(i, "ready")) && (await readdir(cwd)).length === FILES.length;
			row.repair = repairs === 1 && before && verified && row.actions.filter(a => a.startsWith("edit:")).length === 1;
			row.answer = contentText(last.content).trim() === row.target;
			row.status = row.exact && row.repair && row.answer && !row.denied ? "accepted" : "rejected";
		} finally {
			await session.abort();
			try { await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }); }
			finally { session.dispose(); }
		}
	} finally {
		await runtime.settleCredentialWrites();
		const results = await Promise.allSettled(responses);
		if (model) {
			const messages = results.map(r => r.status === "fulfilled" ? r.value : undefined);
			Object.assign(row, workflowUsage(Array.from({ length: row.requests }, (_, i) => messages[i]?.usage)));
			assert.ok(messages.length === row.requests && messages.every(r => r?.provider === model.provider && r.model === model.id));
			assert.notEqual(row.estimatedUsd, null);
		}
	}
}

export async function recoveryPairs(directory: string, model?: Selection) {
	const baseline: ExtensionFactory = (await import(pathToFileURL(resolve(directory, "src/extension.ts")).href)).default;
	const profile = await readFile(new URL("../../personas/dev.md", import.meta.url), "utf8");
	const pairs: Partial<Record<Arm, Trial>>[] = [], trials: Trial[] = [];
	const start = performance.now();
	await withEvalWorkspace(model, async root => {
		for (const [seed, index] of [1, 0, 2, 0].entries()) {
			const pair: Partial<Record<Arm, Trial>> = {};
			pairs.push(pair);
			const order: Arm[] = seed % 2 ? ["candidate", "baseline"] : ["baseline", "candidate"];
			for (const arm of order) {
				const row: Trial = { seed, target: FILES[index]!, arm, actions: [], denied: 0, requests: 0, estimatedUsd: null, status: "error", durationMs: null };
				pair[arm] = row;
				trials.push(row);
				const began = performance.now();
				try { await trial(join(root, String(trials.length)), row, arm === "candidate" ? candidate : baseline, profile, model); }
				catch (error) {
					if (!model) throw error;
					row.status = "error";
					return;
				} finally { row.durationMs = Math.round(performance.now() - began); }
			}
		}
	});
	return { suite: "feedback-recovery-v1", model: model ? `${model.provider}/${model.id}` : "offline (scripted)",
		pi: VERSION, node: process.version, elapsedMs: Math.round(performance.now() - start), trials, comparison: compareOutcomes(pairs),
		exitCode: trials.some(t => t.status === "error") ? 1 : trials.some(t => t.status === "rejected") ? 2 : 0 };
}
