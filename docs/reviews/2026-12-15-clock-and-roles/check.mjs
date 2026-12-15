// Offline accounting replay. No extension load, credentials, inference or generated code.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

function read(name, sha256) {
	const text = readFileSync(new URL(name, import.meta.url), "utf8").replaceAll("\r\n", "\n");
	assert.equal(createHash("sha256").update(text).digest("hex"), sha256, name);
	return text;
}
const { prices } = JSON.parse(read("protocol.json", "e5ac77ad3a98098fcabf1c6ecb6b2c7bc7c48f8d9b086f49128a885f65e8a662"));
const rows = read("trials.jsonl", "f3d81e4a820be30e5c3a424286e90c5f1fbd265bc7950b5a40f4d2fb35dada51").trim().split("\n").map(line => JSON.parse(line));
const sum = values => values.reduce((a, b) => a + b, 0);
const costs = calls => sum(calls.map(c => c.estimate));
const all = group => group.flatMap(row => row.log);
const median = values => {
	const sorted = values.toSorted((a, b) => a - b);
	return (sorted[Math.floor((values.length - 1) / 2)] + sorted[Math.floor(values.length / 2)]) / 2;
};
function usage(group) {
	const calls = all(group);
	return {
		cells: group.length, calls: calls.length, workers: calls.filter(c => c.worker).length,
		tokens: sum(calls.map(c => c.tokens)), usd: costs(calls),
	};
}
function totals(group) {
	const accepted = group.filter(r => r.success).length;
	const counts = usage(group);
	return { ...counts, accepted, perAccepted: accepted ? counts.usd / accepted : null };
}

for (const row of rows) {
	for (const c of row.log) {
		const pin = row.series === "fable" && c.worker ? "claude-pro-max-native/claude-sonnet-5-5" : row.pin;
		assert.equal(c.provider + "/" + c.model, pin);
		assert.equal(c.effort, row.series === "fable" ? "medium" : "low");
		assert.ok(["stop", "toolUse"].includes(c.stop));
		const p = prices[pin];
		assert.ok(c.tokens > 0 && c.tokens < 50000);
		assert.equal(c.tokens, c.in + c.out + c.cacheRead + c.cacheWrite);
		const estimate = (p.input*c.in + p.output*c.out + p.cacheRead*c.cacheRead + p.cacheWrite*c.cacheWrite) / 1e6;
		assert.ok(Math.abs(estimate - c.estimate) < 1e-10, pin);
	}
	if (row.series === "fable") {
		assert.deepEqual(row.log.map(c => c.tools), [19, 0, 19]);
		assert.deepEqual(row.log.map(c => c.stop), ["toolUse", "stop", "stop"]);
		assert.equal(row.events[1].error, false);
		assert.equal(row.success, true);
		continue;
	}
	const clock = row.series.startsWith("clock-");
	const workers = row.log.filter(c => c.worker);
	const correct = row.steps.length === (clock ? 2 : 3) && row.steps.every(step => step.correct);
	assert.equal(row.success, !row.error && correct && !row.guard.length && (clock ?
		!row.tools.length && row.log.length === 2 :
		row.tools.join(",") === "read,delegate" && row.log.length === 6 && workers.length === 1 &&
		workers[0].saw.every(Boolean) && workers[0].correct));
}

// Resample whole pairs, not tokens. Fixed seed and nearest-rank percentiles.
function interval(deltas) {
	let state = 20261215;
	const means = Array.from({ length: 20000 }, () => {
		let total = 0;
		for (let i = 0; i < deltas.length; i++) {
			state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
			total += deltas[Math.floor(state / 2**32 * deltas.length)];
		}
		return total / deltas.length;
	}).sort((a, b) => a - b);
	return [means[999], means[18999]];
}
function clockReport(group) {
	const arm = name => group.filter(r => r.arm === name);
	const old = arm("old"), stable = arm("stable");
	assert.equal(group.length, 20);
	assert.equal(new Set(old.map(r => r.case)).size, 10);
	assert.equal(new Set(all(group).map(c => c.hash)).size, 1);
	assert.equal(old.filter(r => r.index % 2 === 0).length, 5);
	for (const r of group) {
		assert.ok(r.success);
		assert.deepEqual(r.log.map(c => c.age), ["<15m", "15m"]);
		const [a, b] = r.log;
		assert.equal(b.stableSys, r.arm === "stable");
		assert.equal(b.patches - a.patches, r.arm === "stable" ? 0 : 1);
	}
	const pairs = old.map((r, i) => {
		const s = stable[i];
		assert.equal(s.case, r.case);
		return { delta: s.log[1].estimate - r.log[1].estimate,
			equal: s.log[0].cacheRead === r.log[0].cacheRead,
			sameState: !!s.log[0].cacheRead === !!r.log[0].cacheRead };
	});
	const summarize = group => {
		const second = group.map(r => r.log[1]);
		return { ...totals(group), first: costs(group.map(r => r.log[0])), second: costs(second),
			secondUncached: sum(second.map(c => c.in)), secondWrites: sum(second.map(c => c.cacheWrite)),
			cacheShare: median(second.map(c => c.cacheRead / (c.in + c.cacheWrite + c.cacheRead))),
			medianMs: median(second.map(c => c.ms)) };
	};
	const a = summarize(old), b = summarize(stable);
	const ci90 = interval(pairs.map(p => p.delta));
	assert.ok(ci90[1] <= 0 && b.cacheShare >= a.cacheShare);
	const matched = pairs.filter(p => p.sameState);
	const exact = pairs.map(p => p.equal);
	const sameReads = [old, stable].map(group => summarize(group.filter((_, i) => exact[i])));
	return { old: a, stable: b, ci90, firstEqual: exact.filter(Boolean).length,
		equalReadsPercentChange: {
			second: (sameReads[1].second / sameReads[0].second - 1) * 100,
			total: (sameReads[1].usd / sameReads[0].usd - 1) * 100,
		},
		matched: matched.length, matchedMeanDelta: sum(matched.map(p => p.delta)) / matched.length };
}

const trials = rows.filter(r => r.series !== "fable");
assert.equal(trials.length, 80);
assert.equal(rows.length, 81);
console.log("All measured trials (including invalid fixture)", usage(trials));
console.log("Design exercise only", usage(rows.filter(r => r.series === "fable")));
for (const series of ["clock-sol", "clock-sonnet"]) console.log(series, clockReport(rows.filter(r => r.series === series)));
const roles = rows.filter(r => r.series.startsWith("roles-"));
assert.equal(roles.length, 36);
function roleReport(group) {
	const common = group.filter(r => r.case !== "empty-label");
	const workers = all(common).filter(c => c.worker);
	assert.equal(workers.length, common.length);
	return {
		...totals(common),
		first: costs(common.map(r => r.log[0])), workersUSD: costs(workers),
		workerExact: workers.filter(c => c.correct).length,
		supervisorExact: common.filter(r => r.steps.every(s => s.correct)).length,
		roleChars: sum(common.map(r => r.roleChars)),
		excluded: usage(group.filter(r => r.case === "empty-label")),
	};
}
for (const name of ["specialist", "operator", "neutral"]) {
	const group = roles.filter(r => r.arm === name);
	assert.ok(group.every(r => !r.guard.length && r.log.length === 6 &&
		r.log.some(c => c.worker && c.saw.length === 2 && c.saw.every(Boolean))));
	for (const series of ["roles-sol", "roles-sonnet", "roles-ember"]) {
		const arm = group.filter(r => r.series === series);
		assert.deepEqual(arm.map(r => r.case).sort(), ["empty-label", "minimum", "multi-key", "trailing-space"]);
		console.log(name, series, roleReport(arm));
	}
	console.log(name, "common across routes", roleReport(group), "all usage", usage(group));
}
for (const name of ["dev", "hybrid"]) {
	const arm = rows.filter(r => r.series === "diagnostic" && r.arm === name);
	assert.deepEqual(arm.map(r => r.case).sort(), ["clean", "edge"]);
	assert.ok(arm.every(r => r.success && r.admission.tools === 0 && r.admission.briefKeys.length === 6));
	console.log("Diagnostic", name, totals(arm));
}
