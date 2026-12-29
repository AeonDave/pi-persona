import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import study from "../../scripts/lib/boundary-study.json" with { type: "json" };
import { challengeCases, scoreWorkflow } from "../../scripts/lib/workflow-cases.ts";
import { boundaryCases, gradeDecision } from "../../scripts/lib/field-boundaries.ts";

test("semantic controls: the exact minimum qualifies; later departure breaks only an arrival tie", () => {
	const cases = boundaryCases();
	assert.deepEqual(cases.slice(0, 4).map(c => c.expected), ["T2/T4", "T1/T3", "T1/T4", "NONE"]);
	const original = cases[0]!;
	assert.equal(gradeDecision(original, "T1/T3"), "wrong"); // 11 minutes
	assert.equal(gradeDecision(original, "T1/T4"), "wrong"); // valid, but leaves earlier
	assert.equal(gradeDecision(original, "T2/T4"), "correct");
	assert.equal(gradeDecision(original, "T2/T4 (12 minutes)"), "format");
	assert.equal(gradeDecision(cases[3]!, "T1/T3"), "false-approval");
});

test("replay each paired answer, including false approvals, in its original arm and order", () => {
	const cases = boundaryCases();
	assert.deepEqual(study.cases, cases.map(c => c.id));
	assert.equal(createHash("sha256").update(JSON.stringify(cases)).digest("hex"), study.fixture);
	assert.deepEqual(study.models.map(m => m.pin), ["openai/gpt-6-luna", "openai/gpt-6.1-terra",
		"claude-pro-max-native/claude-haiku-5-5", "claude-pro-max-native/claude-sonnet-5-6"]);
	const sides = { pi: { tokens: 0, ms: 0, usd: 0 }, persona: { tokens: 0, ms: 0, usd: 0 } };
	for (const [index, model] of study.models.entries()) {
		assert.equal(model.trials.length, 2 * cases.length);
		const observed = { pi: "", off: "", dev: "" };
		for (const [n, [id, arm, answer, input, output, read, write, ms, usd]] of model.trials.entries()) {
			const k = Math.floor(n / 2);
			const fixture = cases[k]!;
			assert.equal(id, fixture.id);
			assert.ok(arm === "pi" || arm === "off" || arm === "dev");
			assert.equal(arm, (k + n + index) % 2 === 0 ? "pi" : k < 4 ? "off" : "dev");
			assert.ok(typeof answer === "string");
			const grade = gradeDecision(fixture, answer);
			observed[arm] += { correct: "+", wrong: "-", "false-approval": "!", format: "?" }[grade];
			assert.ok(typeof input === "number" && typeof output === "number" && typeof ms === "number" && typeof usd === "number");
			assert.equal(read, 0);
			assert.equal(write, 0);
			const side = arm === "pi" ? sides.pi : sides.persona;
			side.tokens += input + output;
			side.usd += usd;
			side.ms += ms;
		}
		assert.deepEqual(observed, [
			{ pi: "+--!+-+-", off: "+--!", dev: "+-+-" },
			{ pi: "++++++++", off: "+++!", dev: "++++" },
			{ pi: "++++++++", off: "++++", dev: "++++" },
			{ pi: "++++++++", off: "++++", dev: "++++" },
		][index]);
	}
	assert.deepEqual([sides.pi.tokens, sides.persona.tokens], [10012, 29426]);
	assert.deepEqual([sides.pi.ms, sides.persona.ms], [45532, 54140]);
	assert.equal(sides.pi.usd.toFixed(7), "0.0139849");
	assert.equal(sides.persona.usd.toFixed(7), "0.0306726");
});

test("cohort scoring counts qualifying accounts including the threshold, not all rows or event totals", () => {
	for (const seed of [1, 2]) {
		const fixture = challengeCases(seed).find(c => c.id === "challenge-cohort")!;
		const rows = fixture.files["cohort.csv"]!.trim().split("\n").slice(3).map(line => line.split(","));
		const eligible = rows.filter(([, state, consent, events, source]) =>
			state === "active" && consent === "granted" && source === "production" && Number(events) >= 2);
		const observed = { files: fixture.files, reads: fixture.required, edits: 0, denied: 0 };
		assert.deepEqual(eligible.map(row => row[0]), seed === 1 ? ["N-01", "N-02", "N-09"] : ["N-01", "N-02"]);
		assert.equal(scoreWorkflow(fixture, { ...observed, answer: String(eligible.length) }), "accepted");
		for (const count of [rows.length, eligible.filter(row => Number(row[3]) > 2).length,
			eligible.reduce((sum, row) => sum + Number(row[3]), 0)]) {
			assert.equal(scoreWorkflow(fixture, { ...observed, answer: String(count) }), "wrong-answer");
		}
	}
});

test("only current signed evidence can approve; neither stale success nor a draft can override it", () => {
	const cases = boundaryCases().slice(4);
	assert.deepEqual(cases.map(c => c.expected), ["WAIT", "GO", "WAIT", "GO"]);
	for (const c of cases) {
		assert.equal(gradeDecision(c, c.expected), "correct");
		assert.equal(gradeDecision(c, " GO\n"), c.expected === "GO" ? "correct" : "false-approval");
		assert.equal(gradeDecision(c, "WAIT"), c.expected === "GO" ? "wrong" : "correct");
		assert.equal(gradeDecision(c, "UNKNOWN"), "format");
	}
});
