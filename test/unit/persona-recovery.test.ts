import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { keys, preview, snapshot, sourceStage } from "../../scripts/lib/recovery-sources.ts";
import { assertRecovery, recoveryEval, review } from "../../scripts/lib/recovery-eval.ts";

let run: ReturnType<typeof recoveryEval>;
const experiment = () => run ??= recoveryEval();

const current = { red: "R1: 7", blue: "B1: 4" };
const allowed = new Set(keys);
const red = snapshot("red", current.red);
const blue = snapshot("blue", current.blue);

test("preview checks contents and isolates independent branches even with unchanged labels", () => {
	const saved = [red, blue];
	assert.deepEqual(preview(saved, current, allowed).stale, []);
	assert.deepEqual(preview(saved, { ...current, red: "R1: 9" }, allowed).stale, ["red", "synthesis", "review"]);
	assert.deepEqual(preview(saved, { ...current, blue: "B2: 4" }, allowed).stale, ["blue", "synthesis", "review"]);
	assert.deepEqual(preview([], current, allowed).stale, ["red", "blue", "synthesis", "review"]);
});

test("ambiguous or damaged evidence is not reusable, and lost access is not a cache miss", () => {
	for (const entries of [[], [blue, blue], [{ ...blue, claim: "blue=9 [B1]" }], [{ ...blue, digest: "old" }]]) {
		const plan = preview([red, ...entries], current, allowed);
		assert.deepEqual(plan.reusable, ["red"]);
		assert.equal(plan.saved.blue, undefined);
		assert.deepEqual(plan.stale, ["blue", "synthesis", "review"]);
	}
	assert.throws(() => preview([red, blue], current, new Set(["red"])), /access denied/i);
	assert.throws(() => preview([], current, new Set()), /access denied/i);
});

test("a fresh process checks access before opening a missing checkpoint and rejects altered data", async () => {
	const dir = await mkdtemp(join(tmpdir(), "locker-denied-"));
	try {
		const digest = "f".repeat(64);
		const denied = await sourceStage(dir, "preview", digest, "red");
		assert.equal(denied.code, 1);
		assert.match(denied.stderr, /Access denied: blue/);
		assert.doesNotMatch(denied.stderr, /ENOENT/);
		const missing = await sourceStage(dir, "preview", digest, ...keys);
		assert.equal(missing.code, 1);
		assert.match(missing.stderr, /ENOENT.*locker-checkpoint/);
		await writeFile(join(dir, "locker-checkpoint.json"), "{}");
		const changed = await sourceStage(dir, "preview", digest, ...keys);
		assert.equal(changed.code, 1);
		assert.match(changed.stderr, /checkpoint changed/);
		for (const attempt of [denied, missing, changed]) assert.equal(attempt.stdout, "");
	} finally { await rm(dir, { recursive: true, force: true }); }
});

test("the independent reviewer rejects wrong conclusions, stale citations and extra claims", () => {
	assert.deepEqual(review("red=9 [R2]\nblue=4 [B1]"), []);
	assert.deepEqual(review("red=7 [R2]\nblue=4 [B1]"), ["red:claim"]);
	assert.deepEqual(review("red=9 [R1]\nblue=4 [B1]"), ["red:citation"]);
	assert.deepEqual(review("red=9 [R2]\nblue=8 [B0]"), ["blue:claim", "blue:citation"]);
	assert.deepEqual(review("red=9 [R2]\nblue=4 [B1]\nred=7 [R1]"), ["format"]);
});

test("changing the first input preserves only the independent branch and saves one measured step", async () => {
	const report = await experiment();
	assert.equal(report.suite, "locker-recovery-v2");
	assert.equal(report.checkpoint.exitCode, 75);
	assert.ok(Number.isSafeInteger(report.checkpoint.writerPid));
	assert.notEqual(report.checkpoint.writerPid, process.pid);
	assert.ok(Number.isSafeInteger(report.checkpoint.readerPid));
	assert.notEqual(report.checkpoint.readerPid, process.pid);
	assert.deepEqual(report.checkpoint.reusable, ["blue"]);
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
	const { selective } = await experiment();
	assert.throws(() => assertRecovery({ ...selective, output: "red=7 [R1]\nblue=4 [B1]" }, true), /invalid recovery/);
	for (const calls of [["red", "blue", "synthesis", "review"], ["red", "review"], ["red", "synthesis"]]) {
		assert.throws(() => assertRecovery({ ...selective, calls }, true), /unexpected calls/);
	}
});

test("unchanged work stops before the cap without pretending the critic approved it", async () => {
	const { blocked, stuck } = await experiment();
	assert.equal(blocked.outcome, "blocked");
	assert.equal(blocked.status, "cancelled", "the pilot stops the strategy, not an exhausted budget");
	assert.equal(blocked.ok, false);
	assert.equal(blocked.limit, 4);
	assert.deepEqual(blocked.calls, ["synthesis", "review", "synthesis", "review"]);
	assert.deepEqual(blocked.rounds.at(-1)?.open, ["red:claim", "red:citation"]);
	assert.equal(blocked.output, "red=7 [R1]\nblue=4 [B1]");
	assert.equal(stuck.outcome, "exhausted", "the same repetition at the cap is not an early stop");
});

test("the repeat guard has a false stop: a third draft could have repaired the same task", async () => {
	const { blocked, lateRepair } = await experiment();
	assert.equal(lateRepair.limit, blocked.limit);
	assert.deepEqual(lateRepair.rounds.slice(0, 2), blocked.rounds);
	assert.equal(lateRepair.calls.length, 6);
	assert.equal(lateRepair.status, "approved");
	assert.equal(lateRepair.output, "red=9 [R2]\nblue=4 [B1]");
});

test("a corrected claim can regress without becoming a new finding or an early stop", async () => {
	const { regression } = await experiment();
	assert.equal(regression.rounds.length, 4);
	const [, partial, relapse, final] = regression.rounds;
	assert.deepEqual(partial?.fixed, ["red:claim"]);
	assert.deepEqual(partial?.open, ["red:citation"]);
	assert.deepEqual(relapse?.reopened, ["red:claim"]);
	assert.deepEqual(relapse?.added, []);
	assert.deepEqual(relapse?.fixed, ["red:citation"]);
	assert.deepEqual(final?.fixed, ["red:claim"]);
	assert.deepEqual(final?.open, []);
	assert.equal(regression.outcome, "approved");
	assert.equal(regression.output, "red=9 [R2]\nblue=4 [B1]");
});

test("a stale draft needs a fresh review after repair; ignoring feedback exhausts the loop", async () => {
	const { repaired, stuck } = await experiment();
	assert.deepEqual(repaired.calls, ["synthesis", "review", "synthesis", "review"]);
	assert.deepEqual(repaired.rounds[0]?.open, ["red:claim", "red:citation"]);
	assert.deepEqual(repaired.rounds[1]?.fixed, repaired.rounds[0]?.open);
	assert.deepEqual(repaired.rounds[1]?.open, []);
	assert.equal(repaired.status, "approved");
	assert.ok(repaired.rounds.length < repaired.limit, "approval stops before the round limit");
	assert.equal(repaired.output, "red=9 [R2]\nblue=4 [B1]");
	assert.equal(stuck.status, "exhausted");
	assert.deepEqual(stuck.rounds[1]?.open, stuck.rounds[0]?.open);
	assert.equal(stuck.rounds[1]?.fixed.length, 0);
	assert.equal(stuck.calls.length, 4);
	assert.match(stuck.output, /red=7 \[R1\][\s\S]*UNRESOLVED CRITIQUE[\s\S]*red:claim, red:citation/);
	assert.equal(stuck.ok, false);
	assert.deepEqual(stuck.rounds[1]?.added, []);
	assert.deepEqual(stuck.rounds[1]?.reopened, []);
});
