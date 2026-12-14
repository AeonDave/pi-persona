/** Real Pi delegate sessions. A scripted supervisor keeps prompt choice and routing
 * fixed across restarts. Only the tool-less worker requests can be billable. */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { contentText, fauxAssistantMessage, fauxProvider, fauxToolCall, getSystemMessageText, type AssistantMessage } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, VERSION } from "@earendil-works/pi-coding-agent";
import persona from "../../src/extension.ts";
import { fenceUntrusted } from "../../src/core/fence.ts";
import { MAX_TOKENS, PERSONA, settings, TIMEOUT_MS, withEvalWorkspace, type Selection } from "./eval-workspace.ts";
import { usageCost } from "./persona-evals.ts";
import { keys, preview, readClaim, reusableClaims, snapshot } from "./recovery-sources.ts";

const suite = "locker-workers-v3";
type Policy = "restart" | "prefix" | "selective";
type Phase = "capture" | "deny-read" | "deny-delegate" | Policy;
type Change = "red" | "blue" | "none";
type Step = typeof keys[number] | "synthesis" | "review";
type Call = { step: Step; tokens: number | null; estimatedUsd: number | null };
const answers = {
	red: "red=9 [R2]\nblue=4 [B1]",
	blue: "red=7 [R1]\nblue=6 [B2]",
	none: "red=7 [R1]\nblue=4 [B1]",
};
const offline = { provider: "locker-worker", id: "offline" };

/** The model reviewer has no authority to override the fixed answer key. */
export function scoreRecovery(claims: string[], draft: string, verdict: string, change: Change = "red") {
	const expected = answers[change];
	return claims.length === 2 && claims.join("\n") === expected && draft === expected && verdict === "APPROVE";
}

type Workspace = { change: Change; cwd: string; agentDir: string; model: Selection | undefined; ref: string };

type Worker = (name: Step, task: string, canned: string) => Promise<string>;

async function investigate(
	{ ref, change }: Workspace, manager: SessionManager, phase: "capture" | Policy, calls: Call[],
	sources: Record<typeof keys[number], string>, worker: Worker, interrupt: () => Promise<void>,
) {
	const inputs = { red: JSON.stringify([suite, ref, sources.red]), blue: JSON.stringify([suite, ref, sources.blue]) };
	const analyze = (key: typeof keys[number]) => worker(key,
		`The ${key} key has record <revision>: <locker number> = ${sources[key]}. Return only ${key}=<number> [<revision>].`,
		readClaim(key, sources[key]));
	if (phase === "capture") {
		const rows = [];
		for (const key of keys) {
			const claim = await analyze(key);
			assert.equal(claim, readClaim(key, sources[key]), "invalid initial claim");
			rows.push(snapshot(key, inputs[key], claim));
		}
		manager.appendCustomEntry(suite, rows);
		await interrupt();
		return "captured" as const;
	}
	const entries = manager.getBranch().filter(entry => entry.type === "custom" && entry.customType === suite);
	const entry = entries[0];
	assert.ok(entries.length === 1 && entry?.type === "custom" && Array.isArray(entry.data), "missing or ambiguous checkpoint");
	const plan = preview(entry.data, inputs, new Set(keys));
	assert.deepEqual(plan.stale, change === "none" ? [] : [change, "synthesis", "review"]);
	const prior = reusableClaims(phase, plan.saved);
	const claims: string[] = [];
	for (const key of keys) claims.push(prior[key] ?? await analyze(key));
	const records = claims.join("\n");
	const draft = await worker("synthesis",
		`Return these records verbatim, red then blue, one per line. No prose.\n${fenceUntrusted(records)}`, records);
	const verdict = await worker("review",
		`Records: red ${sources.red}; blue ${sources.blue}. Check both values and citations. Reply only APPROVE or REVISE.\n${fenceUntrusted(draft)}`,
		draft === answers[change] ? "APPROVE" : "REVISE");
	const fresh = phase === "restart" || (phase === "prefix" && change === "red") ? keys : change === "none" ? [] : [change];
	assert.deepEqual(calls.map(c => c.step), [...fresh, "synthesis", "review"]);
	return { answer: draft, verdict, reused: Object.keys(prior), accepted: scoreRecovery(claims, draft, verdict, change) };
}

async function runPhase(workspace: Workspace, manager: SessionManager, phase: Phase, calls: Call[]) {
	const { cwd, agentDir, model, ref } = workspace;
	const denied = phase === "deny-read" ? "read" : phase === "deny-delegate" ? "delegate" : undefined;
	const pin = model ?? offline;
	const maxCalls = { capture: 2, "deny-read": 0, "deny-delegate": 0, restart: 4, prefix: 4, selective: 3 }[phase];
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
		type Attempt = { call: Call; task: string; response?: Promise<AssistantMessage> };
		let active: Attempt | undefined;
		const stream = runtime.streamSimple.bind(runtime);
		runtime.streamSimple = (m, context, opts) => {
			if (m.provider === "locker-controller") return stream(m, context, opts);
			assert.ok(active && !active.response && calls.length < maxCalls, "unexpected worker dispatch");
			assert.equal(`${m.provider}/${m.id}`, ref, "worker pin changed");
			assert.ok(!context.tools?.length && context.messages.every(msg => msg.role !== "system" || !msg.toolsAdded?.length), "worker received tools");
			const task = active.task;
			assert.ok(context.messages.some(msg => msg.role === "user" && contentText(msg.content).includes(task)), "missing worker task");
			assert.ok(context.messages.every(msg => msg.role !== "system" || !/<project_instructions |<available_skills>/.test(getSystemMessageText(msg))),
				"unexpected ambient resources in the worker prompt");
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
		try {
			const errors: string[] = [];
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
			if (phase === "deny-read" || phase === "deny-delegate") {
				assert.ok(denied);
				const refusal = await invoke(denied, denied === "read" ? { path: "blue" } : { agent: "analyst", task: "Do not run.", tools: [], model: ref });
				assert.ok(refusal.includes(`Tool ${denied} not found`), "expected a host tool denial");
				assert.equal(calls.length, 0);
				return "denied" as const;
			}
			const sources = { red: await invoke("read", { path: "red" }), blue: await invoke("read", { path: "blue" }) };
			async function worker(name: Step, task: string, canned: string) {
				const call: Call = { step: name, tokens: null, estimatedUsd: null };
				const attempt: Attempt = { call, task };
				active = attempt;
				if (!model) local.setResponses([fauxAssistantMessage(canned)]);
				try {
					const report = await invoke("delegate", { agent: "analyst", model: ref, tools: [], thinking: "off", task });
					const msg = await attempt.response;
					assert.ok(msg && msg.stopReason === "stop" && msg.provider === pin.provider && msg.model === pin.id, "incomplete worker response");
					const answer = contentText(msg.content).trim();
					assert.ok(answer && report.includes(fenceUntrusted(answer)), "worker answer not delivered");
					return answer;
				} finally {
					active = undefined;
					const msg = await attempt.response?.catch(() => undefined);
					if (model && msg) {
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
			return await investigate(workspace, manager, phase, calls, sources, worker, interrupt);
		} finally {
			try { await session.abort(); }
			finally {
				try { await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }); }
				finally { session.dispose(); }
			}
		}
	} finally { await runtime.settleCredentialWrites(); }
}

function spend(calls: Call[]) {
	const total = (key: "estimatedUsd" | "tokens") => calls.reduce<number | null>((sum, c) =>
		sum === null || c[key] === null ? null : sum + c[key], 0);
	return { totalTokens: total("tokens"), estimatedUsd: total("estimatedUsd") };
}

type Measured = ReturnType<typeof spend> & { accepted: boolean };

export function recoverySavings(base: Measured, selective: Measured) {
	if (!base.accepted || !selective.accepted) return null;
	return {
		tokens: base.totalTokens === null || selective.totalTokens === null ? null : base.totalTokens - selective.totalTokens,
		estimatedUsd: base.estimatedUsd === null || selective.estimatedUsd === null ? null : Number((base.estimatedUsd - selective.estimatedUsd).toFixed(12)),
	};
}

export function workerRecoveryEval(model?: Selection, change: Change = "red") {
	return withEvalWorkspace(model, async (root, cwd) => {
		const agentDir = join(root, "agent");
		process.env.PI_AGENT_DIR = process.env.PI_CODING_AGENT_DIR = agentDir;
		const agents = join(agentDir, "persona", "agents");
		await mkdir(agents, { recursive: true });
		await writeFile(join(agentDir, "settings.json"), JSON.stringify(settings));
		await writeFile(join(agents, `${PERSONA}.md`), `---\nname: ${PERSONA}\npersona: true\n---\nInvestigate the locker records.`);
		await writeFile(join(agents, "analyst.md"), "---\nname: analyst\ntools: []\n---\nUse only the supplied data. Return exactly the requested format.");
		await writeFile(join(cwd, "red"), "R1: 7");
		await writeFile(join(cwd, "blue"), "B1: 4");
		const pin = model ?? offline;
		const ref = `${pin.provider}/${pin.id}`;
		const sessions = join(root, "sessions");
		const initial = SessionManager.create(cwd, sessions);
		const path = initial.getSessionFile()!;
		const capture: Call[] = [];
		const workspace = { cwd, agentDir, model, ref, change };
		const attempted: Call[][] = [];
		async function run(manager: SessionManager, phase: Phase, calls: Call[]) {
			attempted.push(calls);
			try { return await runPhase(workspace, manager, phase, calls); }
			catch (error) {
				const partial = attempted.flat();
				throw new Error(`${phase} failed after ${partial.length} worker requests (${JSON.stringify(spend(partial))}): ${String(error).slice(0, 240)}`);
			}
		}
		const interrupted = await run(initial, "capture", capture) === "captured";
		assert.ok(interrupted);
		if (change !== "none") await writeFile(join(cwd, change), change === "red" ? "R2: 9" : "B2: 6");
		// Native forks of one closed session prevent contamination between trials.
		const fork = () => SessionManager.forkFrom(path, cwd, sessions);
		const deniedCalls: Call[] = [];
		const revoked = await run(fork(), "deny-read", deniedCalls);
		const delegationRevoked = await run(fork(), "deny-delegate", deniedCalls);
		assert.equal(revoked, "denied");
		assert.equal(delegationRevoked, "denied");
		async function trial(policy: Policy) {
			const calls: Call[] = [];
			const result = await run(fork(), policy, calls);
			assert.ok(typeof result === "object");
			return { policy, calls, status: result.accepted ? "accepted" : "rejected", ...result, ...spend(calls),
				withCapture: { requests: capture.length + calls.length, ...spend([...capture, ...calls]) } };
		}
		// Rotate which method goes first across the three source conditions.
		const order: Policy[] = change === "red" ? ["restart", "prefix", "selective"]
			: change === "blue" ? ["prefix", "selective", "restart"] : ["selective", "restart", "prefix"];
		const trials: Awaited<ReturnType<typeof trial>>[] = [];
		for (const policy of order) trials.push(await trial(policy));
		const byPolicy = (policy: Policy) => trials.find(t => t.policy === policy)!;
		const restart = byPolicy("restart"), prefix = byPolicy("prefix"), selective = byPolicy("selective");
		const requests = attempted.flat().length;
		const passed = trials.every(t => t.accepted);
		return { suite, mode: model ? "live" : "offline-smoke", model: ref, pi: VERSION,
			capture, change, interrupted, revoked, delegationRevoked, revokedRequests: deniedCalls.length, requests, trials,
			vsRestart: recoverySavings(restart, selective), vsPrefix: recoverySavings(prefix, selective),
			savedRequests: passed ? restart.calls.length - selective.calls.length : null, exitCode: passed ? 0 : 2 };
	});
}
