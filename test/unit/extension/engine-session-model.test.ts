/**
 * A leg that names no model runs on the session model, whichever engine runs it. `createBuildEngine`
 * hands that model to all three constructions: the in-process engine, the plain child engine
 * (`PI_PERSONA_ENGINE=child`) and the cwd-pinned child engine an `mcp: true` or worktree leg uses.
 * The adapter turns it into the child's `--model` (test/unit/engine/adapter.test.ts).
 */
import { test } from "node:test";
import assert from "node:assert/strict";

import { resolveCapabilities } from "../../../src/core/capabilities.ts";
import { createBuildEngine, type BuildEngineDeps } from "../../../src/extension/engine.ts";
import type { EngineAdapterDeps } from "../../../src/engine/adapter.ts";
import type { InProcessDeps } from "../../../src/engine/inproc.ts";
import type { AgentResult } from "../../../src/orchestration/types.ts";

const done: AgentResult = { agent: "a", output: "done", usage: { input: 0, output: 0, turns: 0 } as never, ok: true };

function build(engine: "inproc" | "child", sessionModel: { provider: string; id: string } | undefined, engOpts?: { memoryOwner?: false; async?: boolean }, persona?: string,
	live: { deps?: Partial<BuildEngineDeps>; signal?: AbortSignal; onProgress?: () => void } = {}) {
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
		controller: { activePersona: persona ? { name: persona } : undefined, capabilities: undefined } as never,
		host: { getThinkingLevel: () => "high" } as never,
		config: { engine, broker: false } as never,
		personaConfigs: {} as never,
		lastCtx: ctx,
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
		...live.deps,
	});
	return { run: createBuildEngine(deps)(live.signal, live.onProgress, engOpts), child, inproc };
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

test("a plain child and a cwd-pinned child get the same deadlines, progress, broker and permissions", async () => {
	const broker = { peerGroup: "g" };
	const signal = new AbortController().signal;
	const onProgress = (): void => {};
	const { run, child } = build("child", { provider: "session", id: "current" }, { async: true }, undefined, { signal, onProgress, deps: {
		config: { engine: "child", broker: true, agentHardTimeoutMs: 7, agentStartupTimeoutMs: 5 } as never,
		controller: { activePersona: undefined, capabilities: { canUseBus: false } } as never,
		makeBrokerDeps: () => broker as never,
		childPiSettingsEnv: () => ({ PI_CODING_AGENT_DIR: "profile" }),
	} });
	await run.run({ agent: "a", task: "t" });
	await run.run({ agent: "a", task: "t", mcp: true });
	assert.equal(child.length, 2);
	const [plain, pinned] = child.map(({ listAgents, ...deps }) => ({ ...deps, agents: listAgents?.() }));
	assert.deepEqual(pinned, plain);
	assert.deepEqual(plain!.childOptions, { timeoutMs: 1000, hardTimeoutMs: 7, startupTimeoutMs: 5, env: { PI_CODING_AGENT_DIR: "profile" }, onProgress });
	assert.deepEqual([plain!.cwd, plain!.signal, plain!.broker, plain!.canUseBus, plain!.allowBlocking], [process.cwd(), signal, broker, false, true]);
});

test("a persona that may not search skills does not pass the search on to its workers", async () => {
	const controller = (tools?: { allow?: string[]; deny?: string[] }) => ({
		activePersona: { name: "p" },
		capabilities: resolveCapabilities({ allToolNames: ["read", "delegate", "skill_search"], knownAgents: ["a"], permissions: tools ? { tools } : {} }),
	}) as never;
	for (const [tools, expected] of [
		[undefined, true],
		[{ deny: ["skill_search"] }, false],
		[{ deny: ["skill_*"] }, false],
		[{ allow: ["read"] }, false],
		[{ allow: ["read", "skill_search"] }, true],
	] as const) {
		const live = { deps: { controller: controller(tools as never) } };
		const inproc = build("inproc", undefined, undefined, undefined, live);
		await inproc.run.run({ agent: "a", task: "t" });
		await inproc.run.run({ agent: "a", task: "t", mcp: true });
		const child = build("child", undefined, undefined, undefined, live);
		await child.run.run({ agent: "a", task: "t" });
		assert.deepEqual([inproc.inproc.at(-1)?.canSearchSkills, inproc.child.at(-1)?.canSearchSkills, child.child.at(-1)?.canSearchSkills], [expected, expected, expected], JSON.stringify(tools) ?? "no rules");
	}
});

test("a build with memoryOwner: false hands no memory owner to any engine construction; an ordinary build still does", async () => {
	for (const engine of ["inproc", "child"] as const) {
		const ordinary = build(engine, undefined, undefined, "alpha");
		await ordinary.run.run({ agent: "a", task: "t" });
		await ordinary.run.run({ agent: "a", task: "t", mcp: true });
		const seen = [...ordinary.inproc, ...ordinary.child];
		assert.equal(seen.length, 2);
		for (const d of seen) assert.equal(d.memoryPersona, "alpha", `${engine}: ordinary leg keeps the frozen owner`);

		const mind = build(engine, undefined, { memoryOwner: false }, "alpha");
		await mind.run.run({ agent: "a", task: "t" });
		await mind.run.run({ agent: "a", task: "t", mcp: true });
		const mindSeen = [...mind.inproc, ...mind.child];
		assert.equal(mindSeen.length, 2);
		for (const d of mindSeen) assert.equal(Object.hasOwn(d, "memoryPersona"), false, `${engine}: Mind worker carries no owner key`);
	}
});
