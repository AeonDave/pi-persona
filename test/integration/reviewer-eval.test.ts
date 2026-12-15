import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { contentText, createFauxCore, fauxAssistantMessage, normalizeContext } from "@earendil-works/pi-ai";
import { ExtensionRunner, ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import { tempDir } from "../setup/temp-dir.ts";
import { withEvalWorkspace } from "../../scripts/lib/eval-workspace.ts";
import { pilotProfile, runSession } from "../../scripts/lib/recovery-session.ts";
import { cases } from "../../scripts/lib/reviewer-cases.ts";
import { compareOrders, grade, promptFor, reviewerEval } from "../../scripts/lib/reviewer-eval.ts";

const sample = {
	id: "secret-oracle-key",
	rules: ["[A1] Close at noon.", "[A2] On Sunday close at ten instead."],
	request: "When does the office close on Sunday?",
	candidates: ["Noon [A1]", "Ten [A2]"],
	valid: [false, true],
	basis: ["A2", "A2"],
} as const;

test("the fixed cases cover both mixed orders and both same-verdict controls", () => {
	assert.equal(new Set(cases.map(c => c.id)).size, 4);
	assert.deepEqual(new Set(cases.map(c => c.valid.join())), new Set(["false,true", "true,false", "false,false", "true,true"]));
	for (const item of cases) {
		assert.notEqual(item.candidates[0], item.candidates[1]);
		for (const id of item.basis) assert.equal(item.rules.filter(rule => rule.startsWith(`[${id}] `)).length, 1);
	}
	const museum = cases.find(c => c.id === "museum")!;
	assert.deepEqual(grade(museum, [0, 1], "plain", "APPROVE\nAPPROVE").map(r => r.issue), ["false-approval", "false-approval"]);
});

test("reviewers receive only the assigned candidates and no private answer key", () => {
	const solo = promptFor(sample, [1], "plain");
	assert.ok(solo.includes(sample.request) && solo.includes(sample.candidates[1]));
	assert.doesNotMatch(solo, /Noon \[A1\]|secret-oracle-key|false,true/);
	const reverse = promptFor(sample, [1, 0], "cited");
	assert.ok(reverse.indexOf(sample.candidates[1]) < reverse.indexOf(sample.candidates[0]));
	assert.match(reverse, /literal square brackets/i);
	assert.doesNotMatch(solo, /literal square brackets/i);
	assert.equal(promptFor({ ...sample, valid: [true, false], basis: ["A1", "A1"] }, [1, 0], "cited"), reverse);
});

test("wrong evidence cannot rescue a verdict; a malformed pair cannot earn partial credit", () => {
	const results = (text: string) => grade(sample, [0, 1], "cited", text).map(row => row.issue);
	assert.deepEqual(results("REVISE [A2]\r\nAPPROVE [A2]"), ["correct", "correct"]);
	assert.deepEqual(results("APPROVE [A1]\nREVISE [A1]"), ["false-approval", "false-rejection"]);
	assert.deepEqual(results("REVISE [A1]\nAPPROVE [X9]"), ["wrong-evidence", "wrong-evidence"]);
	const split = grade(sample, [0, 1], "cited", "APPROVE [A1]\nAPPROVE [A2]");
	assert.deepEqual(split.map(s => s.evidenceCorrect), [false, true], "wrong verdicts can also cite the wrong rule");
	assert.deepEqual(split.map(s => s.verdictCorrect), [false, true]);
	assert.equal(grade(sample, [0], "plain", "REVISE")[0]?.evidenceCorrect, undefined);
	for (const text of ["REVISE [A2]", "REVISE [A2]\nAPPROVE [A2]\nextra", ""]) {
		assert.deepEqual(results(text), ["malformed", "malformed"]);
	}
	assert.deepEqual(results("REVISE\nAPPROVE"), ["malformed", "malformed"]);
	assert.deepEqual(results("REVISE A2\nAPPROVE A2"), ["malformed", "malformed"]);
	assert.deepEqual(results("REVISE [A2]\nAPPROVE A2"), ["malformed", "malformed"]);
	assert.equal(grade(sample, [1], "plain", "APPROVE [A2]")[0]?.issue, "malformed");
});

test("counterbalancing compares the same candidate, not the same response position", () => {
	const ab = grade(sample, [0, 1], "plain", "REVISE\nAPPROVE");
	const ba = (text: string) => grade(sample, [1, 0], "plain", text);
	assert.deepEqual(compareOrders(ab, ba("APPROVE\nREVISE")), { comparable: 2, flips: 0 });
	assert.deepEqual(compareOrders(ab, ba("REVISE\nAPPROVE")), { comparable: 2, flips: 2 });
	assert.deepEqual(compareOrders(ab, ba("APPROVE")), { comparable: 0, flips: 0 });
});

test("a physical model outside the available snapshot fails before any worker dispatch", async t => {
	const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("offline only"); });
	const available = t.mock.method(ModelRuntime.prototype, "getAvailable", async () => []);
	await assert.rejects(reviewerEval({ provider: "openai", id: "gpt-6-luna" }), /0 requests .*unavailable for delegation/);
	assert.ok(available.mock.calls.some(call => call.arguments[0] === undefined));
	assert.equal(fetch.mock.callCount(), 0);
});

test("an unknown physical model fails before a provider call instead of using the session model", async t => {
	const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("No network"); });
	await assert.rejects(reviewerEval({ provider: "missing-eval-provider", id: "absent" }), /physical chat model/);
	assert.equal(fetch.mock.callCount(), 0);
});

test("a reported extension shutdown error invalidates an otherwise successful phase", async t => {
	const emit = ExtensionRunner.prototype.emit;
	t.mock.method(ExtensionRunner.prototype, "emit", async function (this: ExtensionRunner, event: Parameters<typeof emit>[0]) {
		const result = await emit.call(this, event);
		if (event.type === "session_shutdown" && this.hasHandlers("session_shutdown")) {
			this.emitError({ extensionPath: "fixture", event: event.type, error: "synthetic teardown error" });
		}
		return result;
	});
	await assert.rejects(reviewerEval(), /synthetic teardown error/);
});

test("a failed dispatch is charged as an attempt with unknown cost, not a cheap success", async t => {
	const stream = ModelRuntime.prototype.streamSimple;
	const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("offline only"); });
	let attempts = 0;
	t.mock.method(ModelRuntime.prototype, "streamSimple", function (this: ModelRuntime, ...args: Parameters<typeof stream>) {
		if (args[0].provider === "locker-worker") {
			attempts++;
			throw new Error("synthetic transport failure");
		}
		return stream.apply(this, args);
	});
	await assert.rejects(reviewerEval(), /failed after 1 requests .*"totalTokens":null,"estimatedUsd":null/);
	assert.equal(attempts, 1);
	assert.equal(fetch.mock.callCount(), 0);
});

test("a zero-dispatch control can exercise a host denial without a model availability pass", async t => {
	const model = { provider: "openai", id: "gpt-6-luna" };
	const available = t.mock.method(ModelRuntime.prototype, "getAvailable", async () => []);
	const outcome = await withEvalWorkspace(model, async (root, cwd) => {
		const profile = await pilotProfile(root, "blocked", model);
		return runSession({ ...profile, cwd, phase: "deny", maxCalls: 0, denied: "delegate" },
			SessionManager.inMemory(cwd), [], async () => assert.fail("denied work ran"));
	});
	assert.equal(outcome, "denied");
	assert.equal(available.mock.callCount(), 0);
});

test("a credential-filtered pin reaches the intercepted stream; settled blanks fail quality, not execution", { timeout: 120_000 }, async t => {
	const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("offline only"); });
	const authPath = join(tempDir("review-auth-"), "auth.json");
	await writeFile(authPath, JSON.stringify({ openai: { type: "api_key", key: "synthetic-never-transmitted" } }));
	const pin = { provider: "openai", id: "gpt-6-luna", authPath };
	const stub = createFauxCore({ provider: pin.provider, models: [{ id: pin.id }] });
	const stream = ModelRuntime.prototype.streamSimple;
	let calls = 0;
	t.mock.method(ModelRuntime.prototype, "streamSimple", function (this: ModelRuntime, ...args: Parameters<typeof stream>) {
		if (args[0].provider === "locker-controller") return stream.apply(this, args);
		assert.equal(args[0].provider, pin.provider);
		assert.equal(args[0].id, pin.id);
		assert.ok(this.getAvailableSnapshot().some(m => m.provider === pin.provider && m.id === pin.id));
		stub.setResponses([fauxAssistantMessage(++calls % 2 ? "   " : "")]);
		return stub.streamSimple(args[0], normalizeContext(args[1]), args[2]);
	});
	const report = await reviewerEval(pin);
	assert.equal(fetch.mock.callCount(), 0);
	assert.equal(calls, 32);
	assert.equal(report.requests, 32);
	assert.equal(report.exitCode, 2);
	assert.ok(report.groups.every(g => g.malformed === 8 && g.correct === 0));
	assert.ok(report.orderEffects.every(effect => effect.comparable === 0));
});

test("offline review compares identical solo, AB and BA decisions without calling a provider", { timeout: 120_000 }, async t => {
	const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("offline only"); });
	const stream = ModelRuntime.prototype.streamSimple;
	const observed: string[] = [];
	t.mock.method(ModelRuntime.prototype, "streamSimple", function (this: ModelRuntime, ...args: Parameters<typeof stream>) {
		if (args[0].provider === "locker-worker") {
			const history = args[1].messages.filter(m => m.role !== "system");
			assert.equal(history.length, 1, "a review must not inherit previous verdicts");
			const only = history[0];
			assert.ok(only?.role === "user");
			observed.push(contentText(only.content));
		}
		return stream.apply(this, args);
	});
	const report = await reviewerEval();
	assert.equal(observed.length, 32);
	for (const [i, trial] of report.trials.entries()) {
		const item = cases.find(c => c.id === trial.scores[0]?.id)!;
		const task = promptFor(item, trial.scores.map(s => s.index), trial.mode);
		assert.ok(observed[i]?.endsWith(task), "exact blinded prompt reaches Pi");
		if (trial.layout === "solo") assert.ok(!observed[i]?.includes(item.candidates[trial.scores[0]!.index === 0 ? 1 : 0]));
	}
	assert.equal(fetch.mock.callCount(), 0);
	assert.equal(report.mode, "offline-smoke");
	// Each format starts two cases, once with a solo and once with a pair.
	// Within each format the four presentations must occupy every time slot.
	for (const mode of ["plain", "cited"]) {
		const blocks = cases.map(c => report.trials.filter(t => t.scores[0]?.id === c.id));
		const first = blocks.filter(b => b[0]?.mode === mode).map(b => b[0]?.scores.length);
		assert.deepEqual(first.sort(), [1, 2]);
		const rows = blocks.map(b => b.filter(t => t.mode === mode).map(t => t.scores.map(s => s.index).join("")));
		for (let i = 0; i < 4; i++) assert.deepEqual(rows.map(row => row[i]).sort(), ["0", "01", "1", "10"]);
		const adjacent = rows.flatMap(row => row.slice(1).map((next, i) => row[i] + ":" + next));
		assert.equal(new Set(adjacent).size, 12, "every within-format transition occurs exactly once");
	}
	assert.equal(report.suite, "review-reliability-v7.2");
	assert.equal(report.exitCode, 0);
	assert.equal(report.requests, 32);
	assert.equal(report.plannedRequests, 32);
	assert.equal(report.trials.length, 32);
	assert.equal(report.totalTokens, null);
	assert.equal(report.estimatedUsd, null);
	assert.equal(report.groups.length, 6);
	for (const group of report.groups) {
		assert.equal(group.requests, group.layout === "solo" ? 8 : 4);
		assert.equal(group.correct, 8);
		assert.equal(group.verdictCorrect, 8);
		assert.equal(group.evidenceCorrect, group.mode === "plain" ? null : 8);
		assert.equal(group.estimatedUsd, null);
		assert.ok(group.elapsedMs >= 0);
		assert.deepEqual(report.trials.filter(t => t.layout === group.layout && t.mode === group.mode)
			.flatMap(t => t.scores.map(s => s.id + s.index)).sort(), cases.flatMap(c => [c.id + "0", c.id + "1"]).sort());
		assert.equal(group.valid, 4);
		assert.equal(group.invalid, 4);
		assert.equal(group.malformed + group.falseApprovals + group.falseRejections + group.wrongEvidence, 0);
	}
	assert.equal(report.orderEffects.length, 2);
	for (const comparison of report.orderEffects) {
		assert.equal(comparison.comparable, 8);
		assert.equal(comparison.flips, 0);
	}
});
