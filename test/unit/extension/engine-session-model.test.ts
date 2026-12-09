/**
 * A leg that names no model runs on the session model, whichever engine runs it. `createBuildEngine`
 * hands that model to all three constructions: the in-process engine, the plain child engine
 * (`PI_PERSONA_ENGINE=child`) and the cwd-pinned child engine an `mcp: true` or worktree leg uses.
 * The adapter turns it into the child's `--model` (test/unit/engine/adapter.test.ts).
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { createBuildEngine, type BuildEngineDeps } from "../../../src/extension/engine.ts";
import type { EngineAdapterDeps } from "../../../src/engine/adapter.ts";
import type { InProcessDeps } from "../../../src/engine/inproc.ts";
import type { AgentResult } from "../../../src/orchestration/types.ts";

const done: AgentResult = { agent: "a", output: "done", usage: { input: 0, output: 0, turns: 0 } as never, ok: true };

function build(engine: "inproc" | "child", sessionModel: { provider: string; id: string } | undefined) {
	const child: EngineAdapterDeps[] = [];
	const inproc: InProcessDeps[] = [];
	const fake = { run: async () => done };
	const ctx = {
		cwd: process.cwd(),
		...(sessionModel ? { model: sessionModel } : {}),
		modelRegistry: { getRegisteredProviderIds: () => [], getAll: () => [], getAvailable: () => [] },
		sessionManager: { getSessionId: () => "s1" },
	} as unknown as BuildEngineDeps["lastCtx"];
	const deps = (): BuildEngineDeps => ({
		agents: [{ name: "a", systemPrompt: "x", source: "t" } as never],
		contractDefs: {},
		controller: { activePersona: undefined, capabilities: undefined } as never,
		host: { getThinkingLevel: () => "high" } as never,
		config: { engine, broker: false } as never,
		personaConfigs: {} as never,
		lastCtx: ctx,
		workerSpineText: "",
		engineFactories: {
			makeEngine: (d) => { child.push(d); return fake as never; },
			makeInProcessEngine: (d) => { inproc.push(d); return fake as never; },
		},
		makeBrokerDeps: () => undefined as never,
		userAgentDir: () => process.cwd(),
		childPiSettingsEnv: () => ({}),
		runLimits: { timeoutMs: 1000 } as never,
		bus: {} as never,
		supervisorHandle: "supervisor",
	});
	return { run: createBuildEngine(deps)(), child, inproc };
}

test("every engine construction receives the session model for legs that name none", async () => {
	const session = { provider: "session", id: "current" };

	const inproc = build("inproc", session);
	assert.equal((await inproc.run.run({ agent: "a", task: "t" })).ok, true);
	assert.equal(inproc.inproc.at(-1)?.defaultModel, "session/current");
	assert.equal((await inproc.run.run({ agent: "a", task: "t", mcp: true })).ok, true);
	assert.equal(inproc.child.at(-1)?.defaultModel, "session/current", "the cwd-pinned child engine (mcp/worktree legs)");

	const child = build("child", session);
	assert.equal((await child.run.run({ agent: "a", task: "t" })).ok, true);
	assert.equal(child.child.at(-1)?.defaultModel, "session/current", "the plain child engine");

	const unknown = build("child", undefined);
	await unknown.run.run({ agent: "a", task: "t" });
	assert.equal(unknown.child.at(-1)?.defaultModel, undefined, "no session model: nothing is invented");
});
