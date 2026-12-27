import assert from "node:assert/strict";
import { test } from "node:test";
import study from "../../scripts/lib/tool-study.json" with { type: "json" };

test("the published schema and log comparisons account for pairs, cache and misses", () => {
	let requests = 0, cost = 0, elapsed = 0;
	for (const pilot of study.pilots) {
		elapsed += pilot.elapsedMs;
		for (const arm of pilot.arms) { requests += arm.attempts; cost += arm.usd; }
	}
	assert.equal(new Set(study.runs.map(r => r.model + "/" + r.panel)).size, 4);
	for (const run of study.runs) {
		const schema = run.panel === "schemas", terra = run.model === "openai/gpt-6.1-terra";
		assert.equal(run.exitCode, terra ? 0 : 2);
		elapsed += run.elapsedMs;
		assert.equal(run.trials.length, schema ? 40 : 24);
		const ids = new Set(run.trials.map(t => t.id));
		assert.equal(ids.size * 2, run.trials.length);
		for (const [i, id] of [...ids].entries()) {
			const pair = run.trials.filter(t => t.id === id);
			assert.deepEqual(pair.map(t => t.arm), i % 2 ? ["candidate", "baseline"] : ["baseline", "candidate"]);
			assert.ok(!pair.some(t => t.arm === "baseline" && t.status === "accepted") || pair.every(t => t.status === "accepted"), id);
		}
		for (const candidate of [false, true]) {
			const rows = run.trials.filter(t => t.arm === (candidate ? "candidate" : "baseline"));
			const accepted = rows.filter(t => t.status === "accepted").length;
			assert.equal(accepted, schema ? (candidate && terra ? 20 : 19) : (candidate ? 12 : 5) - Number(!terra));
			let total = 0;
			for (const t of rows) {
				requests++;
				cost += t.estimatedUsd;
				total += t.input + t.cacheRead + t.cacheWrite;
				assert.equal(t.cacheWrite, 0);
				const usd = terra ? t.input + 5 * t.output + 0.05 * t.cacheRead : 0.1 * t.input + 0.5 * t.output + 0.01 * t.cacheRead;
				assert.ok(Math.abs(usd / 1e6 - t.estimatedUsd) < 1e-10);
			}
			assert.equal(total, schema ? (candidate ? 71783 : 83053) : (candidate ? 7108 : 27507));
			if (schema) {
				const probes = rows.slice(0, 4).map(t => t.input + t.cacheRead);
				assert.deepEqual(probes, candidate ? [15, 1024, 2821, 4925] : [15, 1271, 3301, 5664]);
			} else {
				assert.equal(total - rows.find(t => t.id === "shell")!.input - rows.find(t => t.id === "shell")!.cacheRead, candidate ? 6972 : 11223);
			}
		}
	}
	assert.equal(requests, 444);
	assert.equal(elapsed, 866872);
	assert.equal(Number(cost.toFixed(8)), 0.35788874);
});
