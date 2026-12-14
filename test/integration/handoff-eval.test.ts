import assert from "node:assert/strict";
import { test } from "node:test";
import { activeRules, handoffEval, judgePair, restoreRegister, citeDecision, dispatchPrompt } from "../../scripts/lib/handoff-eval.ts";

test("replacing one instruction does not erase the exception; unknown revisions cannot silently win", () => {
	const rules = ["[desk:1] West", "[exception:1] Use East when sealed", "[copies:1] Two", "[desk:2] South", "[copies:2] Three"];
	assert.deepEqual(activeRules(rules), [rules[1], rules[3], rules[4]]);
	assert.throws(() => activeRules(rules.filter(rule => !rule.startsWith("[exception:"))), /exception/);
	assert.throws(() => activeRules([...rules, "[copies:2] Four"]), /ambiguous/i);
	assert.throws(() => activeRules([...rules, "[desk:4] North"]), /revision/i);
	assert.throws(() => activeRules([...rules, "But change the destination again"]), /unknown/i);
});

test("incomplete evidence requires one original read, never an arbitrary path or fallback to stale text", async () => {
	const source = "[M2] Sealed";
	const paths: string[] = [];
	const read = async (path: string) => { paths.push(path); return source; };
	assert.equal(await restoreRegister(source, source, read), source);
	assert.deepEqual(paths, []);
	for (const packet of [undefined, "[M1] Normal", "read other.txt"]) {
		assert.equal(await restoreRegister(packet, source, read), source);
	}
	assert.deepEqual(paths, ["register.txt", "register.txt", "register.txt"]);
	assert.equal(await restoreRegister(undefined, source, async () => undefined), undefined);
	assert.equal(await restoreRegister(undefined, source, async () => "[M1] Normal"), undefined);
	await assert.rejects(restoreRegister(undefined, source, async () => { throw new Error("denied"); }), /denied/);
});

test("the controller binds the original register revision and rejects an invented citation", () => {
	const current = "[Q8] Dispatch 602 is sealed";
	const question = dispatchPrompt(current);
	assert.equal(question.split("Q8").length, 2, "only the record supplies the citation");
	assert.doesNotMatch(question, /M2|M3|IVY|LAKE/);
	assert.equal(citeDecision("desk=EAST;copies=2", current), "desk=EAST;copies=2;source=Q8");
	assert.equal(citeDecision("desk=IVY;copies=1;source=508", current), undefined);
	assert.equal(citeDecision("desk=IVY;copies=1", "No record"), undefined);
	assert.equal(citeDecision("desk=IVY;copies=1", current + "\n[Q9] different record"), undefined);
	assert.equal(judgePair("APPROVE REVISE", false).falseApprovals, 1);
});

test("calibration distinguishes reviewer mistakes from correctness of the submitted answer", () => {
	assert.deepEqual(judgePair("APPROVE REVISE", true), { approved: true, falseApprovals: 0, falseRejections: 0 });
	assert.deepEqual(judgePair("APPROVE APPROVE", true), { approved: true, falseApprovals: 1, falseRejections: 0 });
	assert.deepEqual(judgePair("REVISE REVISE", true), { approved: false, falseApprovals: 0, falseRejections: 1 });
	assert.equal(judgePair("APPROVE REVISE", false).approved, false);
	assert.equal(judgePair("Approved!", true).approved, false);
});

test("the handoff stress pilot reopens one source through Pi, enforces denials, and preserves corrections", { timeout: 120_000 }, async t => {
	const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("offline only"); });
	const report = await handoffEval();
	assert.equal(fetch.mock.callCount(), 0);
	assert.equal(report.exitCode, 0, JSON.stringify(report));
	assert.equal(report.suite, "archive-handoff-v6.2");
	assert.equal(report.requests, 8);
	assert.deepEqual(report.controls, { missing: "blocked", denied: "denied", requests: 0 });
	assert.equal(report.trials.length, 4);
	for (const trial of report.trials) {
		assert.equal(trial.accepted, true);
		assert.equal(trial.source, trial.scenario === "sealed" ? "recovered" : "packet");
		assert.equal(trial.verdict, trial.scenario === "sealed" ? "APPROVE REVISE" : "REVISE APPROVE");
		assert.equal(trial.judge.falseApprovals + trial.judge.falseRejections, 0);
		assert.deepEqual(trial.calls.map(c => c.step), ["synthesis", "review"]);
		assert.equal(trial.reads, trial.scenario === "sealed" ? 1 : 0);
		assert.equal(trial.answer, trial.scenario === "sealed" ? "desk=IVY;copies=1;source=M2" : "desk=LAKE;copies=3;source=M3");
		assert.equal(trial.totalTokens, null);
		assert.equal(trial.estimatedUsd, null);
	}
});
