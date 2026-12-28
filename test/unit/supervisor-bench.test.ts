import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { fauxProvider, type AssistantMessage, type JsonObject, type Message, type Tool } from "@earendil-works/pi-ai";
import { GRANTS, pairedSchedule, projectLoadout, inspectProposal, measureProposals, pinToolDeclarations, runSupervisorBench } from "../../scripts/supervisor-bench.ts";
import * as delegate from "../../src/tools/delegate.ts";

const tools: Tool[] = GRANTS.map(name => ({ name, description: "Fixture declaration", parameters: {
	type: "object", ...(name === "delegate" ? { properties: { agent: { type: "string" }, task: { type: "string" },
		brief: { type: "object" } }, required: ["agent", "task"] } : {}),
} }));
const sections = {
	preamble: "Fixture supervisor", docs: "C:/private/installation", cwd: "C:/private/workspace",
	model: "Fixture model identity", persona_clock: "Started 2030-10-11T12:13:14Z",
	persona_runtime: "<persona_runtime>Standing guidance</persona_runtime>",
	persona_delegation: "<persona_delegation>\n- scout (read only)\n</persona_delegation>",
};
const transcript = (patch: Record<string, string> = {}): Message[] => [
	{ role: "system", content: "", sections: { ...sections, ...patch }, timestamp: 123, toolsAdded: tools },
	{ role: "user", content: "PRIVATE_HISTORY", timestamp: 456 },
];
const loadout = { ...projectLoadout(transcript(), "off"), briefRequired: true, delegate };
const model = { ...fauxProvider({ provider: "supervisor-bench-test", models: [{ id: "local" }] }).getModel(),
	cost: { input: 1, output: 1, cacheRead: 0.1, cacheWrite: 1 } };
function response(content: AssistantMessage["content"] = [{ type: "text", text: "43" }]): AssistantMessage {
	return { role: "assistant", content, api: model.api, provider: model.provider, model: model.id, timestamp: 789,
		stopReason: content.some(c => c.type === "toolCall") ? "toolUse" : "stop", usage: {
			input: 20, output: 3, cacheRead: 1, cacheWrite: 0, totalTokens: 24,
			cost: { input: 0.000020, output: 0.000003, cacheRead: 0.0000001, cacheWrite: 0, total: 0.0000231 },
		} };
}
const proposal = (name: string, args: JsonObject = {}) => ({ type: "toolCall" as const, id: "PRIVATE_CALL_ID", name, arguments: args });

test("pairs all five profiles and five fixtures once, reversing arm order on alternating pairs", () => {
	const pairs = pairedSchedule();
	assert.equal(pairs.length, 25);
	assert.equal(new Set(pairs.map(p => `${p.profile}/${p.fixture.id}`)).size, 25);
	assert.deepEqual([...new Set(pairs.map(p => p.profile))].sort(), ["audit", "data", "dev", "off", "researcher"]);
	for (const [i, pair] of pairs.entries()) assert.deepEqual(pair.arms, i % 2 ? ["candidate", "baseline"] : ["baseline", "candidate"]);
	// Global alternation alone can put a particular task first in the
	// same arm five times. Each profile and fixture must see both orders.
	for (const axis of [(p: typeof pairs[number]) => p.profile, (p: typeof pairs[number]) => p.fixture.id]) {
		for (const key of new Set(pairs.map(axis))) {
			const group = pairs.filter(pair => axis(pair) === key);
			const first = group.filter(pair => pair.arms[0] === "baseline").length;
			assert.equal(group.length, 5);
			assert.ok(first === 2 || first === 3, `${key}: baseline first ${first}/5 times`);
		}
	}
	const fixtures = new Map(pairs.map(p => [p.fixture.id, p.fixture.prompt]));
	assert.ok(fixtures.get("explicit")?.startsWith(fixtures.get("divisible")!));
	assert.notEqual(fixtures.get("explicit"), fixtures.get("divisible"));
});

test("projects current sections and the exact grant, not cold-start metadata or history", () => {
	const captured = loadout.systemPrompt;
	assert.match(captured, /Fixture supervisor.*Standing guidance/s);
	assert.doesNotMatch(captured, /private|2030|Fixture model|PRIVATE_HISTORY/i);
	assert.deepEqual(loadout.tools, tools);
	assert.throws(() => projectLoadout(transcript({ project_context: "PRIVATE" }), "off"), /section/);
	assert.throws(() => projectLoadout(transcript({ persona_runtime: "Read C:\\private\\notes" }), "off"), /local data/);
	assert.throws(() => projectLoadout(transcript({ persona_runtime: "Read /home/operator/notes" }), "off"), /local data/);
	assert.throws(() => projectLoadout(transcript({ persona_runtime: "Start: 2030-10-11T12:13:14Z" }), "off"), /local data/);
	assert.throws(() => projectLoadout(transcript(), "dev"), /profile/);
	assert.throws(() => projectLoadout(transcript().slice(1), "off"), /system/);
	assert.throws(() => projectLoadout([...transcript(), { role: "system", content: "", timestamp: 0,
		toolsRemoved: [{ name: "delegate" }] }], "off"), /grant/);
});

test("holds wire descriptions fixed but rejects schema drift", () => {
	const candidate = tools.map(tool => tool.name === "delegate" ? { ...tool, description: "Different prose" } : tool);
	assert.deepEqual(pinToolDeclarations(tools, candidate), { tools, pinnedDescriptions: ["delegate"] });
	const fieldHelp = tools.map(tool => tool.name === "delegate"
		? { ...tool, parameters: { ...tool.parameters, description: "Nested prose" } } : tool);
	assert.deepEqual(pinToolDeclarations(tools, fieldHelp), { tools, pinnedDescriptions: ["delegate"] });
	assert.throws(() => pinToolDeclarations(tools, candidate.map(tool => tool.name === "delegate" ? { ...tool, parameters: {} } : tool)), /schemas/);
});

test("routing, SDK validation and brief completeness are independent and redact all proposal data", () => {
	const baseArgs = { agent: "scout", task: "PRIVATE_TEXT" };
	const brief = { objective: "Count", scopeRoe: "Read only", position: "No previous work",
		constraints: ["No edits"], requiredArtifacts: ["Count"], stopConditions: ["Count verified"] };
	const inspect = (msg: AssistantMessage, required = true) => inspectProposal({ ...loadout, briefRequired: required }, msg);
	const missing = inspect(response([proposal("delegate", baseArgs)]));
	assert.equal(missing.route, "delegate");
	assert.deepEqual(missing.calls, [{ tool: "delegate", sdkValid: true, decoded: true, workers: 1, briefRequired: true, briefComplete: false }]);
	const complete = inspect(response([proposal("delegate", { ...baseArgs, brief })]));
	assert.equal(complete.calls[0]?.briefComplete, true);
	assert.equal(inspect(response([proposal("delegate", baseArgs)]), false).calls[0]?.briefComplete, undefined);
	const invalid = inspect(response([proposal("read"), proposal("delegate", { agent: 123 }), proposal("PRIVATE_TOOL")]));
	assert.equal(invalid.route, "direct-tool");
	assert.deepEqual(invalid.calls.map(c => [c.tool, c.sdkValid, c.briefComplete]), [["read", true, undefined], ["delegate", false, undefined], ["other", false, undefined]]);
	assert.equal(inspect(response([proposal("council")])).route, "council");
	assert.equal(inspect(response([])).route, "none");
	assert.equal(inspect(response()).route, "direct-response");
	assert.doesNotMatch(JSON.stringify({ missing, complete, invalid }), /PRIVATE/);
});

test("uses only one fresh request per arm; stops on missing metering, error, budget, or wrong pin", async () => {
	const panel = { baseline: () => loadout, candidate: () => loadout };
	let calls = 0;
	const measured = await measureProposals(panel, model, async (pin, context, options) => {
		assert.equal(pin, model);
		const pair = pairedSchedule()[Math.floor(calls / 2)]!;
		assert.deepEqual(context.messages, [{ role: "user", content: pair.fixture.prompt, timestamp: 0 }]);
		assert.equal(options?.maxRetries, 0);
		assert.equal(options?.cacheRetention, "none");
		assert.equal(options?.sessionId, undefined);
		assert.equal(options?.reasoning, "low");
		assert.ok(options?.maxTokens && options.maxTokens <= 1536);
		calls++;
		return response();
	});
	assert.equal(measured.stop, "complete");
	assert.equal(measured.requests, 50);
	assert.equal(measured.completedPairs, 25);
	assert.equal(calls, 50);
	assert.equal(measured.totals.cacheRead, 50);
	assert.equal(measured.totals.cacheWrite, 0);
	assert.ok(measured.totals.estimatedUsd! > 0);
	assert.equal(measured.rows[0]?.simpleExact, true);
	for (const [answer, stop] of [
		[{ ...response(), usage: { ...response().usage, totalTokens: 0 } }, "metering"],
		[{ ...response(), stopReason: "length" }, "response"],
		[{ ...response(), provider: "other" }, "response"],
	] as const) {
		const result = await measureProposals(panel, model, async () => answer);
		assert.equal(result.requests, 1);
		assert.equal(result.completedPairs, 0);
		assert.equal(result.stop, stop);
		assert.equal(result.rows[0]?.route, undefined);
	}
	const failed = await measureProposals(panel, model, async () => { throw new Error("PRIVATE_ERROR"); });
	assert.equal(failed.requests, 1);
	assert.equal(failed.stop, "request");
	assert.doesNotMatch(JSON.stringify(failed), /PRIVATE/);
	calls = 0;
	const expensive = { ...model, cost: { ...model.cost, input: 1000 } };
	const send = async () => { calls++; return response(); };
	assert.equal((await measureProposals(panel, expensive, send)).stop, "cost-limit");
	assert.equal((await measureProposals(panel, model, send, performance.now() - 420_001)).stop, "time-limit");
	assert.equal(calls, 0);
});

test("captures both trusted checkouts through Pi offline without fetches or raw report data", async (t) => {
	const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("network prohibited"); });
	const baseline = fileURLToPath(new URL("../../", import.meta.url));
	const report = await runSupervisorBench(baseline);
	assert.equal(fetch.mock.callCount(), 0);
	assert.equal(report.mode, "offline");
	assert.equal(report.exitCode, 0);
	assert.equal(report.requests, 0);
	assert.equal(report.pairs, 25);
	assert.deepEqual(report.grants, GRANTS);
	assert.equal(report.captures.baseline.length, 5);
	assert.equal(report.captures.candidate.length, 5);
	for (const capture of report.captures.candidate) {
		assert.ok(capture.promptBytes > 0);
		assert.equal(capture.briefRequired, ["dev", "data", "audit"].includes(capture.profile));
	}
	assert.doesNotMatch(JSON.stringify(report), /(?:systemPrompt|workspace|AppData|Sources[\\/]|C:[\\/])/i);
});
