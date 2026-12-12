import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import type { ModelRegistry } from "@earendil-works/pi-coding-agent";

import type { AgentConfig } from "../../../src/agents/agent.ts";
import { InProcessBus } from "../../../src/bus/inproc.ts";
import { formatPeerIdentity } from "../../../src/bus/peers.ts";
import { attributeInbound } from "../../../src/core/fence.ts";
import { makeEngine } from "../../../src/engine/adapter.ts";
import { nextChildHandle } from "../../../src/engine/handles.ts";
import { makeInProcessEngine } from "../../../src/engine/inproc.ts";
import { formatIntercomSender, runIntercom } from "../../../src/tools/intercom.ts";

const FAKE = fileURLToPath(new URL("../../fixtures/fake-pi.mjs", import.meta.url));
const resolveFake = (args: string[]) => ({ command: process.execPath, args: [FAKE, ...args] });

const stubModel = { provider: "stub", id: "m" };
const fakeRegistry = { find: () => stubModel, getAll: () => [stubModel] } as unknown as ModelRegistry;

const agents: Record<string, AgentConfig> = {
	a: { name: "a", model: "stub/m", systemPrompt: "You are a.", source: "x" },
};
const resolveAgent = (n: string): AgentConfig | undefined => agents[n];

for (const name of ["QA Reviewer", "🔎 Réviseur / QA", "审查员", "x".repeat(80)]) {
	test(`Intercom displays a usable handle for ${name}`, () => {
		const bus = new InProcessBus();
		bus.register("supervisor");
		const handle = nextChildHandle(name);
		bus.register(handle, "Moss");
		const listed = runIntercom({ action: "list" }, bus, "supervisor").text.split("• ")[1];
		assert.ok(listed);
		const receipt = runIntercom({ action: "send", to: listed, message: "next task" }, bus, "supervisor");
		assert.equal(receipt.details.ok, true, listed);
		assert.equal(bus.pending(handle)[0]?.text, "next task");
		assert.ok(attributeInbound(`peer ${formatPeerIdentity(handle, "Moss")}`, "hello").startsWith(`[message from peer ${handle} (Moss)]`));
		assert.equal(formatIntercomSender({ from: handle, fromLabel: "Moss" }), `[Moss] [${handle}]`);
	});
}

test("the child engine and the inproc engine mint bus handles from ONE sequence (no cross-engine collision)", async () => {
	// Both engines register into the SAME session bus (the broker's host bus IS the inproc
	// engine's bus), so a per-module counter makes a mixed inproc+child pair of the same agent
	// share one inbox — and the first to settle unregisters the other, still-running leg.
	const minted: string[] = [];
	const childEngine = makeEngine({
		resolveAgent,
		childOptions: { resolveInvocation: resolveFake },
		broker: {
			endpoint: "pipe:test",
			register: (info) => { minted.push(info.handle); return "a".repeat(64); },
			unregister: () => {},
			steerFrame: () => true,
			hasPendingAskFrom: () => false,
		},
	});
	await childEngine.run({ agent: "a", task: "t" });

	const bus = new InProcessBus();
	bus.register("supervisor");
	const inprocEngine = makeInProcessEngine({
		resolveAgent,
		modelRegistry: fakeRegistry,
		cwd: ".",
		bus,
		coaching: true,
		createSession: async () => {
			// The handle is registered on the bus before the session is built.
			for (const p of bus.participants()) if (p.startsWith("a#")) minted.push(p);
			return {
				subscribe: () => () => {},
				prompt: async () => {},
				agent: { abort: () => {}, waitForIdle: async () => {}, steer: () => {} },
				dispose: () => {},
			};
		},
	});
	await inprocEngine.run({ agent: "a", task: "t" });

	assert.equal(minted.length, 2, "both engines minted a handle");
	assert.equal(new Set(minted).size, 2, `handles must be unique across engines, got ${minted.join(", ")}`);
});
