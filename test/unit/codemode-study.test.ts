/** Offline accounting, not an inference replay. The recorded acceptance and access flags are observations. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const raw = JSON.parse(readFileSync(new URL("../../scripts/lib/codemode-study.json", import.meta.url), "utf8")) as {
	history: { sessions: { seed: number; pin: string; arm: string; turns: { task: string; actions: string; ok: number; calls: number; tokens: number; ms: number; usd: number }[] }[] };
	columns: string[];
	trials: { phase: string; rows: (string | number)[][] }[];
};

test("codemode study keeps the three follow-up tasks together and excludes scripted warmups", () => {
	const sessions = raw.history.sessions;
	assert.equal(sessions.length, 8);
	for (const [arm, single, calls, tokens, cost, ms] of [
		["stock", 1, 26, 91771, "0.01225394", 80156], ["guided", 0, 27, 95773, "0.01276068", 71358],
	] as const) {
		const sample = sessions.filter(s => s.arm === arm);
		assert.deepEqual(sample.map(s => [s.seed, s.pin]), [
			[11, "gpt-6-luna"], [11, "gpt-6.1-terra"], [12, "gpt-6-luna"], [12, "gpt-6.1-terra"],
		]);
		for (const session of sample) assert.deepEqual(session.turns.map(t => t.task), ["single", "edit", "batch"]);
		const turns = sample.flatMap(s => s.turns);
		assert.ok(turns.every(t => t.ok === 1 && t.usd > 0));
		const scripts = turns.filter(t => t.actions.includes("codemode"));
		assert.equal(scripts.filter(t => t.task !== "batch").length, single);
		assert.equal(scripts.filter(t => t.task === "batch" && t.actions === "codemode,+read,+read,+read,+read,+read").length, 2);
		assert.equal(turns.reduce((n, t) => n + t.ms, 0), ms);
		assert.equal(turns.reduce((n, t) => n + t.calls, 0), calls);
		assert.equal(turns.reduce((n, t) => n + t.tokens, 0), tokens);
		assert.equal(turns.reduce((n, t) => n + t.usd, 0).toFixed(8), cost);
	}
});

test("codemode study pairs like tasks, separates scripts from required operations and includes misses in cost", () => {
	const totals = { calls: 0, tokens: 0, cacheRead: 0, accepted: 0, usd: 0 };
	const dev = { stock: { accepted: 0, calls: 0, tokens: 0, via: 0, ms: 0 }, guided: { accepted: 0, calls: 0, tokens: 0, via: 0, ms: 0 } };
	assert.deepEqual(raw.trials.map(t => [t.phase, t.rows.length]), [["forced", 32], ["choice", 48], ["confirm", 24]]);
	for (const { phase, rows } of raw.trials) {
		const pairs = new Map<string, string[]>();
		for (const values of rows) {
			assert.equal(values.length, raw.columns.length);
			const row = Object.fromEntries(raw.columns.map((key, i) => [key, values[i]]));
			const key = [row.pin, row.persona, row.kind, row.seed].join("/");
			const arms = pairs.get(key) ?? [];
			arms.push(String(row.arm));
			pairs.set(key, arms);
			assert.equal(row.accepted, Number(Boolean(row.correct && row.coverage && row.method)));
			assert.ok(!row.requiredNested || Number(row.scriptCalls) > 0);
			assert.equal(row.compactCorrectTSV, Number(row.kind === "filter" && !!row.accepted && !!row.requiredNested && Number(row.returnedChars) < 2000));
			assert.equal(row.cacheWrite, 0);
			assert.equal(row.firstCacheRead, 0);
			const calls = Number(row.calls), tokens = Number(row.totalTokens), output = Number(row.output), cached = Number(row.cacheRead);
			const input = tokens - output - cached;
			assert.ok(calls > 0 && input > 0 && output > 0 && cached >= 0);
			assert.ok(row.pin === "gpt-6-luna" || row.pin === "gpt-6.1-terra");
			const [i, o, c] = row.pin === "gpt-6-luna" ? [0.1, 0.5, 0.01] as const : [1, 5, 0.05] as const;
			const usd = (input * i + output * o + cached * c) / 1e6;
			assert.ok(Math.abs(usd - Number(row.usd)) < 1e-9);
			totals.calls += calls;
			totals.tokens += tokens;
			totals.cacheRead += cached;
			totals.accepted += Number(row.accepted);
			totals.usd += usd;
			if (row.persona === "dev" && (row.arm === "stock" || row.arm === "guided")) {
				const arm = dev[row.arm];
				arm.ms += Number(row.ms);
				arm.accepted += Number(row.accepted);
				arm.calls += calls;
				arm.tokens += tokens;
				arm.via += Number(row.requiredNested);
			}
		}
		for (const arms of pairs.values()) assert.deepEqual(arms.sort(), phase === "forced" ? ["coded", "direct"] : ["guided", "stock"]);
	}
	assert.deepEqual({ ...totals, usd: totals.usd.toFixed(8) }, {
		calls: 265, tokens: 770725, cacheRead: 405535, accepted: 92, usd: "0.22931227",
	});
	assert.deepEqual(dev, {
		stock: { accepted: 12, calls: 37, tokens: 110135, via: 5, ms: 102685 },
		guided: { accepted: 12, calls: 34, tokens: 97694, via: 6, ms: 87476 },
	});
});
