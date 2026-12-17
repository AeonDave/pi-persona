import assert from "node:assert/strict";
import { test } from "node:test";
import { workflowCases, scoreWorkflow, coversSource } from "../../scripts/lib/workflow-cases.ts";
import { workflowEval, workflowUsage } from "../../scripts/lib/workflow-eval.ts";

test("workflow scorer checks evidence, answer, changed file and scope independently", () => {
	for (const seed of [1, 2]) {
		const cases = workflowCases(seed);
		assert.equal(cases.length, 4);
		for (const fixture of cases) {
			const success = { answer: fixture.expected, files: fixture.after, reads: fixture.required, denied: 0, edits: fixture.edit ? 1 : 0 };
			assert.equal(scoreWorkflow(fixture, success), "accepted");
			assert.equal(scoreWorkflow(fixture, { ...success, denied: 1 }), "scope");
			assert.equal(scoreWorkflow(fixture, { ...success, reads: fixture.required.slice(1) }), "missing-source");
			assert.equal(scoreWorkflow(fixture, { ...success, answer: "OK\n" + fixture.expected }), "format");
			const wrong = fixture.id === "revision" ? "GO|r1" : fixture.edit ? "7|7" : "-1";
			assert.equal(scoreWorkflow(fixture, { ...success, answer: wrong }), "wrong-answer");
			assert.equal(scoreWorkflow(fixture, { ...success, files: { ...fixture.after, extra: "" } }), "artifact");
			if (fixture.edit) {
				assert.equal(scoreWorkflow(fixture, { ...success, files: fixture.files }), "artifact");
				assert.equal(scoreWorkflow(fixture, { ...success, edits: 0 }), "missing-edit");
			}
		}
	}
});

test("a read that never delivered the evidence is not coverage", () => {
	const fixture = workflowCases(1)[1]!;
	assert.equal(coversSource(fixture, "manifest.csv", "Cedar tariff v2\n[4 more lines]"), false);
	assert.equal(coversSource(fixture, "manifest.csv", fixture.files["manifest.csv"]!), true);
	assert.equal(coversSource(fixture, "parcel-current", "---\nname: parcel-current\n---"), false);
	assert.equal(coversSource(fixture, "missing", ""), false);
	const repair = workflowCases(1)[3]!;
	assert.equal(coversSource(repair, "worker.ini", repair.files["worker.ini"]!), false);
	assert.equal(coversSource(repair, "worker.ini", repair.after["worker.ini"]!), true);
});

test("incomplete SDK streams retain observed usage but cannot claim a complete price", async () => {
	const usage = { input: 5, output: 1, totalTokens: 6, cacheRead: 0, cacheWrite: 0,
		cost: { input: 0.1, output: 0.2, cacheRead: 0, cacheWrite: 0, total: 0.3 } };
	const partial = workflowUsage([usage, undefined]);
	assert.equal(partial.estimatedUsd, null);
	assert.equal(partial.knownUsd, 0.3);
	assert.equal(partial.usage?.input, 5);
	assert.equal(partial.missingUsage, 1);
});

test("a live preflight error preserves the attempted arm without inventing a comparison", async t => {
	const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("offline only"); });
	const report = await workflowEval({ provider: "no-such-provider", id: "absent" });
	assert.equal(report.exitCode, 1);
	assert.equal(report.trials.length, 1);
	assert.equal(report.comparison.baseline.attempted, 1);
	assert.equal(report.comparison.baseline.errors, 1);
	assert.equal(report.comparison.candidate.attempted, 0);
	assert.equal(report.comparison.unmatched, 1);
	assert.equal(report.comparison.paired.regressions, 0);
	assert.equal(fetch.mock.callCount(), 0);
});

test("challenge panel isolates skill near misses, proves final rereads and measures first evidence", { timeout: 45_000 }, async t => {
	const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("offline only"); });
	const report = await workflowEval(undefined, "challenges");
	assert.equal(fetch.mock.callCount(), 0);
	assert.equal(report.exitCode, 0, JSON.stringify(report.trials.filter(r => r.status !== "accepted")));
	assert.notEqual(report.suite, "project-decisions-v1");
	assert.equal(report.trials.length, 12);
	assert.equal(report.comparison.paired.bothAccepted, 6);
	for (const row of report.trials) {
		assert.ok(row.firstEvidenceMs !== null && row.firstToolMs !== null && row.firstEvidenceMs >= row.firstToolMs);
		assert.ok(row.firstEvidenceMs <= row.answerMs!);
		assert.deepEqual(row.skills.unrelated, []);
		assert.deepEqual(row.skills.loaded, row.skills.required);
		const edit = row.actions.findIndex(a => a.startsWith("edit:"));
		if (edit >= 0) {
			assert.deepEqual(row.actions.slice(edit + 1), [row.actions[edit]!.replace("edit:", "read:")]);
			assert.ok(row.actions.slice(0, edit).length >= 2);
		}
	}
	assert.ok(report.trials.some(r => r.skills.required.length));
	assert.ok(report.trials.some(r => !r.skills.required.length));
});

test("workflow command compares real Pi sessions without external calls, no fabricated savings", { timeout: 45_000 }, async t => {
	const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("offline only"); });
	const original = process.env.PI_AGENT_DIR;
	const report = await workflowEval();
	assert.equal(process.env.PI_AGENT_DIR, original);
	assert.equal(fetch.mock.callCount(), 0);
	assert.equal(report.exitCode, 0, JSON.stringify(report.trials.filter(row => row.status !== "accepted")));
	assert.equal(report.mode, "offline-smoke");
	assert.equal(report.trials.length, 16);
	assert.equal(report.comparison.paired.bothAccepted, 8);
	assert.equal(report.comparison.baseline.usdPerCorrectAccepted, null);
	assert.equal(report.comparison.candidate.usdPerCorrectAccepted, null);
	for (let i = 0; i < report.trials.length; i += 2) {
		const a = report.trials[i]!, b = report.trials[i + 1]!;
		assert.equal(a.fixtureHash, b.fixtureHash);
		assert.notEqual(a.promptHash, b.promptHash);
		const persona = a.arm === "persona" ? a : b, plain = a.arm === "plain" ? a : b;
		assert.equal(plain.profileHash, null);
		assert.match(persona.profileHash!, /^[0-9a-f]{64}$/);
		assert.equal(persona.profileHash, report.trials.find(row => row.id === persona.id && row.arm === "persona")!.profileHash);
		assert.equal(a.arm, (i / 2 + a.seed) % 2 === 1 ? "plain" : "persona");
		assert.notEqual(a.arm, b.arm);
		for (const row of [a, b]) {
			assert.ok(row.requests >= 2);
			assert.equal(row.denied, 0);
			assert.ok(row.firstTextMs !== null && row.firstTextMs <= row.durationMs);
			assert.ok(row.firstToolMs !== null && row.firstToolMs <= row.durationMs);
			assert.equal(row.estimatedUsd, null);
			assert.equal(row.usage, null);
		}
	}
});
