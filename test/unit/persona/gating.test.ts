import { test } from "node:test";
import assert from "node:assert/strict";

import { type CapabilityPermissions, resolveCapabilities } from "../../../src/core/capabilities.ts";
import { extractDelegateTargets, gateToolCall } from "../../../src/persona/gating.ts";
import { type Persona, parsePersona } from "../../../src/persona/persona.ts";

const ALL_TOOLS = ["read", "write", "grep", "delegate", "anything"];
const KNOWN = ["scout", "ghost", "x", "y"];

const p = (fm: string): Persona => {
	const persona = parsePersona(`---\n${fm}\n---\nbody`, "/s");
	if (!persona) throw new Error("bad fixture");
	return persona;
};

const capsFor = (persona: Persona, delegateDefaultAllow = true) => {
	const permissions: CapabilityPermissions = {};
	if (persona.tools) permissions.tools = persona.tools;
	if (persona.delegate) permissions.delegate = persona.delegate;
	return resolveCapabilities({ allToolNames: ALL_TOOLS, knownAgents: KNOWN, permissions, delegateDefaultAllow });
};

test("extractDelegateTargets reads single agent and tasks[].agent from tool input", () => {
	assert.deepEqual(extractDelegateTargets({ agent: "scout" }), ["scout"]);
	assert.deepEqual(extractDelegateTargets({ tasks: [{ agent: "a" }, { agent: "b" }] }), ["a", "b"]);
	assert.deepEqual(extractDelegateTargets({ agent: "x", tasks: [{ agent: "y" }] }), ["x", "y"]);
	assert.deepEqual(extractDelegateTargets({}), []);
	assert.deepEqual(extractDelegateTargets(null), []);
});

test("gateToolCall blocks tools outside the persona's tool allowlist", () => {
	const caps = capsFor(p("name: r\npersona: true\ntools:\n  allow: [read, delegate]"));
	assert.equal(gateToolCall(caps, "R", "read", {}), undefined);
	assert.equal(gateToolCall(caps, "R", "write", {})?.block, true);
});

test("gateToolCall blocks delegation to agents outside the delegate allowlist", () => {
	const caps = capsFor(p("name: r\npersona: true\ndelegate:\n  allow: [scout]"));
	assert.equal(gateToolCall(caps, "R", "delegate", { agent: "scout" }), undefined);
	assert.equal(gateToolCall(caps, "R", "delegate", { agent: "ghost" })?.block, true);
});

test("gateToolCall allows everything when the persona declares no restrictions", () => {
	const caps = capsFor(p("name: r\npersona: true"));
	assert.equal(gateToolCall(caps, "R", "anything", { agent: "x" }), undefined);
});

test("gateToolCall honours delegateDefaultAllow=false (lockdown) for an absent delegate block", () => {
	const caps = capsFor(p("name: r\npersona: true"), false);
	assert.equal(gateToolCall(caps, "R", "delegate", { agent: "x" })?.block, true);
});

test("gateToolCall blocks a delegate that grants a sub-agent tools beyond the persona's (I4 escalation)", () => {
	const caps = capsFor(p("name: r\npersona: true\ntools:\n  allow: [read]"));
	assert.equal(gateToolCall(caps, "R", "delegate", { agent: "scout", tools: ["write"] })?.block, true);
	assert.equal(
		gateToolCall(caps, "R", "delegate", { tasks: [{ agent: "scout", tools: ["grep"] }] })?.block,
		true,
		"also checks tasks[].tools",
	);
	assert.equal(gateToolCall(caps, "R", "delegate", { agent: "scout", tools: ["read"] }), undefined, "an allowed tool is fine");
});

test("gateToolCall blocks a council whose inline members or aux actors grant tools beyond the persona's (I4 escalation)", () => {
	const caps = resolveCapabilities({
		allToolNames: ["read", "write", "bash", "delegate", "council"],
		knownAgents: KNOWN,
		permissions: { tools: { allow: ["read", "delegate", "council"] } },
	});
	const member = gateToolCall(caps, "R", "council", { question: "q", members: ["scout", { agent: "scout", tools: ["bash", "write"] }] });
	assert.equal(member?.block, true, "an inline member cannot carry tools the persona lacks");
	assert.match(member?.reason ?? "", /Persona "R" cannot grant a council member tools it lacks: bash, write\./);
	const aux = gateToolCall(caps, "R", "council", { question: "q", strategy: "judge", params: { judge: { agent: "scout", tools: ["bash"] } } });
	assert.equal(aux?.block, true, "an inline aux actor param (judge/critic/synthesizer/…) is a leg too");
	assert.match(aux?.reason ?? "", /cannot grant a council member tools it lacks: bash\./);
	// The same request through delegate is refused too: one rule, both paths.
	assert.equal(gateToolCall(caps, "R", "delegate", { agent: "scout", tools: ["bash", "write"] })?.block, true);
	// Members that only name an agent, or grant tools the persona holds, are unaffected.
	assert.equal(gateToolCall(caps, "R", "council", { question: "q", members: ["scout", { agent: "ghost", role: "SECURITY" }] }), undefined);
	assert.equal(gateToolCall(caps, "R", "council", { question: "q", members: [{ agent: "scout", tools: ["read"] }], params: { judge: "scout", rounds: 2 } }), undefined);
});

test("a tools-restricted persona still keeps delegate (delegation is preserved unless explicitly denied)", () => {
	const caps = capsFor(p("name: r\npersona: true\ntools:\n  allow: [read]"));
	assert.equal(gateToolCall(caps, "R", "delegate", { agent: "scout" }), undefined, "delegate survives a tools allowlist");
	assert.equal(gateToolCall(caps, "R", "write", {})?.block, true, "but other unlisted tools are still blocked");
});

test("delegate and council check wildcard overrides against the complete persona policy", () => {
	const caps = resolveCapabilities({
		allToolNames: ["delegate", "council"], knownAgents: KNOWN,
		permissions: { tools: { allow: ["council", "catalog_*", "export", "export?*"], deny: ["catalog_*_private", "catalog_old"] } },
	});
	const delegate = (tools: string[]) => gateToolCall(caps, "R", "delegate", { tasks: [{ agent: "scout", tools }] });
	assert.equal(delegate(["catalog_*_public"]), undefined, "a disjoint child-only namespace can be granted");
	assert.equal(delegate(["export*"]), undefined, "two allow patterns together cover this selector");
	assert.equal(delegate(["catalog_*"])?.block, true, "includes tools excluded by this persona");
	assert.equal(delegate(["catalog_o*"])?.block, true, "includes an exact denied name");
	assert.equal(delegate(["cat*"])?.block, true, "extends outside the allowlist");
	assert.equal(gateToolCall(caps, "R", "council", { params: { judge: { agent: "scout", tools: ["catalog_*"] } } })?.block, true);
});

test("wildcard edge cases honor Exocom revocation, Pi literal question marks and bounded work", () => {
	const gate = (allow: string[] | undefined, deny: string[], selector: string) => {
		const caps = resolveCapabilities({ allToolNames: ["delegate"], knownAgents: KNOWN, permissions: { tools: { ...(allow ? { allow } : {}), deny } } });
		return gateToolCall(caps, "R", "delegate", { agent: "scout", tools: [selector] });
	};
	assert.equal(gate(undefined, ["intercom"], "exocom_*")?.block, true);
	assert.equal(gate(undefined, ["intercom"], "catalog_*"), undefined);
	assert.equal(gate(["catalog_?"], [], "catalog_*")?.block, true);
	assert.equal(gate(["catalog_?*"], ["catalog_a*"], "catalog_?*"), undefined, "Pi's literal ? cannot produce an a");
	assert.equal(gate(undefined, [], "*"), undefined);
	assert.equal(gate(["?*"], [], "*")?.block, true, "Pi permits an empty tool name and a worker star matches it");
	assert.equal(gate(undefined, [""], "*")?.block, true, "an empty-name denial also applies at the initial state");
	assert.equal(gate(["*"], [], "x\ny*")?.block, true, "a literal line break cannot be covered by Persona's star");
	assert.equal(gate(["x\ny*"], [], "x\ny*"), undefined, "a literal line break can be granted explicitly");
	assert.match(gate(undefined, ["catalog_old"], "x".repeat(256) + "*")?.reason ?? "", /pattern limit.*tool names explicitly/);
	const many = Array.from({ length: 100 }, (_, i) => `catalog_*_${i}_private`);
	assert.match(gate(["catalog_*"], many, "catalog_*_public")?.reason ?? "", /pattern limit/);
});

test("a blocked delegate names the allowed targets (self-correcting)", () => {
	const caps = resolveCapabilities({
		allToolNames: ["delegate", "read"],
		knownAgents: ["scout", "reviewer"],
		permissions: { delegate: { allow: ["scout"] } },
	});
	const r = gateToolCall(caps, "Test", "delegate", { agent: "reviewer" });
	assert.ok(r?.block);
	assert.match(r?.reason ?? "", /may not delegate to: reviewer/);
	assert.match(r?.reason ?? "", /Allowed targets: scout/);
});

test("a blocked delegate with ZERO allowed targets says so (empty-hint branch)", () => {
	// Persona holds `delegate` but its allowlist matches none of the installed agents ⇒
	// delegateTargets is empty; the block reason takes the empty-hint branch, not an empty list.
	const caps = resolveCapabilities({
		allToolNames: ["delegate", "read"],
		knownAgents: ["scout", "reviewer"],
		permissions: { delegate: { allow: ["ghost"] } },
	});
	const r = gateToolCall(caps, "Test", "delegate", { agent: "scout" });
	assert.ok(r?.block);
	assert.match(r?.reason ?? "", /may not delegate to: scout/);
	assert.match(r?.reason ?? "", /This persona has no delegate targets\./);
});
