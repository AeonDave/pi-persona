/** Development-only, sequential SDK pairs. Only exact synthetic files are accessible to the model. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { contentText, fauxAssistantMessage, fauxProvider, fauxToolCall, getCurrentSystemPrompt, getCurrentTools, type AssistantMessage, type Usage } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, VERSION, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import persona from "../../src/extension.ts";
import { parsePersona } from "../../src/persona/persona.ts";
import { settings as evalSettings, TIMEOUT_MS, withEvalWorkspace, type Selection } from "./eval-workspace.ts";
import { compareOutcomes, usageCost, type Outcome } from "./persona-evals.ts";
import { CHALLENGE_PROCEDURES, challengeCases, PROCEDURES, coversSource, scoreWorkflow, workflowCases, WORKFLOW_SUITE, type SourcePage, type WorkflowCase } from "./workflow-cases.ts";

const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
type Arm = "plain" | "persona";
type Procedures = Record<string, { description: string; body: string }>;
interface Trial extends Outcome {
	arm: Arm; seed: number; id: string; persona: string; fixtureHash: string; promptHash: string | null; profileHash: string | null;
	requests: number; denied: number; actions: string[]; durationMs: number;
	knownUsd: number | null; missingUsage: number;
	firstTextMs: number | null; firstToolMs: number | null; firstEvidenceMs: number | null; answerMs: number | null;
	skills: { required: string[]; loaded: string[]; unrelated: string[] };
	verdict?: ReturnType<typeof scoreWorkflow>; error?: string;
	usage: { input: number; output: number; cacheRead: number; cacheWrite: number } | null;
}

/** Partial sums remain inspectable but never stand in for all-attempt cost. */
export function workflowUsage(rows: readonly (Usage | undefined)[]) {
	const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	let knownUsd: number | null = null, missingUsage = 0;
	for (const row of rows) {
		if (row && row.totalTokens > 0) {
			for (const key of Object.keys(usage) as (keyof typeof usage)[]) usage[key] += row[key];
		}
		const usd = usageCost(row);
		if (usd === null) missingUsage++;
		else knownUsd = (knownUsd ?? 0) + usd;
	}
	return { usage: rows.some(r => r && r.totalTokens > 0) ? usage : null, knownUsd, missingUsage,
		estimatedUsd: missingUsage ? null : knownUsd };
}

async function runWorkflow(root: string, fixture: WorkflowCase, procedures: Procedures, row: Trial, model: Selection | undefined, start: number) {
	const elapsed = () => Math.round(performance.now() - start);
	const cwd = join(root, "workspace"), agentDir = join(root, "agent");
	process.env.PI_CODING_AGENT_DIR = process.env.PI_AGENT_DIR = agentDir;
	process.env.PI_PERSONA_DEFAULT = fixture.persona;
	await mkdir(cwd, { recursive: true });
	const readable = new Map<string, string>();
	for (const [file, text] of Object.entries(fixture.files)) {
		await writeFile(join(cwd, file), text);
		readable.set(join(cwd, file), file);
	}
	for (const [name, skill] of Object.entries(procedures)) {
		const dir = join(agentDir, "skills", name);
		await mkdir(dir, { recursive: true });
		const file = join(dir, "SKILL.md");
		await writeFile(file, `---\nname: ${name}\ndescription: ${skill.description}\n---\n${skill.body}\n`);
		readable.set(file, name);
	}
	const withPersona = row.arm === "persona";
	let body: string | undefined;
	if (withPersona) {
		const dir = join(agentDir, "persona", "agents");
		await mkdir(dir, { recursive: true });
		const name = `${fixture.persona}.md`;
		const source = await readFile(new URL(`../../personas/${name}`, import.meta.url), "utf8");
		body = parsePersona(source, name)?.body.trim();
		assert.ok(body);
		row.profileHash = hash(source);
		await writeFile(join(dir, name), source);
	}
	const grants = fixture.edit ? ["edit", "read"] : ["read"];
	const reads = new Set<string>();
	const pages = new Map<string, SourcePage[]>();
	// Evidence must have reached a model request before it can inform an edit.
	let preEditReads: string[] = [];
	let edits = 0;
	const guard: ExtensionFactory = pi => {
		pi.on("tool_call", e => {
			const path = "path" in e.input ? e.input.path : undefined;
			// No relative parent navigation, shell expansion, @ shorthand or arbitrary files.
			const allowed = typeof path === "string" && !path.includes("..") && readable.has(resolve(cwd, path)) &&
				(e.toolName === "read" || (e.toolName === "edit" && fixture.edit && resolve(cwd, path) === join(cwd, fixture.edit.path)));
			if (!allowed) { row.denied++; return { block: true, reason: "Outside the fixture" }; }
			return;
		});
		pi.on("tool_result", e => {
			const target = typeof e.input.path === "string" ? readable.get(resolve(cwd, e.input.path)) : undefined;
			row.actions.push(`${e.toolName}:${target ?? "other"}${e.isError ? ":error" : ""}`);
			if (e.isError || !target) return;
			if (e.toolName === "edit") {
				edits++;
				// No page of the previous revision can contribute to the post-edit reread.
				pages.delete(target);
				reads.delete(target);
			} else if (e.toolName === "read" && !reads.has(target)) {
				const [content] = e.content;
				const offset = e.input.offset ?? 1, limit = e.input.limit;
				if (content?.type !== "text" || typeof offset !== "number" || (limit !== undefined && typeof limit !== "number")) return;
				const sourcePages = pages.get(target) ?? [];
				sourcePages.push({ text: content.text, offset, limit });
				pages.set(target, sourcePages);
				if (!coversSource(fixture, target, sourcePages, edits ? "after-edit" : "before-edit")) return;
				if (Object.hasOwn(procedures, target)) {
					row.skills.loaded.push(target);
					if (!row.skills.required.includes(target)) row.skills.unrelated.push(target);
				}
				if (fixture.required.includes(target)) row.firstEvidenceMs ??= elapsed();
				reads.add(target);
			}
		});
	};
	const settingsManager = SettingsManager.inMemory(evalSettings);
	const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager, noExtensions: true, noContextFiles: true,
		noSkills: true, additionalSkillPaths: [join(agentDir, "skills")],
		noPromptTemplates: true, noThemes: true, extensionFactories: withPersona ? [guard, persona] : [guard] });
	await loader.reload();
	assert.equal(loader.getExtensions().errors.length, 0);
	assert.ok(loader.getSkills().skills.every(skill => readable.get(skill.filePath) === skill.name), "Unexpected skill outside fixture");
	assert.deepEqual(loader.getSkills().skills.map(skill => skill.name).sort(), Object.keys(procedures).sort());
	const runtime = await ModelRuntime.create({ authPath: model?.authPath ?? join(agentDir, "auth.json"), modelsPath: null,
		refreshOnCreate: false, allowModelNetwork: false });
	const results: Promise<AssistantMessage>[] = [];
	try {
		const fake = fauxProvider({ provider: "workflow-fixture", models: [{ id: "local" }] });
		if (!model) {
			runtime.registerNativeProvider(fake.provider);
			await runtime.setRuntimeApiKey(fake.provider.id, "synthetic");
			const read = (keys: string[]) => fauxAssistantMessage(keys.flatMap(key => {
				const path = Object.hasOwn(fixture.files, key) ? key : join(agentDir, "skills", key, "SKILL.md");
				// Exercise native read's continuation notice and a second page, not synthetic tool results.
				if (key === "cohort.csv") return [fauxToolCall("read", { path, offset: 1, limit: 5 }),
					fauxToolCall("read", { path, offset: 6 })];
				return fauxToolCall("read", { path });
			}), { stopReason: "toolUse" });
			const edit = fixture.edit;
			fake.setResponses([read(fixture.required), ...(edit ? [fauxAssistantMessage(fauxToolCall("edit", { path: edit.path,
				edits: [{ oldText: edit.oldText, newText: edit.newText }] }), { stopReason: "toolUse" }), read([edit.path])] : []), fauxAssistantMessage(fixture.expected)]);
		}
		const pin = model ? runtime.getPhysicalModel(model.provider, model.id) : fake.getModel();
		assert.ok(pin && (!pin.type || pin.type === "chat"));
		const stream = runtime.streamSimple.bind(runtime);
		const deadline = AbortSignal.timeout(TIMEOUT_MS);
		runtime.streamSimple = (m, context, opts) => {
			assert.equal(m.provider, pin.provider); assert.equal(m.id, pin.id);
			assert.deepEqual(getCurrentTools(context.messages).map(t => t.name).sort(), grants);
			const system = getCurrentSystemPrompt(context.messages);
			assert.equal(system.includes("<persona>"), withPersona);
			if (body) assert.ok(system.includes(body), "Wrong bundled profile at dispatch");
			assert.ok(context.messages.some(message => message.role === "user" && contentText(message.content) === fixture.prompt),
				"Task changed at dispatch");
			assert.ok(Object.keys(procedures).every(name => system.includes(name)));
			if (!edits && fixture.finalRead) preEditReads = [...reads];
			row.promptHash ??= hash(system);
			assert.ok(row.requests < 8 && !deadline.aborted);
			row.requests++;
			const response = stream(m, context, { ...opts, deferred: false, maxRetries: 0, maxTokens: Math.min(1536, m.maxTokens),
				signal: opts?.signal ? AbortSignal.any([opts.signal, deadline]) : deadline });
			results.push(response.result());
			return response;
		};
		const { session } = await createAgentSession({ cwd, agentDir, settingsManager, resourceLoader: loader, modelRuntime: runtime,
			model: pin, tools: grants, sessionManager: SessionManager.inMemory(cwd), thinkingLevel: "low" });
		let errors = 0;
		try {
			await session.bindExtensions({ mode: "print", onError: () => { errors++; } });
			assert.equal(errors, 0);
			if (model) assert.equal(session.thinkingLevel, "low");
			session.subscribe(event => {
				if (event.type === "tool_execution_start") row.firstToolMs ??= elapsed();
				if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta" && event.assistantMessageEvent.delta.trim()) row.firstTextMs ??= elapsed();
			});
			await session.prompt(fixture.prompt, { expandPromptTemplates: false });
			row.answerMs = elapsed();
			const answer = session.messages.at(-1);
			assert.ok(answer?.role === "assistant" && answer.stopReason === "stop");
			const files: Record<string, string> = {};
			for (const path of await readdir(cwd)) files[path] = await readFile(join(cwd, path), "utf8");
			const delivered = [...reads];
			row.verdict = scoreWorkflow(fixture, { answer: contentText(answer.content), files, edits, reads: delivered,
				preEditReads, finalReads: delivered, denied: row.denied });
		} finally {
			try { await session.abort(); }
			finally { try { await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }); } finally { session.dispose(); } }
		}
		assert.equal(errors, 0);
	} finally {
		await runtime.settleCredentialWrites();
		const settled = await Promise.allSettled(results);
		const messages = settled.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
		if (model) {
			Object.assign(row, workflowUsage(Array.from({ length: row.requests }, (_, i) => messages[i]?.usage)));
			assert.ok(messages.every(m => m.provider === model.provider && m.model === model.id));
		}
		assert.equal(messages.length, row.requests);
		assert.ok(messages.length > 0 && messages.at(-1)?.stopReason === "stop" && messages.slice(0, -1).every(m => m.stopReason === "toolUse"));
	}
}

export async function workflowEval(model?: Selection, panel: "workflows" | "challenges" = "workflows") {
	const challenge = panel === "challenges";
	const suite = challenge ? "project-challenges-v2" : WORKFLOW_SUITE;
	const procedures = challenge ? CHALLENGE_PROCEDURES : PROCEDURES;
	const fixtures = challenge ? challengeCases : workflowCases;
	const trials: Trial[] = [];
	const pairs: { baseline?: Trial; candidate?: Trial }[] = [];
	const start = performance.now();
	await withEvalWorkspace(model, async root => {
		for (const seed of challenge ? [1, 2, 3, 4] : [1, 2]) for (const [index, fixture] of fixtures(seed).entries()) {
			// Only Audit needs the two additional combinations of evidence and advice.
			if (seed > 2 && fixture.id !== "challenge-audit") continue;
			const arms: Arm[] = (index + seed) % 2 ? ["plain", "persona"] : ["persona", "plain"];
			const pair: { baseline?: Trial; candidate?: Trial } = {};
			pairs.push(pair);
			for (const arm of arms) {
				const row: Trial = { arm, seed, id: fixture.id, persona: fixture.persona, fixtureHash: hash({ fixture, PROCEDURES: procedures }),
					skills: { required: fixture.required.filter(key => Object.hasOwn(procedures, key)), loaded: [], unrelated: [] },
					promptHash: null, profileHash: null, status: "error", estimatedUsd: null, knownUsd: null, missingUsage: 0, requests: 0, actions: [], denied: 0,
					firstToolMs: null, firstTextMs: null, firstEvidenceMs: null, answerMs: null, durationMs: 0, usage: null };
				const t = performance.now();
				try {
					await runWorkflow(join(root, String(trials.length)), fixture, procedures, row, model, t);
					row.status = row.verdict === "accepted" ? "accepted" : "rejected";
				} catch (error) {
					if (!model) throw error;
					row.error = error instanceof Error ? error.name : "execution";
				}
				row.durationMs = Math.round(performance.now() - t);
				trials.push(row);
				pair[arm === "plain" ? "baseline" : "candidate"] = row;
				if (model && (row.status === "error" || row.estimatedUsd === null)) return;
			}
		}
	});
	const invalid = trials.some(row => row.status === "error" || (model && row.estimatedUsd === null));
	return { suite, mode: model ? "live" : "offline-smoke", pin: model ? `${model.provider}/${model.id}` : null,
		host: { pi: VERSION, node: process.version, platform: process.platform }, elapsedMs: Math.round(performance.now() - start),
		trials, comparison: compareOutcomes(pairs), exitCode: invalid ? 1 : trials.some(row => row.status === "rejected") ? 2 : 0 };
}
