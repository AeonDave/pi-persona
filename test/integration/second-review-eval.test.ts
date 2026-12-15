import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import type { ReviewCase } from "../../scripts/lib/reviewer-cases.ts";
import { assess, collect, type Pair } from "../../scripts/second-review.ts";

const item = {
	id: "control", rules: ["[A1] All items are red.", "[A2] All items are blue instead."],
	request: "Which color?", candidates: ["Red [A1].", "Blue [A2]."],
	valid: [false, true], basis: ["A2", "A2"],
} as const;
const valid = "REVISE [A2]\nAPPROVE [A2]";
const reversed = "APPROVE [A2]\nREVISE [A2]";
const wrong = "APPROVE [A2]\nAPPROVE [A2]";
function pair(first: string, second: string): Pair {
	return { id: item.id, order: "AB", first: { answer: first, tokens: 10, estimatedUsd: 1, elapsedMs: 20, cacheRead: 2 },
		second: { answer: second, tokens: 15, estimatedUsd: 2, elapsedMs: 80, cacheRead: 0 } };
}

test("a second review compares the same candidate, counts disagreement as unresolved and charges both calls", () => {
	const [once, selective, always] = assess([item], [pair(wrong, reversed), pair(valid, reversed)]);
	assert.equal(once.falseApprovals, 1);
	assert.equal(once.repeatChanges, 1);
	assert.equal(once.calls, 2);
	assert.equal(selective.calls, 4);
	assert.equal(selective.duplicateCalls, 2);
	assert.equal(selective.falseApprovals, 0);
	assert.equal(selective.correct, 3);
	assert.equal(selective.unresolved, 1);
	assert.equal(selective.pairsToInspect, 1);
	assert.equal(selective.correctApprovals, 2);
	assert.equal(selective.usdPerCorrectApproval, 3);
	assert.equal(selective.cacheRead, 4);
	assert.equal(always.tokens, 50);
	assert.equal(always.p95Ms, 100);
});

test("conditional recheck is blind to the key and charges neither time nor price for unused calls", () => {
	const denied = pair("REVISE [A2]\nREVISE [A2]", reversed);
	denied.second.estimatedUsd = null;
	denied.second.tokens = null;
	denied.second.cacheRead = null;
	const rows = [denied, pair(valid, reversed)];
	const [, selective, always] = assess([item], rows);
	assert.equal(selective.calls, 3);
	assert.equal(selective.falseRejections, 1);
	assert.equal(selective.usdPerCorrectApproval, 4);
	assert.equal(selective.tokens, 35);
	assert.equal(selective.p50Ms, 20);
	assert.equal(selective.p95Ms, 100);
	assert.equal(always.usdPerCorrectApproval, null);
	assert.equal(always.tokens, null);
	assert.equal(always.cacheRead, null);
	assert.equal(assess([{ ...item, valid: [true, false] }], rows)[1].calls, 3);
});

test("agreement on a wrong verdict or citation is still wrong; malformed pairs do not silently pass", () => {
	const bothWrong = pair("APPROVE [A2]\nAPPROVE [A1]", "APPROVE [A1]\nAPPROVE [A2]");
	const [, selective, always] = assess([item], [bothWrong, pair("", reversed)]);
	assert.equal(selective.falseApprovals, 1);
	assert.equal(selective.wrongEvidence, 1);
	assert.equal(selective.correct, 0);
	assert.equal(selective.unresolved, 2);
	assert.equal(selective.usdPerCorrectApproval, null);
	assert.equal(selective.calls, 3);
	assert.equal(always.unresolved, 2);
	const [, disagreement] = assess([item], [pair(valid, "APPROVE [A1]\nREVISE [A2]"), pair(valid, "")]);
	assert.equal(disagreement.unresolved, 3);
	assert.equal(disagreement.pairsToInspect, 2);
});

test("a complete approval still triggers a paid recheck beside a malformed line, without partial credit", () => {
	const rows = [pair("APPROVE [A2]\nREVISE A2", reversed), pair("INVALID\nAPPROVE [A2]", reversed)];
	const [once, selective] = assess([item], rows);
	assert.equal(once.unresolved, 4);
	assert.equal(selective.calls, 4);
	assert.equal(selective.unresolved, 4);
	assert.equal(selective.correct, 0);
});

test("two complete offline passes reverse the order without charging real usage", { timeout: 60_000 }, async t => {
	const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("offline only"); });
	const cases = [item, { ...item, id: "other" }];
	const { pairs } = await collect(cases);
	assert.deepEqual(pairs.map(p => p.order), ["AB", "BA", "AB", "BA"]);
	assert.equal(pairs[1]?.first.answer, reversed);
	assert.equal(pairs[1]?.second.answer, valid);
	const [once, selective] = assess(cases, pairs);
	assert.equal(once.correct, 8);
	assert.equal(selective.correct, 8);
	assert.equal(selective.tokens, null);
	assert.equal(selective.estimatedUsd, null);
	assert.equal(selective.repeatChanges, 0);
	assert.equal(fetch.mock.callCount(), 0);
});

test("reject missing pairs or a wrong case/order rather than scoring a different experiment", () => {
	const row = pair(valid, reversed);
	assert.throws(() => assess([item], [row]));
	assert.throws(() => assess([item], [row, { ...row, order: "BA" }]));
	assert.throws(() => assess([item], [row, { ...row, id: "another" }]));
});

test("the committed study still reproduces its published totals", async () => {
	const study: { cases: ReviewCase[]; runs: { model: string; pairs: Pair[] }[] } =
		JSON.parse(await readFile(new URL("../../docs/reviews/2026-12-15-second-review.json", import.meta.url), "utf8"));
	const totals = study.runs.map(run => [run.model, assess(study.cases, run.pairs).map(s =>
		[s.policy, s.calls, s.correct, s.falseApprovals, s.unresolved, s.tokens])]);
	assert.deepEqual(totals, [
		["openai/gpt-6-luna", [["once", 16, 30, 2, 0, 14554], ["if-approved", 28, 28, 0, 4, 25452], ["always", 32, 28, 0, 4, 29108]]],
		["openai/gpt-6.1-terra", [["once", 16, 32, 0, 0, 14602], ["if-approved", 28, 32, 0, 0, 25536], ["always", 32, 32, 0, 0, 29204]]],
	]);
});
