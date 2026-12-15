import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { AgentSession, ExtensionRunner, ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { makeInProcessEngine } from "../../src/engine/inproc.ts";

// Exercise the production factory, not the injected fake-session seam. All provider calls are
// local faux streams; the hermetic preload prevents loading the operator's settings/extensions.
async function offlineEngine(t: TestContext) {
	const cwd = await mkdtemp(join(tmpdir(), "pi-persona-pi1-runtime-"));
	t.after(() => rm(cwd, { recursive: true, force: true }));
	const faux = fauxProvider({ provider: "persona-runtime-test", models: [{ id: "no-bill" }] });
	const runtime = await ModelRuntime.create({
		authPath: join(cwd, "auth.json"), modelsPath: null, modelsStorePath: join(cwd, "models.json"),
		refreshOnCreate: false, allowModelNetwork: false,
	});
	runtime.registerNativeProvider(faux.provider);
	await runtime.setRuntimeApiKey("persona-runtime-test", "fake-key-never-transmitted");
	const model = "persona-runtime-test/no-bill";
	const engine = makeInProcessEngine({
		cwd,
		agentDir: cwd,
		modelRegistry: new ModelRegistry(runtime),
		childThinking: "xhigh",
		resolveAgent: (name) => ({ name, model, tools: [], systemPrompt: "Return the supplied answer.", source: "<test>" }),
	});
	return { engine, faux, model, cwd, runtime };
}

test("Pi production in-process factory shares native runtime auth across concurrent legs", { timeout: 15_000 }, async (t) => {
	const { engine, faux, model } = await offlineEngine(t);
	faux.setResponses([fauxAssistantMessage("shared runtime reached"), fauxAssistantMessage("shared runtime reached")]);
	const oldDisable = process.env.PI_PERSONA_DISABLE;
	const oldLeg = process.env.PI_PERSONA_LEG;
	const results = await Promise.all([
		engine.run({ agent: "first", task: "Say shared runtime reached." }),
		engine.run({ agent: "second", task: "Say shared runtime reached." }),
	]);
	for (const result of results) {
		assert.equal(result.ok, true, result.error);
		assert.equal(result.modelUsed, model);
		assert.match(result.output, /shared runtime reached/);
	}
	assert.equal(faux.state.callCount, 2);
	assert.equal(process.env.PI_PERSONA_DISABLE, oldDisable);
	assert.equal(process.env.PI_PERSONA_LEG, oldLeg);
});

test("stopping an in-memory worker with queued steering must not dispatch another request", { timeout: 15_000 }, async (t) => {
	const { engine, faux } = await offlineEngine(t);
	// The engine can settle before the SDK loop unwinds. Join the real prompt, not a timer.
	const prompt = t.mock.method(AgentSession.prototype, "prompt");
	const stop = new AbortController();
	let queued = false;
	let request: AbortSignal | undefined;
	const result = await engine.run({ agent: "worker", task: "Start the first turn." }, undefined, stop.signal, (steer) => {
		faux.setResponses([(_context, options) => {
			request = options?.signal;
			queued = steer("Continue with a second turn.") === true;
			stop.abort();
			return fauxAssistantMessage("interrupted");
		}, fauxAssistantMessage("unexpected continuation")]);
	});
	assert.equal(prompt.mock.callCount(), 1);
	await prompt.mock.calls[0]!.result;
	assert.ok(queued && request?.aborted, "the worker accepted steering before its stream was aborted");
	assert.equal(result.failureKind, "abort");
	assert.equal(faux.state.callCount, 1, "queued steering restarted the stopped worker");
});

for (const saved of [false, true]) {
	test(`stop during prompt preflight prevents a late request (${saved ? "saved" : "in memory"})`, { timeout: 15_000 }, async (t) => {
		const { engine, faux, cwd, runtime } = await offlineEngine(t);
		const stop = new AbortController();
		const prompt = t.mock.method(AgentSession.prototype, "prompt");
		const session = saved ? { file: join(cwd, "worker.jsonl"), resume: false } : undefined;
		faux.setResponses([fauxAssistantMessage("unexpected late response")]);
		let preflightReturned = false;
		const result = await engine.run({ agent: "worker", task: "Start a turn.", ...(session ? { session } : {}) }, undefined, stop.signal, () => {
			// Use Pi's asynchronous credential check, after construction but before agent_start.
			const check = runtime.checkAuth.bind(runtime);
			t.mock.method(runtime, "hasConfiguredAuth", () => false);
			t.mock.method(runtime, "checkAuth", async (...args: Parameters<typeof check>) => {
				const auth = await check(...args);
				stop.abort();
				await setImmediate();
				preflightReturned = true;
				return auth;
			});
		});
		const joinedPreflight = preflightReturned;
		assert.equal(prompt.mock.callCount(), 1);
		await prompt.mock.calls[0]!.result;
		assert.ok(preflightReturned && stop.signal.aborted);
		assert.equal(result.failureKind, "abort");
		if (saved) {
			assert.ok(joinedPreflight, "reported a quiescent writer while the prompt was still starting");
			assert.equal(result.sessionQuiescent, true);
			assert.equal(result.sessionSaved, false);
		}
		assert.equal(faux.state.callCount, 0, "stopped preflight reached the provider");
	});
}

test("stop during context transformation does not enter the SDK stream or arm cache warming", { timeout: 15_000 }, async (t) => {
	const { engine, faux, runtime } = await offlineEngine(t);
	const stop = new AbortController();
	const prompt = t.mock.method(AgentSession.prototype, "prompt");
	const stream = t.mock.method(runtime, "streamSimple");
	const transform = ExtensionRunner.prototype.emitContext;
	t.mock.method(ExtensionRunner.prototype, "emitContext", async function (this: ExtensionRunner, ...args: Parameters<typeof transform>) {
		const messages = await transform.apply(this, args);
		stop.abort();
		return messages;
	});
	const result = await engine.run({ agent: "worker", task: "Stop while preparing context." }, undefined, stop.signal);
	assert.equal(prompt.mock.callCount(), 1);
	await prompt.mock.calls[0]!.result;
	assert.equal(result.failureKind, "abort");
	assert.equal(faux.state.callCount, 0);
	// The provider also checks the signal, but Pi can start its cache warmer before auth.
	assert.equal(stream.mock.callCount(), 0, "a cancelled context reached the stream adapter");
});

for (const debug of [false, true]) {
	test(`a rejected session abort cannot prove a saved worker quiescent (debug ${debug ? "on" : "off"})`, { timeout: 15_000 }, async (t) => {
		const previous = process.env.PI_PERSONA_DEBUG;
		t.after(() => {
			if (previous === undefined) delete process.env.PI_PERSONA_DEBUG;
			else process.env.PI_PERSONA_DEBUG = previous;
		});
		if (debug) process.env.PI_PERSONA_DEBUG = "1";
		else delete process.env.PI_PERSONA_DEBUG;
		const { engine, faux, cwd } = await offlineEngine(t);
		const stop = new AbortController();
		const original = AgentSession.prototype.abort;
		const abort = t.mock.method(AgentSession.prototype, "abort", async function (this: AgentSession) {
			await original.call(this);
			throw new Error("synthetic abort failure");
		}, { times: 1 });
		const stderr = t.mock.method(process.stderr, "write", () => true);
		faux.setResponses([() => {
			stop.abort();
			return fauxAssistantMessage("interrupted");
		}]);
		const session = { file: join(cwd, "worker.jsonl"), resume: false };
		const result = await engine.run({ agent: "worker", task: "Start a saved turn.", session }, undefined, stop.signal);
		assert.equal(result.failureKind, "abort");
		assert.equal(result.sessionSaved, false);
		assert.equal(result.sessionQuiescent, false);
		assert.equal(abort.mock.callCount(), 1);
		const written = stderr.mock.calls.some((call) => String(call.arguments[0]).includes("worker cancellation failed"));
		assert.equal(written, debug, "the cancellation diagnostic must be written only under PI_PERSONA_DEBUG");
	});
}
