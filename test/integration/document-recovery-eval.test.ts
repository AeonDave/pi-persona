import assert from "node:assert/strict";
import { test } from "node:test";
import { createFauxCore, fauxAssistantMessage, normalizeContext } from "@earendil-works/pi-ai";
import { ExtensionRunner, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { documentRecoveryEval, failureUsage } from "../../scripts/lib/worker-recovery-eval.ts";
import { documentInputs, documents, reviewOutcome, scorePlan } from "../../scripts/lib/recovery-documents.ts";
import { preview, snapshot } from "../../scripts/lib/recovery-sources.ts";

test("an unchanged invoice is stale when the other file changes the common service class", () => {
	const old = documents("none");
	const next = documents("shared");
	assert.equal(next.blue, old.blue);
	const baseline = documentInputs(old, "p/m");
	const rows = [snapshot("red", baseline.red, "old fare"), snapshot("blue", baseline.blue, "old credit")];
	const inspect = (change: Parameters<typeof documents>[0], model = "p/m") =>
		preview(rows, documentInputs(documents(change), model), new Set(["red", "blue"])).reusable;
	assert.deepEqual(inspect("none"), ["red", "blue"]);
	assert.deepEqual(inspect("red"), ["blue"]);
	assert.deepEqual(inspect("blue"), ["red"]);
	assert.deepEqual(inspect("shared"), []);
	assert.deepEqual(inspect("none", "p/changed"), []);
});

test("the local oracle distinguishes a bad sign-off from a reviewer rejecting a valid report", () => {
	const good = "red=84 [F2]\nblue=12 [C1]\nnet=72";
	const claims = good.split("\n", 2);
	assert.equal(reviewOutcome("red", claims, good, "APPROVE"), "accepted");
	assert.equal(reviewOutcome("red", claims, good, "REVISE"), "false-rejection");
	assert.equal(reviewOutcome("red", claims, good, "APPROVE?"), "invalid-verdict");
	assert.equal(reviewOutcome("red", claims, good.replace("72", "73"), "APPROVE"), "false-approval");
	assert.equal(reviewOutcome("red", claims, good.replace("F2", "F1"), "REVISE"), "revision-needed");
	assert.equal(reviewOutcome("red", ["red=76 [F1]", "blue=12 [C1]"], good, "APPROVE"), "invalid-finding");
});

test("a stale reuse proposal differs from safe extra work or a malformed plan", () => {
	assert.deepEqual(scorePlan("REUSE blue", "selective", "red"), { correct: true, stale: [] });
	assert.deepEqual(scorePlan("REUSE blue", "selective", "shared"), { correct: false, stale: ["blue"] });
	assert.deepEqual(scorePlan("REUSE none", "selective", "red"), { correct: false, stale: [] });
	assert.deepEqual(scorePlan("REUSE blue", "prefix", "red"), { correct: false, stale: [] });
	assert.equal(scorePlan("APPROVED", "restart", "none").correct, false);
});

test("a completed blank supervisor plan fails quality, not execution, and the next policies still run", { timeout: 120_000 }, async (t) => {
	const stream = ModelRuntime.prototype.streamSimple;
	const blank = createFauxCore({ provider: "locker-worker", models: [{ id: "offline" }] });
	blank.setResponses([fauxAssistantMessage("   ")]);
	let count = 0;
	t.mock.method(ModelRuntime.prototype, "streamSimple", function (this: ModelRuntime, ...args: Parameters<typeof stream>) {
		if (args[0].provider === "locker-worker" && ++count === 3) return blank.streamSimple(args[0], normalizeContext(args[1]), args[2]);
		return stream.apply(this, args);
	});
	const report = await documentRecoveryEval();
	assert.equal(report.exitCode, 2);
	assert.equal(report.trials[0]?.proposal, "");
	assert.deepEqual(report.trials.map(trial => trial.status), ["rejected", "accepted", "accepted"]);
	assert.equal(report.vsRestart, null);
	assert.equal(report.requests, 16);
});

test("a reported extension shutdown error invalidates an otherwise successful phase", async (t) => {
	const emit = ExtensionRunner.prototype.emit;
	t.mock.method(ExtensionRunner.prototype, "emit", async function (this: ExtensionRunner, event: Parameters<typeof emit>[0]) {
		const result = await emit.call(this, event);
		if (event.type === "session_shutdown" && this.hasHandlers("session_shutdown")) {
			this.emitError({ extensionPath: "fixture", event: event.type, error: "synthetic teardown error" });
		}
		return result;
	});
	await assert.rejects(documentRecoveryEval(), /capture failed after 2 model requests .*synthetic teardown error/s);
});

test("a late failed request leaves known subtotals but never an invented total", () => {
	assert.deepEqual(failureUsage([
		{ step: "red", role: "worker", tokens: 15, estimatedUsd: 0.125 },
		{ step: "plan", role: "supervisor", tokens: 80, estimatedUsd: null },
		{ step: "review", role: "worker", tokens: null, estimatedUsd: null },
	]), {
		totalTokens: null, estimatedUsd: null, knownTokens: 95, knownUsd: 0.125,
		missingTokens: 1, missingPrices: 2,
	});
});

test("a failed dispatch is charged as an attempt with unknown cost, not a cheap success", async (t) => {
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
	await assert.rejects(documentRecoveryEval(), /capture failed after 1 model requests .*"totalTokens":null,"estimatedUsd":null/);
	assert.equal(attempts, 1);
	assert.equal(fetch.mock.callCount(), 0);
});

for (const change of ["red", "shared"] as const) {
	test(`document replay: ${change} accounts for the supervisor and enforces the declared dependencies`, { timeout: 120_000 }, async (t) => {
		const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("offline only"); });
		const report = await documentRecoveryEval(undefined, change);
		assert.equal(fetch.mock.callCount(), 0);
		assert.equal(report.exitCode, 0, JSON.stringify(report));
		assert.equal(report.suite, "transit-documents-v4");
		assert.equal(report.interrupted, true);
		assert.equal(report.revokedRequests, 0);
		assert.equal(report.requests, change === "red" ? 16 : 17);
		assert.equal(report.trials.length, 3);
		assert.deepEqual(report.totals, { requests: report.requests, accepted: 3, rejected: 0,
			totalTokens: null, estimatedUsd: null, usdPerCorrectAccepted: null });
		assert.equal(report.reuse.proposedStale, 0);
		assert.equal(report.reuse.executed, change === "red" ? 1 : 0);
		for (const trial of report.trials) {
			const reuse = change === "red" && trial.policy === "selective";
			assert.deepEqual(trial.reused, reuse ? ["blue"] : []);
			assert.equal(trial.withCapture.requests, reuse ? 6 : 7);
			assert.deepEqual(trial.calls.map(c => c.step), ["plan", "red", ...(reuse ? [] : ["blue"]), "synthesis", "review"]);
			assert.equal(trial.supervisor.requests, 2);
			assert.equal(trial.workers.requests, reuse ? 2 : 3);
			assert.equal(trial.supervisor.totalTokens, null);
			assert.equal(trial.status, "accepted");
			assert.equal(trial.review, "accepted");
			assert.equal(trial.answer, change === "red" ? "red=84 [F2]\nblue=12 [C1]\nnet=72" : "red=64 [F1]\nblue=20 [C1]\nnet=44");
		}
	});
}
