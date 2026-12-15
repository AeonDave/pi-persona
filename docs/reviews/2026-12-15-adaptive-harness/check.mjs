// Historical accounting and scoring replay, not an experiment runner.
// No credentials, models or network. Never run the archived answers in Node.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { runScript } from "../../../src/flow/sandbox.ts";

async function read(name, expected) {
	const text = await readFile(new URL(name, import.meta.url), "utf8");
	assert.equal(createHash("sha256").update(text).digest("hex"), expected, name);
	return text;
}
const { routes } = JSON.parse(await read("provenance.json", "e93d586c9539145569637fbea42fae71bb4101c25067af54fdddd445952eb28c"));
const fixtures = JSON.parse(await read("fixtures.json", "c6882c2abd0498afe23da02f7f2e04278624f86df96ebc650b94d70f0b7047cd"));
const offline = JSON.parse(await read("offline.json", "b5e9d5b9892506e2853b74513be3f32949440ff8cca175c02f650d99983a5950"));
const text = await read("trials.jsonl", "309531cef18cf6bc87c0948ec717cde86c5448551cc8e392a75dbe663a928c14");
const trials = text.trim().split("\n").map(line => JSON.parse(line));

const { bug } = fixtures.engineering;
async function mergeFailures(source) {
	assert.match(source, /^function\s+mergePrefs\s*\(/);
	const failures = [];
	for (const [i, [args, expected]] of bug.tests.entries()) {
		const program = "const f=(" + source.trim().replace(/;\s*$/, "") + "\n);const result=f(args);return [args,result];";
		const run = await runScript(program, { args, host: {}, limits: { sliceMs: 200, resultBytes: 32768 } });
		assert.ok(run.ok, "sandbox failure is not a wrong answer");
		assert.deepEqual(run.value[0], args, "input mutation");
		if (!isDeepStrictEqual(run.value[1], expected)) failures.push(i + 1);
	}
	return failures;
}
assert.deepEqual(await mergeFailures(bug.reference), []);
assert.ok((await mergeFailures(bug.files["lib.js"])).length > 0);

async function validate(t) {
	const fixture = fixtures[t.stage][t.case];
	assert.ok(fixture && routes[t.route]);
	if (t.status === "unrun") {
		assert.equal(t.calls, undefined);
		return;
	}
	const { rates } = routes[t.route];
	for (const call of t.calls) {
		const u = call.usage;
		if (u === null) {
			assert.equal(call.stop, "error");
			assert.equal(call.usd, null);
			continue;
		}
		assert.equal(u.tokens, u.in + u.out + u.cacheRead + u.cacheWrite);
		assert.ok(!rates.tiers?.some(tier => u.tokens > tier.inputTokensAbove));
		const estimate = (u.in * rates.input + u.out * rates.output +
			u.cacheRead * rates.cacheRead + u.cacheWrite * rates.cacheWrite) / 1e6;
		assert.ok(Math.abs(estimate - call.usd) < 1e-10);
	}
	if (t.status === "incomplete") {
		assert.ok(t.calls.at(-1).stop !== "stop");
		return;
	}
	const workers = t.calls.filter(c => c.worker);
	let accepted = !t.guard.length && t.calls.at(-1).stop === "stop";
	if (t.stage === "engineering") {
		const n = { bug: 0, review: 1, panel: 2 }[t.case];
		assert.equal(workers.length, n);
		assert.ok(workers.every(w => w.saw.length === 2 && w.saw.every(Boolean)));
		assert.equal(t.execution, accepted && t.correctInputs && workers.every(w => w.nonempty && w.stop === "stop"));
		if (t.case === "bug") {
			const failed = await mergeFailures(t.answer);
			assert.deepEqual(failed, t.route === "ember" ? [10, 11] : []);
			assert.equal(t.score.passed, bug.tests.length - failed.length);
			assert.equal(t.score.pass, !failed.length);
		} else {
			assert.equal(t.score.pass, t.answer.trim() === fixture.expected);
		}
		accepted = t.execution && t.score.pass;
	} else {
		accepted &&= t.steps.length === fixture.turns.length && workers.length === 1;
		if (t.stage === "followup") {
			accepted &&= t.calls.length === 6 && t.tools.join() === "read,delegate" &&
				t.steps.every(s => s.correct) && workers[0].saw.every(Boolean) && workers[0].correct;
		} else {
			for (const [i, s] of t.steps.entries()) {
				assert.equal(s.expected, fixture.turns[i].tool);
				assert.equal(s.ok, s.answerMatch && s.calls.join() === (s.expected === "none" ? "" : s.expected)
					&& (s.expected !== "delegate" || s.workerMatch));
			}
			accepted &&= t.calls.length === 7 && t.steps.every(s => s.ok);
		}
	}
	assert.equal(t.status, accepted ? "pass" : "reject");
}
const sum = (rows, f) => rows.reduce((v, r) => v + f(r), 0);
function totals(rows) {
	const calls = rows.flatMap(r => r.calls ?? []);
	const observed = calls.filter(c => c.usage !== null);
	const passed = rows.filter(r => r.status === "pass").length;
	const priced = sum(observed, c => c.usd);
	const missing = calls.length - observed.length;
	return {
		planned: rows.length, started: rows.filter(r => r.calls).length, passed,
		calls: calls.length, workers: calls.filter(c => c.worker).length,
		observedTokens: sum(observed, c => c.usage.tokens),
		initialRead: sum(rows.filter(r => r.calls), r => r.calls[0].usage.cacheRead),
		observedUSD: +priced.toFixed(9), missing,
		perPassUSD: missing || !passed || rows.some(r => r.stage === "bootstrap" || !r.calls)
			? null : +(priced / passed).toFixed(8),
	};
}
for (const t of trials) await validate(t);
const summaries = {};
for (const [stage, cases] of Object.entries(fixtures)) {
	const rows = trials.filter(t => t.stage === stage);
	const arms = stage === "engineering" ? ["dev", "hybrid", "selective"]
		: stage === "followup" ? ["dev", "hybrid"] : ["dev", "both"];
	for (const route of Object.keys(routes)) {
		const cells = rows.filter(t => t.route === route);
		const expected = Object.keys(cases).flatMap(name => arms.map(arm => name + "/" + arm));
		assert.deepEqual(cells.map(t => t.case + "/" + t.arm).sort(), expected.sort());
		assert.ok(cells.every((cell, i) => cell.order === i + 1));
	}
	summaries[stage] = totals(rows);
	for (const arm of arms) summaries[stage + "/" + arm] = totals(rows.filter(t => t.arm === arm));
}
assert.deepEqual(Object.keys(fixtures).map(k => {
	const t = summaries[k];
	return [t.planned, t.started, t.calls, t.workers, t.passed, t.missing];
}), [[12, 9, 53, 6, 5, 0], [12, 12, 84, 12, 12, 0], [27, 27, 111, 27, 23, 0], [12, 11, 60, 9, 9, 1]]);
console.table(summaries);
for (const arm of ["hybrid", "selective"]) {
	const pairs = trials.filter(t => t.stage === "engineering" && t.status === "pass" && t.arm === arm)
		.map(t => [trials.find(b => b.stage === t.stage && b.route === t.route && b.case === t.case && b.arm === "dev"), t])
		.filter(([b]) => b.status === "pass");
	const [control, candidate] = [0, 1].map(i => totals(pairs.map(p => p[i])));
	const cheaper = pairs.filter(([a, b]) => totals([b]).observedUSD < totals([a]).observedUSD).length;
	const fewerTokens = pairs.filter(([a, b]) => totals([b]).observedTokens < totals([a]).observedTokens).length;
	console.log("engineering matched", arm, { pairs: pairs.length, cheaper, fewerTokens, control, candidate });
}
for (const [label, group] of Object.entries(offline.batches)) {
	console.log("offline", label, ...["sessions", "requests", "workerRequests"].map(k => sum(group, r => r[k])));
}
for (const group of offline.abortComparison) {
	assert.equal(group.length, 8);
	for (const cell of group) assert.equal(cell.postStop, Number(!cell.persist && cell.steer && !cell.experiment));
}
assert.equal(offline.finalStop.length, 8);
assert.ok(offline.finalStop.every(s => s.postStop === 0 && s.wakes === 1 && s.signalAborted));
for (const [before, after] of [["dev", "dev"], ["empty", "nopersona-noagents"]]) {
	const [prompt, schema] = offline.pinned[0].profiles[before];
	const final = offline.finalInventory[after];
	assert.equal(final.schema, sum(Object.values(final.definitions), n => n) + final.tools + 1);
	console.log("first request", before, prompt + schema, "->", final.prompt + final.schema, "UTF-16 units");
}
console.log("Recorded dispatches, including excluded bootstrap (not an effect estimate):", totals(trials));
