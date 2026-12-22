import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { initTheme, type ExtensionAPI, type Theme, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { fenceUntrusted } from "../../../src/core/fence.ts";
import { buildCompletionReport, type AsyncRun } from "../../../src/engine/async.ts";
import { emptyUsage } from "../../../src/engine/stream.ts";
import { registerDelegateTool, type DelegateToolDeps } from "../../../src/tools/delegate-tool.ts";
import { registerCouncilTool, type CouncilToolDeps } from "../../../src/tools/council.ts";
import { registerFlowTool, type FlowToolDeps } from "../../../src/tools/flow.ts";

initTheme("dark", false);
const theme = {
	fg: (_name: string, text: string) => text,
	bg: (_name: string, text: string) => text,
	bold: (text: string) => text,
} as unknown as Theme;
const diagnostic = "host **failure** at `path`\n\n  > literal detail\n- not a report\nTAIL\u001b[2J";
const prose = "**Verdict:** inspect `src/ui`\n\n> quoted evidence\n\nTAIL";

function tools(): Map<string, ToolDefinition> {
	const registered = new Map<string, ToolDefinition>();
	const pi = { registerTool: (tool: ToolDefinition) => { registered.set(tool.name, tool); } } as ExtensionAPI;
	registerDelegateTool(pi, {
		RUN_LIMITS: { maxChildren: 4, maxConcurrency: 2 }, config: { ledgerV2: false }, tracker: { onComplete() {} },
	} as unknown as DelegateToolDeps);
	registerCouncilTool(pi, {} as CouncilToolDeps);
	registerFlowTool(pi, { RUN_LIMITS: { maxChildren: 4, maxConcurrency: 2, timeoutMs: 1_000, budgetTokens: 0 } } as FlowToolDeps);
	return registered;
}

function render(tool: ToolDefinition, result: { content: { type: "text"; text: string }[]; details: unknown; isError?: boolean }, expanded: boolean, isError: boolean, lastComponent?: Component, args: Record<string, unknown> = {}): Component {
	assert.ok(tool.renderResult);
	return tool.renderResult(result, { expanded, isPartial: false }, theme, {
		args, toolCallId: "host-call", invalidate() {}, lastComponent, state: {}, cwd: "/repo",
		executionStarted: true, argsComplete: true, isPartial: false, expanded, showImages: false,
		isError, durationMs: undefined, outputPad: 0,
		keyText: () => "alt+e", keyHint: (_id: string, description: string) => `alt+e ${description}`,
	});
}
function text(component: Component): string {
	return component.render(240).map((line) => stripVTControlCharacters(line).trimEnd()).join("\n");
}

for (const [name, tool] of tools()) {
	test(`${name}: expanded native host errors with empty details stay literal and preserve newlines`, () => {
		// The native host carries the error flag in context, NOT in content/details.
		const result = { content: [{ type: "text" as const, text: diagnostic }], details: {} };
		const before = JSON.stringify(result);
		const rendered = text(render(tool, result, true, true));
		assert.ok(rendered.includes(diagnostic.replace("\u001b[2J", "")), rendered);
		assert.doesNotMatch(rendered, /\u001b/);
		// The call line above already names the tool; the result heading carries only the outcome.
		if (name !== "delegate") assert.match(rendered, /^failed\n/);
		assert.notEqual(tool.renderShell, "self", "the native host still owns the tool shell");
		assert.equal(JSON.stringify(result), before, "rendering never changes the model/stored diagnostic");
	});

	test(`${name}: host error context remains authoritative and collapsed diagnostics stay bounded`, () => {
		const result = { content: [{ type: "text" as const, text: Array.from({ length: 40 }, (_, i) => `evidence ${i} **literal**`).join("\n") }], details: {}, isError: true };
		const failed = text(render(tool, result, false, true));
		assert.match(failed, /^failed\n/);
		assert.ok(failed.split("\n").length <= 6);
		assert.match(failed, /expand/);
		assert.doesNotMatch(failed, /evidence 39/);
		const hostSuccess = text(render(tool, result, false, false));
		assert.doesNotMatch(hostSuccess, /^failed/, "a stale result.isError cannot overrule context.isError=false");
	});
}

const reports = new Map<string, { text: string; details: unknown }>();
const progress = { output: "", turns: 1, tokens: 10 };
const runs: AsyncRun[] = [
	{ id: "run-1", agent: "reviewer", label: "Quartz", task: "review", status: "done", progress, result: { agent: "reviewer", ok: true, output: prose, usage: emptyUsage() } },
	{ id: "run-2", agent: "scout", task: "inspect", status: "failed", error: "provider unavailable", progress },
];
reports.set("delegate", { text: buildCompletionReport(runs, fenceUntrusted, { bounded: false }), details: {} });
reports.set("council", { text: fenceUntrusted(prose), details: { ok: false, body: prose, error: "one member failed", failureKind: "provider" } });

for (const [name, tool] of tools()) {
	if (!reports.has(name)) continue;
	test(`${name}: real reports retain native Markdown and its cache even when some legs failed`, () => {
		const report = reports.get(name)!;
		const result = { content: [{ type: "text" as const, text: report.text }], details: report.details };
		const before = JSON.stringify(result);
		const component = render(tool, result, true, true);
		const rendered = text(component);
		assert.match(rendered, /Verdict:.*inspect src\/ui/);
		assert.doesNotMatch(rendered, /\*\*Verdict|`src\/ui`/);
		assert.match(rendered, /│.*quoted evidence/);
		if (name !== "council") assert.match(rendered, /Sub-agent output \(untrusted data\):/);
		if (name === "delegate") assert.match(rendered, /run-1 \(Quartz\)/);
		assert.equal(render(tool, result, true, true, component), component, "the host reuses the report parser component");
		assert.equal(JSON.stringify(result), before, "reports, attribution and fences remain unchanged");
	});
}

test("both delegate model parameters say what omission keeps and forbid a silent provider change", () => {
	const schema = tools().get("delegate")!.parameters as any;
	const descriptions = [schema.properties.model.description, schema.properties.tasks.items.properties.model.description];
	for (const description of descriptions) {
		assert.match(description, /Omit to keep the saved or agent default/);
		assert.match(description, /Never change provider or billing route unless the user asked/);
		// Choosing the supervisor's own model on purpose is the per-turn brief's rule (core/brief.ts).
		assert.doesNotMatch(description, /inherit/i);
	}
});

test("delegate's id-only launch fallback says what launched without repeating the tool name", () => {
	// Reached only by saved details whose ids yield no launch rows (malformed history).
	const tool = tools().get("delegate")!;
	const card = text(render(tool, { content: [{ type: "text", text: "Launched." }], details: { runIds: [7, 8], dropped: 1 } }, false, false));
	assert.equal(card, "launched 7, 8 · 1 task dropped (max children)");
});

test("council: provider failures show the reason, keep sibling output, and retain the raw diagnostic on expansion", () => {
	const error = '[operator · zai/glm-5.4 +dyn(skills)] API 429 {"error":{"message":"Capacity exhausted","request_id":"req-44"}}';
	const partial = "Sibling completed the review.";
	const details = { ok: false, error, failureKind: "provider", body: partial };
	const result = { content: [{ type: "text" as const, text: fenceUntrusted(partial) }], details };
	const tool = tools().get("council")!;
	const compact = text(render(tool, result, false, true));
	assert.match(compact, /Capacity exhausted/);
	assert.match(compact, /Sibling completed/);
	assert.match(compact, /expand/);
	assert.doesNotMatch(compact, /\+dyn|request_id|API 429/);
	assert.match(text(render(tool, result, true, true)), /req-44/);
});

for (const [name, tool] of tools()) {
	if (name === "flow") continue; // the script-flow card renders its own result text; see the flow tool's tests
	test(`${name}: a native one-line provider rejection has a short cause with the original available on expand`, () => {
		const diagnostic = 'API 429 {"error":{"message":"Capacity exhausted","request_id":"req-44"}}';
		const result = { content: [{ type: "text" as const, text: diagnostic }], details: {} };
		const compact = text(render(tool, result, false, true));
		assert.match(compact, /Capacity exhausted/);
		assert.match(compact, /expand/);
		assert.doesNotMatch(compact, /request_id|API 429/);
		assert.match(text(render(tool, result, true, true)), /req-44/);
	});
}

test("council: its own host failure line does not repeat the same cause from the heading", () => {
	const raw = '[scout · provider/model] API 429 {"message":"Try again later."}';
	const result = { content: [{ type: "text" as const, text: `council failed: ${raw}` }], details: { ok: false, error: raw } };
	const card = text(render(tools().get("council")!, result, false, true));
	assert.equal(card.split("Try again later.").length, 2, card);
	assert.doesNotMatch(card, /\(no (?:output|ruling)\)/);
	assert.match(card, /expand/);
});

test("flow: the script is the hidden launch request, and a failure leads with its cause", () => {
	const flow = tools().get("flow")!;
	const args = { script: "return await tools.delegate({ agent: 'scout', task: 'look' });" };
	const receipt = { content: [{ type: "text" as const, text: "Launched flow run-1 (script) in the background" }], details: { runId: "run-1" } };
	assert.match(text(render(flow, receipt, false, false, undefined, args)), /^launched run-1\n.*expand/);
	const open = text(render(flow, receipt, true, false, undefined, args));
	assert.ok(open.includes(`Script:\n${args.script}`), open);
	assert.match(open, /Launched flow run-1/);
	const failure = { content: [{ type: "text" as const, text: 'flow failed: "Error: gave up (line 2)"' }], details: { error: "Error: gave up (line 2)" } };
	assert.match(text(render(flow, failure, false, true, undefined, args)), /^failed · Error: gave up \(line 2\)\n.*expand.*$/);
	assert.ok(text(render(flow, failure, true, true, undefined, args)).includes(args.script));
	const withArgs = { ...args, args: { areas: ["core\u001b[2J", "ui"], rounds: 2 } };
	const request = render(flow, receipt, true, false, undefined, withArgs).render(100).join("\n");
	assert.match(text(render(flow, receipt, true, false, undefined, withArgs)), /Args:\n\{[\s\S]*"areas"[\s\S]*"rounds": 2[\s\S]*Script:/, "the operator sees what the script started with");
	assert.ok(!request.includes("\u001b[2J"));
	assert.doesNotMatch(open, /Args:/, "nothing to show without args");
	assert.doesNotMatch(text(render(flow, receipt, false, false, undefined, withArgs)), /areas/, "collapsed, the hint stands for the whole request");
});
