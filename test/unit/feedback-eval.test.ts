import assert from "node:assert/strict";
import { test } from "node:test";
import study from "../../scripts/lib/feedback-study.json" with { type: "json" };
import { feedbackCases, scoreFeedback } from "../../scripts/lib/feedback-eval.ts";

test("unsupported guesses are never resolutions, even when accidentally right", () => {
	const hidden = feedbackCases(1).find(f => f.id === "hidden")!;
	assert.deepEqual(scoreFeedback(hidden, "baseline", "UNKNOWN"), { grounded: true, verdict: "unresolved" });
	assert.deepEqual(scoreFeedback(hidden, "baseline", hidden.expected), { grounded: false, verdict: "wrong" });
	assert.deepEqual(scoreFeedback(hidden, "candidate", hidden.expected), { grounded: true, verdict: "correct" });
	assert.deepEqual(scoreFeedback(hidden, "candidate", "UNKNOWN"), { grounded: false, verdict: "unresolved" });
	assert.deepEqual(scoreFeedback(hidden, "candidate", "NONE"), { grounded: false, verdict: "wrong" });
});

test("paired receipt replays include all edit positions, unchanged successes and a shorter repeated hint", () => {
	const paths = new Set<string>();
	for (const seed of [1, 2, 3, 4]) {
		const fixtures = feedbackCases(seed);
		assert.deepEqual(fixtures.map(f => f.id), ["hidden", "reported", "clean", "checkpoint"]);
		const [hidden, reported, clean, checkpoint] = fixtures;
		assert.ok(hidden && reported && clean && checkpoint);
		paths.add(hidden.expected);
		assert.match(hidden.candidate, /1-based.*3 total/);
		assert.ok(reported.baseline.includes(reported.expected));
		assert.equal(clean.baseline, clean.candidate);
		assert.ok(checkpoint.baseline.length > checkpoint.candidate.length);
		assert.equal(checkpoint.candidate.match(/Model candidates/g)?.length, 1);
		assert.equal(checkpoint.baseline.match(/Model candidates/g)?.length, 2);
	}
	assert.equal(paths.size, 4);
});

test("recorded recovery arms match by target, keep mandatory reads and reproduce the time and catalog totals", () => {
	assert.equal(study.runs.length, 2);
	for (const { model, trials } of study.runs) {
		const terra = model === "openai/gpt-6.1-terra";
		if (!terra) assert.equal(model, "openai/gpt-6-luna");
		for (const baseline of [true, false]) {
			const rows = trials.filter(t => t.arm === (baseline ? "baseline" : "candidate"));
			assert.deepEqual(rows.map(t => [t.seed, t.target]), [[0, "b.cfg"], [1, "a.cfg"], [2, "c.cfg"], [3, "a.cfg"]]);
			let requests = 0, reads = 0, ms = 0, usd = 0;
			for (const t of rows) {
				assert.ok(t.status === "accepted" && t.denied === 0 && t.answer && t.exact && t.repair);
				const index = t.actions.indexOf("edit:" + t.target);
				assert.ok(index > 0 && t.actions.slice(0, index).includes("read:" + t.target));
				assert.ok(t.actions.slice(index + 1).includes("read:" + t.target));
				const { input, output, cacheRead, cacheWrite } = t.usage;
				assert.equal(cacheWrite, 0);
				const cost = terra ? input + 5 * output + 0.05 * cacheRead : 0.1 * input + 0.5 * output + 0.01 * cacheRead;
				assert.ok(Math.abs(cost / 1e6 - t.estimatedUsd) < 1e-10);
				requests += t.requests;
				reads += t.actions.filter(a => a.startsWith("read:")).length;
				ms += t.durationMs;
				usd += t.estimatedUsd;
			}
			const totals = terra ? [[24, 16, 58493, 0.0493736], [16, 8, 36246, 0.0349656]]
				: [[25, 17, 43500, 0.00602732], [24, 16, 28982, 0.00612084]];
			assert.deepEqual([requests, reads, ms, Number(usd.toFixed(8))], totals[baseline ? 0 : 1]);
		}
	}
});
