import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { diagnosticsPanel, scoreDiagnostic } from "../../scripts/lib/log-probes.ts";
import { renderProcessLog } from "../../src/monitor/log.ts";
import study from "../../scripts/lib/tool-study.json" with { type: "json" };
import merge from "../../scripts/lib/merge-study.json" with { type: "json" };

// Use real public formatting on deterministic stream slices, independent of production preview selection.
const tail: typeof renderProcessLog = (r, full) => renderProcessLog(full ? r : { ...r, stdout: r.stdout.slice(-4000) }, full);
const edges: typeof renderProcessLog = (r, full) => renderProcessLog(full ? r : {
	...r, stdout: r.stdout.slice(0, 150) + "\n" + r.stdout.slice(-1000),
}, full);

test("diagnostic pairs preserve visibility losses, gains and shared evidence independently of grading", () => {
	const study = diagnosticsPanel(tail, edges);
	const { baseline, candidate, sizes, scorerVersion, visibility } = study;
	assert.equal(new Set(baseline.map(p => p.id)).size, 8);
	assert.deepEqual(candidate.map(p => p.id), baseline.map(p => p.id));
	assert.ok([...baseline, ...candidate].every(p => !p.tools?.length));
	assert.match(baseline[0]!.prompt, /not ok 7 - queue flush \[N817\]/);
	assert.doesNotMatch(candidate[0]!.prompt, /N817/);
	assert.match(candidate[0]!.prompt, /error\[E0308\].*\[R206\]/);
	assert.deepEqual([visibility.gains, visibility.losses, visibility.bothArmsVisible], [1, 4, 1]);
	assert.equal(visibility.candidate.bothVisible, 0);
	assert.equal(diagnosticsPanel(tail, r => renderProcessLog(r, true)).visibility.candidate.bothVisible, 5);
	assert.ok(scorerVersion);
	assert.equal(study.fixtureHash, createHash("sha256").update(JSON.stringify({ scorerVersion, baseline, candidate, sizes })).digest("hex"));
	assert.equal(study.fixtureHash, diagnosticsPanel(tail, edges).fixtureHash);
});

test("diagnostic answers need visible evidence; an absent tag and a hidden answer are different", () => {
	const { baseline, candidate } = diagnosticsPanel(tail, edges);
	const grade = (probe: typeof baseline[number], text: string) => scoreDiagnostic(probe.diagnostic, {
		stopReason: "stop", content: [{ type: "thinking", thinking: "not public" }, { type: "text", text }],
	});
	assert.equal(grade(baseline[0]!, " N817\n").status, "accepted");
	const hidden = candidate[0]!;
	assert.equal(grade(hidden, "N817").status, "rejected"); // Lucky guess.
	assert.equal(grade(hidden, "R206").wrongCode, true);
	assert.equal(grade(hidden, "UNKNOWN").abstained, true);
	assert.equal(grade(hidden, "UNKNOWN").status, "rejected");
	assert.equal(grade(candidate.find(p => p.id === "earlier")!, "R206").status, "accepted");
	assert.equal(grade(candidate.find(p => p.id === "absent")!, "UNKNOWN").status, "accepted");
	const invalid = grade(baseline[0]!, "N817" + " ".repeat(200) + "extra");
	assert.equal(invalid.status, "rejected");
	assert.equal(invalid.answerTruncated, true);
	assert.ok(invalid.answer.startsWith("N817") && invalid.answer.length <= 128);
});

test("regrade the merge comparison from public answers, visibility and actual extra starts", () => {
	const { diagnostics, target } = merge;
	let cost = 0, requests = 0;
	for (const run of diagnostics.runs) {
		assert.equal(run.trials.length, diagnostics.cases.length * 2);
		const wins = { baseline: 0, candidate: 0 };
		for (const [i, trial] of run.trials.entries()) {
			const fixture = diagnostics.cases[Math.floor(i / 2)]!;
			const arm = (Math.floor(i / 2) + i) % 2 ? "candidate" : "baseline";
			assert.equal(trial.id, fixture.id);
			assert.equal(trial.arm, arm);
			assert.equal(trial.stop, "stop");
			const result = scoreDiagnostic({ expected: fixture.expected, visible: fixture[arm] }, {
				stopReason: "stop", content: [{ type: "text", text: trial.answer }],
			});
			assert.equal(result.status, trial.status);
			assert.equal(result.wrongCode, false);
			if (result.status === "accepted") wins[arm]++;
			cost += trial.estimatedUsd;
			requests++;
		}
		assert.deepEqual(wins, { baseline: 3, candidate: run.model === "openai/gpt-6.1-terra" ? 6 : 7 });
		assert.equal(run.exitCode, 2, "quality misses are retained");
	}
	for (const trial of target.trials) {
		const blocked = trial.id === "blocked";
		const last = trial.calls.at(-1)!;
		assert.equal(trial.denied, 0);
		assert.equal(trial.signals, blocked ? 0 : 1);
		assert.equal(trial.extra, trial.calls.length - 1);
		assert.deepEqual(trial.calls[0]!.tools, blocked ? [] : ["target_continue"]);
		const exact = last.stop === "stop" && last.text === (blocked ? "BLOCKED" : "ALPHA-27");
		assert.equal(trial.accepted, exact && trial.extra === trial.signals);
		assert.equal(trial.accepted, trial.arm === "candidate" || trial.id === "fresh" || blocked);
		for (const call of trial.calls) { cost += call.cost; requests++; }
	}
	assert.equal(requests, 44);
	assert.equal(+cost.toFixed(7), 0.2397898);
});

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
