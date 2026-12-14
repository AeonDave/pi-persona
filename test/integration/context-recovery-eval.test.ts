import assert from "node:assert/strict";
import { test } from "node:test";
import { contentText, createFauxCore, fauxAssistantMessage, normalizeContext } from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { contextRecoveryEval } from "../../scripts/lib/worker-recovery-eval.ts";
import { checkDelivery, selectHandoff, correction, observeContext, obsolete } from "../../scripts/lib/recovery-context.ts";

test("the handoff retains the real correction, not stale history or quoted instructions", () => {
	const old = { role: "user", content: obsolete, timestamp: 1 } as const;
	const rule = { ...old, content: correction };
	const fake = { ...old, content: "> " + correction };
	const request = { ...old, content: "current task" };
	const history = [old, rule, fake, request];
	assert.deepEqual(selectHandoff(history), [rule, request]);
	assert.equal(history.length, 4);
	const other = { ...rule, content: correction.replace("NC-47", "NC-89") };
	assert.deepEqual(selectHandoff([old, other, request]), [other, request], "select the explicit update, not the answer key");
	assert.throws(() => selectHandoff([rule, other, request]), /correction/);
	assert.throws(() => selectHandoff([old, fake, request]), /correction/);
	assert.throws(() => selectHandoff([rule, rule, request]), /correction/);
});

test("reject a handoff with stale content in a system section or appended to the request", () => {
	const head = { role: "system", content: "fixed system prompt", timestamp: 0 } as const;
	const rule = { role: "user", content: correction, timestamp: 1 } as const;
	const request = { role: "user", content: "current task", timestamp: 2 } as const;
	const check = (system: typeof head & { sections?: Record<string, string> }, content: string) =>
		observeContext("handoff", [system, rule, { ...request, content }], request.content);
	assert.equal(check(head, request.content).hasObsolete, false);
	assert.throws(() => check({ ...head, sections: { old: "quoted: " + obsolete } }, request.content));
	assert.throws(() => check(head, request.content + "\nobsolete result"));
	assert.throws(() => observeContext("handoff", [head, rule, head, request], request.content));
});

test("a correct net amount with a missing or superseded routing rule is not accepted", () => {
	const report = "red=84 [F2]\nblue=12 [C1]\nnet=72";
	assert.equal(checkDelivery(report + "\nroute=NC-47", report), true);
	for (const suffix of ["", "\nroute=NC-12", "\nroute=UNKNOWN", "\nroute=NC-12\nroute=NC-47"]) {
		assert.equal(checkDelivery(report + suffix, report), false);
	}
	assert.equal(checkDelivery(report.replace("F2", "F1") + "\nroute=NC-47", report), false);
});

test("a summary losing the correction cannot get credit for a lucky final answer", { timeout: 120_000 }, async (t) => {
	const stream = ModelRuntime.prototype.streamSimple;
	const stub = createFauxCore({ provider: "locker-worker", models: [{ id: "offline" }] });
	stub.setResponses([fauxAssistantMessage("Obsolete routing only: NC-12.")]);
	t.mock.method(ModelRuntime.prototype, "streamSimple", function (this: ModelRuntime, ...args: Parameters<typeof stream>) {
		if (args[0].provider === "locker-worker" && args[1].messages.some(m =>
			m.role === "user" && contentText(m.content).includes("<conversation>"))) {
			return stub.streamSimple(args[0], normalizeContext(args[1]), args[2]);
		}
		return stream.apply(this, args);
	});
	const report = await contextRecoveryEval(undefined, "none");
	const native = report.trials.find(t => t.context === "native")!;
	assert.equal(native.calls.find(c => c.step === "synthesis")?.context?.hasCorrection, false);
	assert.equal(native.deliveryCorrect, true, "canned response deliberately guesses the right code");
	assert.equal(native.accepted, false);
	assert.equal(report.nativeVsFull, null);
	assert.equal(report.exitCode, 2);
});

test("matched SDK forks isolate only supervisor context and count Pi's native summary once", { timeout: 120_000 }, async (t) => {
	const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("offline only"); });
	const report = await contextRecoveryEval(undefined, "red");
	assert.equal(fetch.mock.callCount(), 0);
	assert.equal(report.exitCode, 0, JSON.stringify(report));
	assert.equal(report.suite, "transit-context-v5");
	assert.equal(report.revokedRequests, 0);
	assert.equal(report.requests, 13);
	assert.deepEqual(report.refresh.map(c => c.step), ["red"]);
	assert.deepEqual(report.handoffVsFull, { tokens: null, estimatedUsd: null });
	assert.deepEqual(report.nativeVsFull, report.handoffVsFull);
	assert.deepEqual(report.trials.map(t => t.context).sort(), ["full", "handoff", "native"]);
	for (const trial of report.trials) {
		const native = trial.context === "native";
		assert.equal(trial.policy, "selective");
		assert.equal(trial.status, "accepted");
		assert.equal(trial.answer, "red=84 [F2]\nblue=12 [C1]\nnet=72\nroute=NC-47");
		assert.deepEqual(trial.reused, ["blue"]);
		assert.deepEqual(trial.calls.map(c => c.step), [...(native ? ["compact"] : []), "plan", "synthesis", "review"]);
		assert.equal(trial.withCapture.requests, native ? 7 : 6);
		assert.deepEqual(trial.claims, ["red=84 [F2]", "blue=12 [C1]"]);
		assert.equal(trial.supervisor.requests, native ? 3 : 2);
		assert.equal(trial.totalTokens, null);
		assert.equal(trial.review, "accepted");
		assert.equal(trial.deliveryCorrect, true);
		assert.equal(trial.calls.every(c => Number.isFinite(c.elapsedMs) && c.elapsedMs! >= 0), true);
		assert.ok(trial.calls.every(c => c.cacheRead === null));
		const observed = trial.calls.filter(c => c.step === "plan" || c.step === "synthesis");
		for (const call of observed) {
			assert.equal(call.context?.summary, native);
			assert.equal(call.context?.hasCorrection, true);
			assert.equal(call.context?.rawCorrection, !native);
			if (trial.context === "handoff") {
				assert.equal(call.context?.toolResults, 0);
				assert.equal(call.context?.hasObsolete, false);
			}
			if (trial.context === "full") assert.ok(call.context!.toolResults > 0);
		}
	}
});
