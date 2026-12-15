import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { keys, preview, snapshot, sourceStage } from "../../scripts/lib/recovery-sources.ts";
import { failureUsage } from "../../scripts/lib/recovery-session.ts";
import { assertRecovery, recoveryEval, review, runPolicy } from "../../scripts/lib/recovery-eval.ts";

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

const updated = "red=9 [R2]\nblue=4 [B1]";

test("the independent reviewer rejects wrong conclusions, stale citations and extra claims", () => {
	assert.deepEqual(review(updated, updated), []);
	assert.deepEqual(review("red=7 [R2]\nblue=4 [B1]", updated), ["red:claim"]);
	assert.deepEqual(review("red=9 [R1]\nblue=4 [B1]", updated), ["red:citation"]);
	assert.deepEqual(review("red=9 [R2]\nblue=8 [B0]", updated), ["blue:claim", "blue:citation"]);
	assert.deepEqual(review(updated + "\nred=7 [R1]", updated), ["format"]);
});

test("a fresh digest cannot rescue an incorrect finding or hide a synthesis that bypassed it", async () => {
	const now = { ...current, red: "R2: 9" };
	const wrong = snapshot("blue", current.blue, "blue=8 [B1]");
	const captured = [red, wrong];
	const { saved } = preview(captured, now, allowed);
	assert.deepEqual(saved, { blue: wrong.claim }, "the digest establishes provenance, not truth");
	const plan = { current: now, captured, saved };
	const { result: restart } = await runPolicy("restart", plan, updated);
	assertRecovery(restart, updated, ["red", "blue"]);
	const { result, findings } = await runPolicy("selective", plan, updated);
	assert.deepEqual(findings[1], { ...wrong, origin: "checkpoint" });
	assert.deepEqual(result.calls, ["red", "synthesis", "review", "synthesis", "review"]);
	assert.deepEqual(result.rounds[0]?.open, ["blue:claim"]);
	assert.equal(result.status, "exhausted");
	assert.equal(result.ok, false);
	assert.ok(result.output.startsWith("red=9 [R2]\nblue=8 [B1]\n"));
	assert.throws(() => assertRecovery(result, updated, ["red"]), /invalid recovery/);
});

test("one interrupted checkpoint separates stale citations, changed conclusions and valid work", async () => {
	const report = await experiment();
	assert.equal(report.suite, "locker-invalidation-v8");
	assert.equal(report.checkpoint.exitCode, 75);
	assert.ok(Number.isSafeInteger(report.checkpoint.writerPid));
	assert.notEqual(report.checkpoint.writerPid, process.pid);
	const receipt = JSON.stringify({ writerPid: report.checkpoint.writerPid, rows: [red, blue] });
	assert.equal(report.checkpoint.digest, createHash("sha256").update(receipt).digest("hex"));
	assert.deepEqual(report.checkpoint.findings, [red, blue]);
	assert.deepEqual(report.trials.map(t => t.change), ["none", "citation", "claim", "both", "second"]);
	const expected = [
		["red=7 [R1]\nblue=4 [B1]", [], ["red", "blue"], [], []],
		["red=7 [R2]\nblue=4 [B1]", ["red:citation"], ["blue"], ["red", "blue"], ["red"]],
		["red=9 [R1]\nblue=4 [B1]", ["red:claim"], ["blue"], ["red", "blue"], ["red"]],
		[updated, ["red:claim", "red:citation"], ["blue"], ["red", "blue"], ["red"]],
		["red=7 [R1]\nblue=6 [B2]", ["blue:claim", "blue:citation"], ["red"], ["blue"], ["blue"]],
	] as const;
	for (const [i, trial] of report.trials.entries()) {
		const [output, defects, reusable, prefix, selective] = expected[i]!;
		assert.ok(Number.isSafeInteger(trial.readerPid));
		assert.notEqual(trial.readerPid, process.pid);
		assert.deepEqual(trial.reusable, reusable);
		assert.deepEqual(trial.stale, selective.length ? [...selective, "synthesis", "review"] : []);
		assert.deepEqual(trial.priorDefects, defects);
		assert.deepEqual(trial.restart.calls, ["red", "blue", "synthesis", "review"]);
		assert.deepEqual(trial.prefix.calls, [...prefix, "synthesis", "review"]);
		assert.deepEqual(trial.selective.calls, [...selective, "synthesis", "review"]);
		assert.deepEqual(trial.savedSteps, { vsRestart: 2 - selective.length, vsPrefix: prefix.length - selective.length });
		for (const run of [trial.restart, trial.prefix, trial.selective]) {
			assert.equal(run.status, "approved");
			assert.equal(run.output, output);
		}
		assert.deepEqual(trial.findings.map(row => row.key), keys);
		for (const [j, { origin, ...finding }] of trial.findings.entries()) {
			const reused: boolean = reusable.some(key => key === finding.key);
			assert.equal(origin, reused ? "checkpoint" : "analysis");
			assert.equal(finding.digest === report.checkpoint.findings[j]?.digest, reused);
			assert.deepEqual(finding, snapshot(finding.key, trial.current[finding.key], output.split("\n")[j]!));
		}
	}
});

test("a passing answer cannot hide stale input, redundant work or a missing review", async () => {
	const { selective } = (await experiment()).trials.find(t => t.change === "both")!;
	for (const output of ["red=7 [R2]\nblue=4 [B1]", "red=9 [R1]\nblue=4 [B1]"]) {
		assert.throws(() => assertRecovery({ ...selective, output }, updated, ["red"]), /invalid recovery/);
	}
	for (const calls of [["red", "blue", "synthesis", "review"], ["red", "review"], ["red", "synthesis"], ["synthesis", "review"]]) {
		assert.throws(() => assertRecovery({ ...selective, calls }, updated, ["red"]), /unexpected calls/);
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

test("a late failed request leaves known subtotals but never an invented total", () => {
	assert.deepEqual(failureUsage([
		{ step: "review", role: "worker", tokens: 15, estimatedUsd: 0.125 },
		{ step: "review", role: "worker", tokens: 80, estimatedUsd: null },
		{ step: "review", role: "worker", tokens: null, estimatedUsd: null },
	]), {
		totalTokens: null, estimatedUsd: null, knownTokens: 95, knownUsd: 0.125,
		missingTokens: 1, missingPrices: 2,
	});
});
