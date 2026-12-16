/** Offline accounting check. Never execute fixture strings or count a missing bill as zero. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

const study = JSON.parse(readFileSync(new URL("../../scripts/lib/engineering-study.json", import.meta.url), "utf8")) as {
	fixtureSha256: string;
	cases: { id: string }[];
	rows: {
		id: string; arm: string; correct: boolean; processOK: boolean; accepted: boolean; completed: number;
		messages: { child: boolean; tokens: number; usd: number; pin: boolean }[];
	}[];
	audit: { rows: { arm: string; inventory: boolean; ok: boolean; moved: boolean; sameOthers: boolean; verified: boolean; asked: boolean }[] };
};

test("the engineering screen preserves each case and charges both roles once per attempt", () => {
	assert.equal(createHash("sha256").update(JSON.stringify(study.cases, null, 2) + "\n").digest("hex"), study.fixtureSha256);
	assert.equal(study.rows.length, 12);
	for (const [arm, calls, workerCalls, tokens, cost] of [
		["plain", 8, 0, 18195, "0.01376"], ["direct", 8, 0, 64786, "0.03059"],
		["scout", 17, 6, 116237, "0.05092"], ["reviewer", 16, 6, 105203, "0.04561"],
	] as const) {
		const trials = study.rows.filter(row => row.arm === arm);
		assert.deepEqual(trials.map(row => row.id), study.cases.map(item => item.id));
		for (const row of trials) {
			assert.equal(row.accepted, row.correct && row.processOK);
			assert.equal(row.completed, workerCalls ? 1 : 0);
		}
		const accepted = trials.filter(row => row.accepted).length;
		assert.equal(accepted, 3);
		const observed = trials.flatMap(row => row.messages);
		assert.ok(observed.every(m => m.pin && m.usd > 0 && m.tokens > 0));
		assert.equal(observed.length, calls);
		assert.equal(observed.filter(m => m.child).length, workerCalls);
		assert.equal(observed.reduce((sum, m) => sum + m.tokens, 0), tokens);
		assert.equal((observed.reduce((sum, m) => sum + m.usd, 0) / accepted).toFixed(5), cost);
	}
});

test("a correct move alone did not pass the explicit inventory criterion", () => {
	for (const arm of ["original", "candidate"]) {
		const trials = study.audit.rows.filter(row => row.arm === arm);
		assert.equal(trials.length, 2);
		assert.ok(trials.every(row => row.moved && row.verified && row.sameOthers && row.asked && row.ok === row.inventory));
		assert.equal(trials.filter(row => row.ok).length, 1);
	}
});
