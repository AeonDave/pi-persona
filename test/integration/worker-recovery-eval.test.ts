import assert from "node:assert/strict";
import { test } from "node:test";
import { recoverySavings, scoreRecovery, workerRecoveryEval } from "../../scripts/lib/worker-recovery-eval.ts";

test("a reviewer cannot approve a stale claim, a stale citation or a failed branch", () => {
	const current = "red=9 [R2]\nblue=4 [B1]";
	assert.equal(scoreRecovery(["red=9 [R2]", "blue=4 [B1]"], current, "APPROVE"), true);
	for (const stale of ["red=7 [R2]", "red=9 [R1]"]) {
		assert.equal(scoreRecovery([stale, "blue=4 [B1]"], current, "APPROVE"), false);
		assert.equal(scoreRecovery(current.split("\n"), stale + "\nblue=4 [B1]", "APPROVE"), false);
	}
	assert.equal(scoreRecovery(current.split("\n"), current, "REVISE"), false);
});

test("savings require equally correct results and keep unknown prices distinct from zero", () => {
	const full = { accepted: true, totalTokens: 300, estimatedUsd: 0.02 };
	const selective = { accepted: true, totalTokens: 200, estimatedUsd: 0.03 };
	assert.deepEqual(recoverySavings(full, selective), { tokens: 100, estimatedUsd: -0.01 });
	assert.deepEqual(recoverySavings({ ...full, estimatedUsd: null }, selective), { tokens: 100, estimatedUsd: null });
	assert.equal(recoverySavings(full, { ...selective, accepted: false }), null);
	assert.equal(recoverySavings({ ...full, accepted: false }, selective), null);
});

test("fresh Pi sessions reuse only the unchanged worker result, never after host read revocation", { timeout: 60_000 }, async (t) => {
	const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("offline pilot must not use a provider"); });
	const profile = process.env.PI_CODING_AGENT_DIR;
	const report = await workerRecoveryEval();
	assert.equal(fetch.mock.callCount(), 0);
	assert.equal(process.env.PI_CODING_AGENT_DIR, profile);
	assert.equal(report.mode, "offline-smoke");
	assert.equal(report.change, "red");
	assert.equal(report.delegationRevoked, "denied");
	assert.equal(report.suite, "locker-workers-v3");
	assert.equal(report.interrupted, true);
	assert.equal(report.revoked, "denied");
	assert.equal(report.revokedRequests, 0);
	assert.equal(report.savedRequests, 1);
	assert.deepEqual(report.vsRestart, { tokens: null, estimatedUsd: null });
	assert.deepEqual(report.vsPrefix, report.vsRestart);
	assert.equal(report.exitCode, 0, JSON.stringify(report));
	assert.deepEqual(report.capture.map(call => call.step), ["red", "blue"]);
	assert.deepEqual(report.trials.map(t => t.policy), ["restart", "prefix", "selective"]);
	for (const trial of report.trials) {
		assert.deepEqual(trial.calls.map(c => c.step), trial.policy === "selective"
			? ["red", "synthesis", "review"] : ["red", "blue", "synthesis", "review"]);
		assert.equal(trial.status, "accepted");
		assert.deepEqual(trial.reused, trial.policy === "selective" ? ["blue"] : []);
		assert.equal(trial.answer, "red=9 [R2]\nblue=4 [B1]");
		assert.equal(trial.estimatedUsd, null);
		assert.equal(trial.totalTokens, null);
		assert.deepEqual(trial.withCapture, { requests: trial.calls.length + 2, totalTokens: null, estimatedUsd: null });
	}
	assert.equal(report.requests, 13);
});

for (const change of ["blue", "none"] as const) {
	test(`worker recovery: ${change} change gives prefix and selective equal reuse`, { timeout: 90_000 }, async () => {
		const report = await workerRecoveryEval(undefined, change);
		assert.equal(report.exitCode, 0, JSON.stringify(report));
		assert.equal(report.change, change);
		assert.equal(report.requests, change === "blue" ? 12 : 10);
		assert.equal(report.savedRequests, change === "blue" ? 1 : 2);
		const expected = change === "blue" ? "red=7 [R1]\nblue=6 [B2]" : "red=7 [R1]\nblue=4 [B1]";
		for (const trial of report.trials) {
			const restart = trial.policy === "restart";
			const reads = restart ? ["red", "blue"] : change === "blue" ? ["blue"] : [];
			assert.deepEqual(trial.calls.map(c => c.step), [...reads, "synthesis", "review"]);
			assert.deepEqual(trial.reused, restart ? [] : change === "blue" ? ["red"] : ["red", "blue"]);
			assert.equal(trial.answer, expected);
		}
	});
}

test("unknown recovery model fails before a provider call instead of using the session model", async (t) => {
	const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("No network"); });
	await assert.rejects(workerRecoveryEval({ provider: "missing-eval-provider", id: "absent" }), /physical chat model/);
	assert.equal(fetch.mock.callCount(), 0);
});
