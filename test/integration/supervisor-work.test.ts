import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { AgentSession, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { outcomeCases } from "../../scripts/lib/supervisor-outcomes.ts";
import { allowedProposal, outcomePanel } from "../../scripts/supervisor-work.ts";

test("the work panel permits only its synthetic documents and bounded, local read-only assignments", () => {
	const ok = (name: string, args: Parameters<typeof fauxToolCall>[1], worker = false) =>
		allowedProposal(fauxToolCall(name, args), ["tickets.txt"], worker);
	assert.ok(ok("read", { path: "./tickets.txt" }, true));
	for (const path of ["../tickets.txt", "/tickets.txt", "not-listed.txt", "tickets.txt/.."]) assert.ok(!ok("read", { path }));
	const leg = { agent: "scout", task: "Check tickets", tools: ["read"] };
	assert.ok(ok("delegate", { tasks: [leg, leg] }));
	assert.ok(!ok("delegate", leg, true));
	assert.ok(!ok("delegate", { tasks: [leg, leg, leg, leg] }));
	for (const override of [{ tools: ["bash"] }, { agent: "unknown" }, { mcp: true }, { model: "another/model" },
		{ role: "unexpected" }, { verification: { command: "true" } }, { isolation: "worktree" }]) {
		assert.ok(!ok("delegate", { ...leg, ...override }));
		assert.ok(!ok("delegate", { tasks: [leg, { ...leg, ...override }] }));
	}
	assert.ok(!ok("write", { path: "tickets.txt", content: "x" }));
});

test("scripted closeouts use the same read evidence and wait for actual worker delivery", { timeout: 60_000 }, async t => {
	const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Offline only"); });
	const report = await outcomePanel();
	assert.equal(report.exitCode, 0);
	assert.equal(fetch.mock.callCount(), 0);
	assert.equal(report.trials.length, 32);
	for (const row of report.trials) {
		assert.equal(row.status, "accepted");
		assert.equal(row.estimatedUsd, null);
		assert.equal(row.workerRequests, row.arm === "explicit" ? 2 : 0);
		assert.equal(row.proposed, row.arm === "explicit" ? 1 : 0);
		assert.equal(row.delivered, row.proposed);
		assert.equal(row.refused, 0);
		assert.deepEqual(row.runtimeReadErrors, { supervisor: 0, worker: 0 });
		assert.equal(row.delegateErrors, 0);
		assert.equal(row.requests, row.workerRequests + 2);
		assert.ok(row.verdict?.evidence && row.verdict.format && row.verdict.correct);
	}
	assertPairedOrder(report, 1, 2);
});

function assertPairedOrder(report: Awaited<ReturnType<typeof outcomePanel>>, first: number, second: number) {
	const order = (seed: number, fixture: string) => report.trials.filter(row => row.seed === seed && row.fixture === fixture).map(row => row.arm);
	for (const fixture of ["independent", "serial"]) assert.deepEqual(order(second, fixture), order(first, fixture).reverse());
	assert.deepEqual(order(first, "serial"), order(first, "independent").reverse());
}

test("the countercheck crosses records with the opposite advice and keeps the common arms", { timeout: 60_000 }, async () => {
	const report = await outcomePanel(undefined, true);
	assert.equal(report.exitCode, 0);
	assert.equal(report.plannedTrials, 16);
	assert.equal(report.trials.length, report.plannedTrials);
	for (const seed of [0, 3]) for (const fixture of ["independent", "serial"]) {
		const rows = report.trials.filter(row => row.fixture === fixture && row.seed === seed);
		assert.deepEqual(rows.map(row => row.arm).sort(), ["data", "explicit", "off", "pi"]);
		assert.ok(rows.every(row => row.status === "accepted" && row.verdict?.wrongFields.length === 0));
	}
	assertPairedOrder(report, 0, 3);
});

const privateText = "private-sentinel";
const assignment = (task = "Check one source") => ({ agent: "scout", task });
const delegate = (task?: string) => fauxToolCall("delegate", assignment(task));
const toolReply = (...calls: ReturnType<typeof fauxToolCall>[]) => fauxAssistantMessage(calls, { stopReason: "toolUse" });

type Reply = ReturnType<typeof fauxAssistantMessage>;
async function replay(t: TestContext, responses: (Reply | (() => Promise<Reply>))[], prices: number[] = []) {
	const model = fauxProvider({ provider: "closeout-test", models: [{ id: "reader" }] }).getModel();
	const physical = ModelRuntime.prototype.getPhysicalModel;
	t.mock.method(ModelRuntime.prototype, "getPhysicalModel", function (this: ModelRuntime, provider: string, id: string) {
		return provider === model.provider && id === model.id ? model : physical.call(this, provider, id);
	});
	const fetch = t.mock.method(globalThis, "fetch", async () => { throw new Error("Offline only"); });
	let attempts = 0;
	const readExposure: boolean[] = [];
	t.mock.method(ModelRuntime.prototype, "completeSimple", async (...args: Parameters<ModelRuntime["completeSimple"]>) => {
		assert.equal(args[0], model);
		readExposure.push(args[1].messages.some(m => m.role === "toolResult" && m.toolName === "read" && !m.isError));
		const i = attempts++;
		const step = responses[i];
		if (!step) throw new Error(privateText);
		const response = typeof step === "function" ? await step() : step;
		const price = prices[i] ?? 0.125;
		return { ...response, model: model.id, provider: model.provider, usage: {
			input: 2, output: 1, totalTokens: 3, cacheRead: 0, cacheWrite: 0,
			cost: { input: price / 2, output: price / 2, cacheRead: 0, cacheWrite: 0, total: price },
		} };
	});
	const report = await outcomePanel({ provider: model.provider, id: model.id });
	assert.equal(fetch.mock.callCount(), 0);
	assert.equal(report.requests, attempts);
	assert.doesNotMatch(JSON.stringify(report), new RegExp(privateText));
	const row = report.trials[0]!;
	assert.equal(row.arm, "explicit");
	return { report, row, readExposure };
}

test("a supervisor fixture refusal rejects the entire reply and records every proposed leg", async t => {
	const { report, row } = await replay(t, [toolReply(delegate(), fauxToolCall("read", { path: `../${privateText}.txt` }), delegate())]);
	assert.deepEqual([row.status, row.error, row.proposed, row.delivered, row.refused, row.delegateErrors],
		["rejected", "fixture-supervisor", 2, 0, 1, 0]);
	assert.equal(row.verdict, undefined);
	assert.deepEqual(row.runtimeReadErrors, { supervisor: 0, worker: 0 });
	assert.equal(row.requests, 1);
	assert.equal(row.workerRequests, 0);
	assert.equal(row.estimatedUsd, 0.125);
	assert.equal(report.requests, 2);
	assert.equal(report.knownUsd, 0.125);
	assert.equal(report.trials[1]?.error, "transport-request");
	assert.equal(report.trials[1]?.estimatedUsd, null);
});

test("a refused worker cannot turn a partial batch into deliveries or erase an earlier complete delivery", async t => {
	const { report, row } = await replay(t, [toolReply(delegate()), fauxAssistantMessage(privateText),
		toolReply(fauxToolCall("delegate", { tasks: [assignment("First"), assignment("Second")], concurrency: 1 })),
		fauxAssistantMessage(privateText), toolReply(fauxToolCall("read", { path: `../${privateText}.txt` }))]);
	assert.deepEqual([row.status, row.error, row.proposed, row.delivered, row.refused, row.delegateErrors],
		["rejected", "fixture-worker", 3, 1, 1, 1]);
	assert.equal(row.verdict, undefined);
	assert.deepEqual(row.runtimeReadErrors, { supervisor: 0, worker: 0 });
	assert.equal(row.requests, 5);
	assert.equal(row.workerRequests, 3);
	assert.equal(row.estimatedUsd, 0.625);
	assert.equal(report.knownUsd, 0.625);
});

test("the worker cap applies cumulatively to otherwise valid delegation calls", async t => {
	const batch = () => toolReply(fauxToolCall("delegate", { tasks: [assignment("First"), assignment("Second")], concurrency: 1 }));
	const { row } = await replay(t, [batch(), fauxAssistantMessage(privateText), fauxAssistantMessage(privateText), batch()]);
	assert.deepEqual([row.status, row.error, row.proposed, row.delivered, row.refused, row.delegateErrors],
		["rejected", "fixture-supervisor", 4, 2, 1, 0]);
	assert.equal(row.requests, 4);
	assert.equal(row.workerRequests, 2);
});

test("a native delegate error is not a fixture refusal or a delivery", async t => {
	const { report, row } = await replay(t, [toolReply(fauxToolCall("delegate", { ...assignment(), brief: privateText }))]);
	assert.deepEqual([row.status, row.error, row.proposed, row.delivered, row.refused, row.delegateErrors],
		["error", "delegate", 1, 0, 0, 1]);
	assert.equal(row.workerRequests, 0);
	assert.equal(row.estimatedUsd, 0.125);
	assert.equal(report.requests, 1);
	assert.equal(report.exitCode, 1);
});

test("truncation preserves metering and earlier deliveries and stops the panel", async t => {
	const { report, row } = await replay(t, [toolReply(delegate()), fauxAssistantMessage(privateText),
		fauxAssistantMessage(outcomeCases(1)[0]!.expected, { stopReason: "length", errorMessage: privateText })]);
	assert.deepEqual([row.status, row.error, row.proposed, row.delivered, row.refused, row.delegateErrors],
		["error", "transport-length", 1, 1, 0, 0]);
	assert.equal(row.verdict, undefined);
	assert.equal(report.trials.length, 1);
	assert.equal(report.exitCode, 1);
	assert.equal(report.requests, 3);
	assert.equal(report.knownUsd, 0.375);
	assert.equal(row.estimatedUsd, report.knownUsd);
	assert.deepEqual(row.usage, { input: 6, output: 3, cacheRead: 0, cacheWrite: 0 });
});

test("the cumulative cost gate excludes undispatched evidence without losing delivery or charges", async t => {
	const { report, row, readExposure } = await replay(t, [toolReply(delegate()), fauxAssistantMessage(privateText),
		toolReply(fauxToolCall("read", { path: "tickets.txt" }))], [0.125, 0.125, 1]);
	assert.deepEqual([row.status, row.error, row.proposed, row.delivered, row.refused, row.delegateErrors],
		["error", "budget", 1, 1, 0, 0]);
	assert.equal(report.trials.length, 1);
	assert.equal(report.exitCode, 1);
	assert.equal(report.requests, 3);
	assert.equal(report.knownUsd, 1.25);
	assert.equal(row.estimatedUsd, report.knownUsd);
	assert.deepEqual(row.usage, { input: 6, output: 3, cacheRead: 0, cacheWrite: 0 });
	assert.deepEqual(row.runtimeReadErrors, { supervisor: 0, worker: 0 });
	assert.deepEqual(readExposure, [false, false, false]);
	assert.equal(row.firstEvidenceMs, null);
});

test("admitted complete-source evidence is timed at dispatch and survives a later budget gate", async t => {
	const now = performance.now.bind(performance);
	let responseTime = 0;
	t.mock.method(performance, "now", () => now() + responseTime);
	const { report, row, readExposure } = await replay(t, [toolReply(delegate()),
		toolReply(fauxToolCall("read", { path: "tickets.txt" })), async () => {
			responseTime += 1_000;
			return fauxAssistantMessage("Checked the record.");
		}, toolReply(fauxToolCall("read", { path: "tickets.txt" }))], [0.125, 0.125, 0.125, 1]);
	assert.deepEqual([row.status, row.error, row.proposed, row.delivered, row.refused, row.delegateErrors],
		["error", "budget", 1, 1, 0, 0]);
	assert.deepEqual(readExposure, [false, false, true, false]);
	assert.equal(report.requests, 4);
	assert.equal(report.knownUsd, 1.375);
	assert.equal(row.estimatedUsd, report.knownUsd);
	assert.deepEqual(row.usage, { input: 8, output: 4, cacheRead: 0, cacheWrite: 0 });
	assert.deepEqual(row.runtimeReadErrors, { supervisor: 0, worker: 0 });
	assert.notEqual(row.firstEvidenceMs, null);
	assert.ok(row.firstEvidenceMs! <= row.durationMs - responseTime, "evidence is timed before the delayed response, not at settlement");
});

test("wrong arithmetic reports only expected field names without echoing the answer", async t => {
	const fixture = outcomeCases(1)[0]!;
	const { row } = await replay(t, [toolReply(...fixture.required.map(path => fauxToolCall("read", { path }))),
		fauxAssistantMessage(fixture.expected.replace(/^tickets=.*/m, "tickets=1").replace(/^total=.*/m, `total=${privateText}`))]);
	assert.equal(row.status, "rejected");
	assert.equal(row.error, undefined);
	assert.deepEqual(row.verdict?.wrongFields, ["tickets", "total"]);
	assert.equal(row.verdict?.evidence, true);
	assert.equal(row.verdict?.correct, false);
});

const fixture = outcomeCases(1)[0]!;
const [source, other, ...rest] = fixture.required as [string, string, ...string[]];
const read = (path: string, range = {}) => fauxToolCall("read", { path, ...range });
const correct = () => fauxAssistantMessage(fixture.expected);
const pages = (path: string) => [read(`./${path}`, { offset: "2" }), read(path, { limit: 1 })];

test("exact complete native pages count from both worker and supervisor", async t => {
	const { row } = await replay(t, [toolReply(delegate()), toolReply(...pages(source)), fauxAssistantMessage("Checked the first record."),
		toolReply(...[other, ...rest].flatMap(pages)), correct()]);
	assert.equal(row.status, "accepted", JSON.stringify(row));
	assert.deepEqual(row.verdict, { correct: true, evidence: true, format: true, accepted: true, wrongFields: [] });
	assert.equal(row.delivered, 1);
	assert.notEqual(row.firstEvidenceMs, null);
});

for (const [label, reads] of [
	["partial", [read(source, { limit: 2 })]],
	["gapped", [read(source, { limit: 2 }), read(source, { offset: 4 })]],
	["failed", [read(source, { limit: 2 }), read(source, { offset: { invalid: true } })]],
] as const) test(`${label} pages do not establish full source coverage`, async t => {
	const { row } = await replay(t, [toolReply(delegate()), fauxAssistantMessage("No additional evidence."),
		toolReply(...reads, ...[other, ...rest].map(path => read(path))), correct()]);
	assert.equal(row.status, "rejected");
	assert.deepEqual(row.verdict, { correct: true, evidence: false, format: true, accepted: false, wrongFields: ["sources"] });
	assert.deepEqual(row.runtimeReadErrors, { supervisor: Number(label === "failed"), worker: 0 });
	assert.equal(row.refused, 0);
});

test("exact bytes from another fixture path are not evidence for the requested file", async t => {
	const { row } = await replay(t, [toolReply(delegate()), fauxAssistantMessage("No additional evidence."), async () => {
		const cwd = join(process.env.PI_AGENT_DIR!, "..", "work");
		await writeFile(join(cwd, source), fixture.files[other]!);
		await writeFile(join(cwd, other), fixture.files[source]!);
		return toolReply(...fixture.required.map(path => read(path)));
	}, correct()]);
	assert.equal(row.status, "rejected");
	assert.deepEqual(row.verdict, { correct: true, evidence: false, format: true, accepted: false, wrongFields: ["sources"] });
	assert.equal(row.refused, 0);
});

test("a correct answer after worker and supervisor read errors is not a clean acceptance", async t => {
	const { row } = await replay(t, [toolReply(delegate()), toolReply(read(source, { offset: { invalid: true } })),
		toolReply(read(source)), fauxAssistantMessage("Checked the first record."), toolReply(read(other, { offset: 999 })),
		toolReply(...[other, ...rest].map(path => read(path))), correct()]);
	assert.equal(row.status, "rejected");
	assert.deepEqual(row.verdict, { correct: true, evidence: true, format: true, accepted: true, wrongFields: [] });
	assert.deepEqual(row.runtimeReadErrors, { supervisor: 1, worker: 1 });
	assert.equal(row.refused, 0);
	assert.equal(row.delivered, 1);
	assert.equal(row.delegateErrors, 0);
});

for (const actor of ["supervisor", "worker"] as const) test(`a terminal ${actor} read error is counted without a later model request`, async t => {
	const subscribe = AgentSession.prototype.subscribe;
	let aborted = 0;
	t.mock.method(AgentSession.prototype, "subscribe", function (this: AgentSession, listener: Parameters<AgentSession["subscribe"]>[0]) {
		return subscribe.call(this, event => {
			if (event.type === "tool_execution_end" && event.toolName === "read" && event.isError) {
				aborted++;
				this.agent.abort();
			}
			listener(event);
		});
	});
	const { report, row } = await replay(t, [ ...(actor === "worker" ? [toolReply(delegate())] : []),
		toolReply(read(source, { offset: { invalid: true } })) ]);
	assert.equal(aborted, 1, "Pi must emit the error and abort before dispatching another reader request");
	assert.equal(report.requests, actor === "worker" ? 2 : 1);
	assert.equal(row.status, "error");
	assert.equal(row.verdict, undefined);
	assert.equal(row.refused, 0);
	assert.deepEqual(row.runtimeReadErrors, { supervisor: Number(actor === "supervisor"), worker: Number(actor === "worker") });
});
