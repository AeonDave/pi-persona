import { test } from "node:test";
import assert from "node:assert/strict";

import type { ThinkingLevel } from "../../../src/core/types.ts";
import { type ModelHandle, PersonaController, type PersonaHost } from "../../../src/persona/controller.ts";
import { parsePersona } from "../../../src/persona/persona.ts";

const p = (fm: string) => {
	const persona = parsePersona(`---\n${fm}\n---\nBody text`, "/s");
	if (!persona) throw new Error("bad fixture");
	return persona;
};

class MockHost implements PersonaHost {
	tools = ["read", "grep", "write", "delegate"];
	active = [...this.tools];
	thinking: ThinkingLevel = "medium";
	model: ModelHandle | undefined = { provider: "base", id: "b" };
	status: string | undefined;
	models: Record<string, ModelHandle> = { "prov/x": { provider: "prov", id: "x" } };
	setModelCalls: ModelHandle[] = [];
	rejectModel = false;

	agents = ["scout", "ghost", "builder"];

	allToolNames(): string[] {
		return this.tools;
	}
	activeToolNames(): string[] {
		return this.active;
	}
	knownAgents(): string[] {
		return this.agents;
	}
	setActiveTools(names: string[]): void {
		this.active = names;
	}
	getThinkingLevel(): ThinkingLevel {
		return this.thinking;
	}
	setThinkingLevel(level: ThinkingLevel): void {
		this.thinking = level;
	}
	getModel(): ModelHandle | undefined {
		return this.model;
	}
	findModel(ref: string): ModelHandle | undefined {
		return this.models[ref];
	}
	setModel(model: ModelHandle): void | boolean | Promise<void | boolean> {
		this.setModelCalls.push(model);
		if (this.rejectModel) return Promise.resolve(false);
		this.model = model;
	}
	setStatus(text: string | undefined): void {
		this.status = text;
	}
	warn?: (message: string) => void;
}

test("activate restricts tools and sets status; deactivate restores the prior loadout", async () => {
	const host = new MockHost();
	host.active = ["read", "write", "delegate"];
	const c = new PersonaController(host, true);
	await c.activate(p("name: r\nlabel: R\npersona: true\ntools:\n  allow: [read, delegate]"));
	assert.deepEqual(host.active, ["read", "delegate"]);
	assert.equal(host.status, "R");
	await c.deactivate();
	assert.deepEqual(new Set(host.active), new Set(["read", "write", "delegate"]));
	assert.equal(host.status, undefined);
});

test("a deny-only persona filters the inherited loadout and still gates calls", async () => {
	const host = new MockHost();
	host.active = ["read", "write", "delegate"];
	const c = new PersonaController(host);
	await c.activate(p("name: limited\npersona: true\ntools:\n  deny: [write]"));
	assert.deepEqual(host.active, ["read", "delegate"]);
	assert.equal(c.gate("write", {})?.block, true);
	assert.equal(c.gate("delegate", { agent: "scout" }), undefined);
});

test("switching away from an explicit grant restores the baseline and retains independently activated tools", async () => {
	const host = new MockHost();
	host.active = ["read", "write", "delegate"];
	const c = new PersonaController(host);
	await c.activate(p("name: reviewer\npersona: true\ntools:\n  allow: [grep]"));
	assert.deepEqual(host.active, ["grep", "delegate"]);
	host.tools.push("late_tool");
	host.active.push("late_tool");
	await c.activate(p("name: restricted\npersona: true\ntools:\n  deny: [write]"));
	assert.deepEqual(new Set(host.active), new Set(["read", "delegate", "late_tool"]));
	host.active = host.active.filter((name) => name !== "read");
	await c.activate(p("name: default\npersona: true"));
	assert.deepEqual(new Set(host.active), new Set(["write", "delegate", "late_tool"]));
});

test("a temporary grant leaves an empty host loadout empty after deactivation", async () => {
	const host = new MockHost();
	host.active = [];
	const c = new PersonaController(host);
	await c.activate(p("name: reader\npersona: true\ntools:\n  allow: [read]"));
	assert.deepEqual(host.active, ["read", "delegate"]);
	await c.deactivate();
	assert.deepEqual(host.active, []);
});

test("activate sanitizes and clamps an untrusted persona status label", async () => {
	const host = new MockHost();
	const c = new PersonaController(host, true);
	await c.activate(p(`name: hostile\nlabel: \u001b[31m${"x".repeat(120)}\npersona: true`));
	assert.ok(host.status);
	assert.ok(host.status!.length <= 80, "status labels stay bounded");
	assert.doesNotMatch(host.status!, /\u001b|\n|\r/);
});

test("activate preserves safe emoji in the human-facing persona status", async () => {
	const host = new MockHost();
	const c = new PersonaController(host, true);
	await c.activate(p('name: elite\nlabel: "🎯 Elite"\npersona: true'));
	assert.equal(host.status, "🎯 Elite");
});

test("model + thinking are overridden on activate and restored on deactivate", async () => {
	const host = new MockHost();
	const c = new PersonaController(host, true);
	await c.activate(p("name: m\npersona: true\nmodel: prov/x\nthinking: high"));
	assert.deepEqual(host.model, { provider: "prov", id: "x" });
	assert.equal(host.thinking, "high");
	await c.deactivate();
	assert.deepEqual(host.model, { provider: "base", id: "b" });
	assert.equal(host.thinking, "medium");
});

test("switching to a persona that omits model restores the baseline", async () => {
	const host = new MockHost();
	const c = new PersonaController(host, true);
	await c.activate(p("name: m\npersona: true\nmodel: prov/x"));
	assert.equal(host.model?.id, "x");
	await c.activate(p("name: n\npersona: true"));
	assert.equal(host.model?.id, "b");
});

test("a declared-but-unavailable model keeps the current model (no override, no restore)", async () => {
	const host = new MockHost();
	const c = new PersonaController(host, true);
	await c.activate(p("name: m\npersona: true\nmodel: ghost/none"));
	assert.equal(host.model?.id, "b");
	await c.deactivate();
	assert.equal(host.model?.id, "b");
});

test("a declared-but-unavailable model warns through the host when warn is provided", async () => {
	const warnings: string[] = [];
	const host = new MockHost();
	host.warn = (message) => {
		warnings.push(message);
	};
	const c = new PersonaController(host, true);
	await c.activate(p("name: m\npersona: true\nmodel: ghost/none"));
	assert.match(warnings.join("\n"), /ghost\/none/);
	assert.equal(host.model?.id, "b");
});

test("a model rejected by the host warns and is not recorded or restored as an override", async () => {
	const warnings: string[] = [];
	const host = new MockHost();
	host.rejectModel = true;
	host.warn = (message) => warnings.push(message);
	const c = new PersonaController(host, true);

	await c.activate(p("name: m\npersona: true\nmodel: prov/x"));
	assert.deepEqual(host.model, { provider: "base", id: "b" });
	assert.match(warnings.join("\n"), /prov\/x/);
	assert.match(warnings.join("\n"), /authentication/);

	await c.deactivate();
	assert.deepEqual(host.model, { provider: "base", id: "b" });
	assert.deepEqual(host.setModelCalls, [{ provider: "prov", id: "x" }], "a rejected selection must not trigger a baseline restore");
});

test("a rejected model does not pin a stale baseline before a later successful override", async () => {
	const host = new MockHost();
	host.rejectModel = true;
	const c = new PersonaController(host, true);
	await c.activate(p("name: rejected\npersona: true\nmodel: prov/x"));

	// The operator changes the session model after the rejected persona model.
	host.model = { provider: "user", id: "current" };
	host.models["prov/y"] = { provider: "prov", id: "y" };
	host.rejectModel = false;
	await c.activate(p("name: accepted\npersona: true\nmodel: prov/y"));
	await c.deactivate();

	assert.deepEqual(host.model, { provider: "user", id: "current" });
});

test("gate and composePrompt route through the active persona", async () => {
	const host = new MockHost();
	const c = new PersonaController(host, true);
	await c.activate(p("name: r\npersona: true\ndelegate:\n  allow: [scout]"));
	assert.equal(c.gate("delegate", { agent: "ghost" })?.block, true);
	assert.equal(c.gate("delegate", { agent: "scout" }), undefined);
	assert.match(c.composePrompt("BASE") ?? "", /BASE\n\nBody text/);
});

test("composePrompt threads the spine into the persona composition (and no persona ⇒ undefined)", async () => {
	const host = new MockHost();
	const c = new PersonaController(host, true);
	assert.equal(c.composePrompt("BASE", "SPINE"), undefined, "no persona ⇒ the hook owns the fallback");

	await c.activate(p("name: r\npersona: true"));
	assert.equal(c.composePrompt("BASE", "SPINE"), "BASE\n\nSPINE\n\nBody text");
	assert.equal(c.composePrompt("BASE"), "BASE\n\nBody text", "spine off ⇒ byte-identical to pre-spine");

	await c.activate(p("name: q\npersona: true\nspine: false"));
	assert.equal(c.composePrompt("BASE", "SPINE"), "BASE\n\nBody text", "the persona's own opt-out still wins");
});

test("overlapping persona selections finish in request order with one coherent host state", async () => {
	const host = new MockHost();
	host.models["prov/y"] = { provider: "prov", id: "y" };
	let releaseFirst!: () => void;
	const firstModel = new Promise<void>((resolve) => { releaseFirst = resolve; });
	host.setModel = async (model) => {
		host.setModelCalls.push(model);
		if (model.id === "x") await firstModel;
		host.model = model;
	};
	const c = new PersonaController(host);
	const first = c.activate(p("name: alpha\npersona: true\nmodel: prov/x\nthinking: low\ntools:\n  allow: [read]"));
	const second = c.activate(p("name: beta\npersona: true\nmodel: prov/y\nthinking: high\ntools:\n  allow: [write]"));
	await new Promise<void>((resolve) => setImmediate(resolve));
	releaseFirst();
	await Promise.all([first, second]);
	assert.equal(c.activePersona?.name, "beta");
	assert.equal(host.model?.id, "y", "the older authentication result must not overwrite the later choice");
	assert.equal(host.thinking, "high");
	assert.deepEqual(host.active, ["write", "delegate"]);
	await c.deactivate();
	assert.deepEqual(host.model, { provider: "base", id: "b" });
	assert.equal(host.thinking, "medium");
	assert.deepEqual(new Set(host.active), new Set(host.tools));
});

test("persona selection waits for the preceding session commit and recovers after its rejection", async () => {
	const host = new MockHost();
	const c = new PersonaController(host);
	const alpha = p("name: alpha\npersona: true\nthinking: low");
	const beta = p("name: beta\npersona: true\nthinking: high");
	let releaseCommit!: () => void;
	const commit = new Promise<void>((resolve) => { releaseCommit = resolve; });
	const events: string[] = [];
	const first = c.transition(() => alpha, async (persona) => {
		events.push(`commit ${persona?.name}`);
		await commit;
		throw new Error("session commit failed");
	});
	const rejected = assert.rejects(first, /session commit failed/);
	const second = c.transition(() => {
		events.push(`select after ${c.activePersona?.name}`);
		return beta;
	}, (persona) => { events.push(`commit ${persona?.name}`); });
	await new Promise<void>((resolve) => setImmediate(resolve));
	assert.equal(c.activePersona?.name, "alpha");
	assert.deepEqual(events, ["commit alpha"], "selection and its commit are one ordered transition");
	releaseCommit();
	await rejected;
	assert.equal(await second, true);
	assert.deepEqual(events, ["commit alpha", "select after alpha", "commit beta"]);
	assert.equal(host.thinking, "high");
});
