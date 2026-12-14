import assert from "node:assert/strict";
import { test } from "node:test";
import { assertRecovery, preview, recoveryEval, review } from "../../scripts/lib/recovery-eval.ts";

test("the invalidation preview checks content even when the document label is unchanged", () => {
	const saved = { red: "R1: 7", blue: "B1: 4" };
	assert.deepEqual(preview(saved, saved), []);
	assert.deepEqual(preview(saved, { ...saved, red: "R1: 9" }), ["red", "synthesis", "review"]);
	assert.deepEqual(preview(saved, { ...saved, blue: "B2: 4" }), ["blue", "synthesis", "review"]);
	assert.deepEqual(preview({}, saved), ["red", "blue", "synthesis", "review"]);
});

test("the independent reviewer rejects wrong conclusions, stale citations and extra claims", () => {
	assert.deepEqual(review("red=9 [R2]\nblue=4 [B1]"), []);
	assert.deepEqual(review("red=7 [R2]\nblue=4 [B1]"), ["red:claim"]);
	assert.deepEqual(review("red=9 [R1]\nblue=4 [B1]"), ["red:citation"]);
	assert.deepEqual(review("red=9 [R2]\nblue=8 [B0]"), ["blue:claim", "blue:citation"]);
	assert.deepEqual(review("red=9 [R2]\nblue=4 [B1]\nred=7 [R1]"), ["format"]);
});

test("changing the first input preserves only the independent branch and saves one measured step", async () => {
	const report = await recoveryEval();
	assert.deepEqual(report.stale, ["red", "synthesis", "review"]);
	assert.deepEqual(report.restart.calls, ["red", "blue", "synthesis", "review"]);
	assert.deepEqual(report.prefix.calls, report.restart.calls);
	assert.deepEqual(report.selective.calls, ["red", "synthesis", "review"]);
	assert.equal(report.savedSteps, 1);
	for (const run of [report.restart, report.prefix, report.selective]) {
		assert.equal(run.status, "approved");
		assert.equal(run.output, "red=9 [R2]\nblue=4 [B1]");
	}
});

test("a passing answer cannot hide stale input, redundant work or a missing review", async () => {
	const { selective } = await recoveryEval();
	assert.throws(() => assertRecovery({ ...selective, output: "red=7 [R1]\nblue=4 [B1]" }, true), /invalid recovery/);
	for (const calls of [["red", "blue", "synthesis", "review"], ["red", "review"], ["red", "synthesis"]]) {
		assert.throws(() => assertRecovery({ ...selective, calls }, true), /unexpected calls/);
	}
});

test("a stale draft needs a fresh review after repair; ignoring feedback exhausts the loop", async () => {
	const { repaired, stuck } = await recoveryEval();
	assert.deepEqual(repaired.calls, ["synthesis", "review", "synthesis", "review"]);
	assert.deepEqual(repaired.rounds[0]?.open, ["red:claim", "red:citation"]);
	assert.deepEqual(repaired.rounds[1]?.fixed, repaired.rounds[0]?.open);
	assert.deepEqual(repaired.rounds[1]?.open, []);
	assert.equal(repaired.status, "approved");
	assert.equal(repaired.output, "red=9 [R2]\nblue=4 [B1]");
	assert.equal(stuck.status, "exhausted");
	assert.deepEqual(stuck.rounds[1]?.open, stuck.rounds[0]?.open);
	assert.equal(stuck.rounds[1]?.fixed.length, 0);
	assert.equal(stuck.calls.length, 4);
	assert.match(stuck.output, /red=7 \[R1\][\s\S]*UNRESOLVED CRITIQUE[\s\S]*red:claim, red:citation/);
	assert.equal(stuck.ok, false);
	assert.deepEqual(stuck.rounds[1]?.added, []);
});
