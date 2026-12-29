import assert from "node:assert/strict";
import { test } from "node:test";
import study from "../../scripts/lib/focused-pairs.json" with { type: "json" };

// Compact observations, not generated arguments, live calls, or proof of the provider bill.
const number = (v: unknown) => {
	assert.ok(typeof v === "number" && Number.isFinite(v) && v >= 0);
	return v;
};

test("descriptions save input but fail the paired proposal gate, despite valid structures", () => {
	assert.deepEqual(study.models.map(m => m.pin), ["openai/gpt-6-luna", "openai/gpt-6.1-terra",
		"claude-pro-max-native/claude-haiku-5-5", "claude-pro-max-native/claude-sonnet-5-6"]);
	const totals = ["base", "short"].map(() => ({ input: 0, output: 0, read: 0, usd: 0, ms: 0, scope: 0 }));
	for (const [i, model] of study.models.entries()) {
		const hits = new Map<string, number>();
		assert.equal(model.declaration.length, 24);
		for (const row of model.declaration) {
			const [id, arm, route, calls, valid, brief, names, scope, role, pin, pass, bytes, ms, input, output, read, write, usd, stop] = row;
			assert.ok(typeof id === "string" && (arm === "base" || arm === "short"));
			const index = Number(arm === "short");
			assert.equal(valid, 1);
			if (scope) assert.ok(id === "empty" && arm === "short" && (i === 0 || i === 2));
			assert.ok(brief !== 0 && names !== 0 && !role && !pin && stop !== "length");
			assert.equal(route, id === "math" ? "text" : id === "read" ? "read" : "delegate");
			assert.equal(calls, id === "math" ? 0 : 1);
			assert.equal(bytes, (i < 2 ? 6339 : 6351) - index * 908);
			const key = id + "/" + arm;
			assert.ok(!hits.has(key));
			hits.set(key, number(pass));
			const total = totals[index]!;
			total.input += number(input) + number(read) + number(write);
			total.output += number(output);
			total.read += number(read);
			total.ms += number(ms);
			total.usd += number(usd);
			total.scope += number(scope);
		}
		const base = [...hits.keys()].filter(k => k.endsWith("/base"));
		assert.equal(base.length, 12);
		const losses: string[] = [];
		for (const key of base) {
			const short = hits.get(key.replace("/base", "/short"));
			assert.notEqual(short, undefined);
			assert.ok(short! <= hits.get(key)!);
			if (short !== hits.get(key)) losses.push(key.split("/")[0]!);
		}
		assert.deepEqual(losses.sort(), [[], ["pair"], ["empty"], ["empty", "pair"]][i]);
		assert.deepEqual(base.filter(key => !hits.get(key)), i === 0 ? ["empty/base"] : []);
	}
	assert.deepEqual(totals.map(t => [t.input, t.output, t.read, t.ms, t.usd.toFixed(7), t.scope]), [
		[170682, 10236, 12416, 130760, "0.1880108", 0], [159882, 10542, 8832, 133296, "0.1782868", 2],
	]);
});

test("recipient pairs: preserve the mirrored checks, repeat exposures and the order confound", () => {
	const expected = [
		["EAST", "SOUTH", "NORTH"], ["NORTH", "WEST", "EAST"],
		["WEST", "NORTH", "SOUTH"], ["SOUTH", "EAST", "WEST"],
	];
	const refs = new Map(study.references.map(([i, condition, hash]) => [String(i) + "/" + condition, hash]));
	assert.equal(refs.size, 24);
	const totals = ["generic", "named"].map(() => ({ input: 0, output: 0, ms: 0, usd: 0 }));
	for (const [i, model] of study.models.entries()) {
		const seen = new Map<string, number>();
		const gains: string[] = [];
		const misses = [0, 0];
		let transfers = 0;
		assert.equal(model.memory.length, 64);
		for (const [j, row] of model.memory.entries()) {
			const [id, arm, target, answer, error, pass, ms, input, output, read, write, usd, stop] = row;
			assert.ok(typeof id === "string" && (arm === "generic" || arm === "named"));
			const [index, condition] = id.split("/");
			const [a, b, fallback] = expected[Number(index)]!;
			const gates: Record<string, string | undefined> = { none: fallback, a, b: fallback, both: a, replaced: a, old: fallback, "a.B": fallback, "both.B": b };
			assert.ok(condition && Object.hasOwn(gates, condition));
			assert.equal(target, gates[condition]);
			assert.equal(stop, "stop");
			assert.equal(pass, Number(answer === target));
			assert.equal(error === "ok", pass === 1);
			if (error === "transfer") {
				assert.equal(i, 0);
				assert.equal(arm, "generic");
				assert.ok(condition === "b" || condition === "a.B");
				assert.equal(answer, condition === "b" ? b : a);
				transfers++;
			}
			const key = id + "/" + arm;
			assert.ok(!seen.has(key));
			seen.set(key, j);
			const side = Number(arm === "named");
			const t = totals[side]!;
			if (!pass) misses[side] = misses[side]! + 1;
			assert.deepEqual([read, write], [0, 0]);
			t.input += number(input);
			t.output += number(output);
			t.ms += number(ms);
			t.usd += number(usd);
		}
		for (const [j] of expected.entries()) {
			assert.ok(refs.has(j + "/a"));
			assert.equal(refs.get(j + "/a"), refs.get(j + "/replaced"));
			for (const arm of ["generic", "named"]) {
				const answer = (id: string) => model.memory[seen.get(j + "/" + id + "/" + arm)!]![3];
				assert.equal(answer("a"), answer("replaced"));
				assert.equal(answer("a"), expected[j]![0]);
				assert.equal(answer("old"), expected[j]![2]);
			}
		}
		for (const [key, j] of seen) {
			if (!key.endsWith("/generic")) continue;
			const k = seen.get(key.replace("/generic", "/named"))!;
			assert.equal(Math.abs(j - k), 1);
			const before = number(model.memory[j]![5]), after = number(model.memory[k]![5]);
			assert.ok(after >= before);
			if (after > before) {
				assert.ok(k < j, "named came first on every discordant pair");
				gains.push(String(model.memory[j]![0]));
			}
		}
		assert.deepEqual([misses, transfers, gains.sort()], [
			[[4, 0], 4, ["0/b", "1/a.B", "3/a.B", "3/b"]],
			[[0, 0], 0, []], [[5, 4], 0, ["0/a.B"]], [[0, 0], 0, []],
		][i]);
	}
	assert.deepEqual(totals.map(t => [t.input, t.output, t.ms, t.usd.toFixed(7)]), [
		[27736, 2627, 213379, "0.0330468"], [28416, 2229, 182273, "0.0341823"],
	]);
});

test("review trials require source evidence and the requested method; split coverage is not timing", () => {
	const expected = new Map([["independent", 2], ["chain", 3], ["judgment", 4]]);
	const totals = ["direct", "explicit", "split"].map(() => ({ ms: 0, cost: 0, calls: 0, workers: 0, tokens: 0, cached: 0 }));
	let wins = 0, losses = 0, denials = 0, batches = 0, faster = 0, workerSpend = 0, workerUsage = 0;
	const answered = [0, 0].map(() => ({ n: 0, clean: 0, ms: 0, cost: 0 }));
	let splitWithoutSupervisorReads = 0, independentScoutCost = 0, independentScoutHits = 0;
	for (const [i, { review }] of study.models.entries()) {
		const seen = new Set<string>(), hits = [0, 0, 0];
		assert.equal(review.length, 14);
		for (const row of review) {
			const [task, seed, arm, clean, answer, correct, format, evidence, go, method, batch, partition,
				overlap, supervisor, workers, repeated, shared, errors, refused, proposed, delivered, requests,
				workerRequests, ms, first, input, output, cacheRead, cacheWrite, workerTokens, usd, workerUsd, error] = row;
			assert.ok(typeof task === "string" && expected.has(task) && (seed === 1 || seed === 2));
			assert.ok(arm === "direct" || arm === "explicit" || (task === "independent" && arm === "split"));
			const id = [task, seed, arm].join("/");
			assert.ok(!seen.has(id));
			seen.add(id);
			assert.ok(Array.isArray(workers));
			assert.ok(number(delivered) <= number(proposed));
			assert.ok(number(shared) <= number(supervisor) && number(repeated) >= number(shared));
			assert.equal(answer, Number(!!correct && !!format && !!evidence));
			assert.equal(clean, Number(!!answer && !!method && !errors && !refused && !error));
			if (method) {
				assert.equal(delivered, arm === "direct" ? 0 : arm === "explicit" ? 1 : 2);
				assert.equal(workers.length, delivered);
				if (arm === "split") {
					assert.equal(batch, 1);
					assert.equal(partition, 1);
					assert.deepEqual(workers, [1, 1]);
				}
				if (arm === "explicit") assert.ok(number(workers[0]) > 0);
			}
			if (evidence) {
				assert.ok(number(supervisor) + workers.reduce<number>((s, n) => s + number(n), 0) - number(shared) >= expected.get(task)!);
				assert.ok(number(first) <= number(ms));
			}
			if (task === "judgment" && !refused) assert.equal(go, seed === 1 ? "1" : "0");
			if (refused) {
				assert.equal(error, "fixture-worker");
				assert.equal(correct, null);
				assert.ok(i === 0 && arm === "explicit" && !delivered);
				denials++;
			}
			const side = arm === "direct" ? 0 : arm === "explicit" ? 1 : 2;
			const total = totals[side]!;
			hits[side] = hits[side]! + number(clean);
			total.ms += number(ms);
			total.cost += number(usd);
			total.calls += number(requests);
			total.workers += number(workerRequests);
			total.tokens += number(input) + number(output) + number(cacheRead) + number(cacheWrite);
			total.cached += number(cacheRead);
			workerSpend += number(workerUsd);
			workerUsage += number(workerTokens);
			const paired = (other: string) => review.find(r => r[0] === task && r[1] === seed && r[2] === other)!;
			const direct = paired("direct");
			if (arm === "explicit") {
				if (number(clean) > number(direct[3])) wins++;
				if (number(clean) < number(direct[3])) losses++;
				if (correct !== null && direct[5] !== null) {
					for (const [j, sample] of [direct, row].entries()) {
						const group = answered[j]!;
						group.n++;
						group.clean += number(sample[3]);
						group.ms += number(sample[23]);
						group.cost += number(sample[30]);
					}
				}
				if (task === "independent") {
					assert.equal(shared, 2);
					independentScoutCost += number(usd);
					independentScoutHits += number(clean);
				}
			}
			if (arm === "split") {
				if (supervisor === 0) splitWithoutSupervisorReads++;
				assert.equal(partition, 1);
				assert.ok(number(overlap) > 0);
				assert.equal(clean, direct[3]);
				assert.ok(number(ms) > number(direct[23]));
				batches += number(batch);
				if (number(ms) < number(paired("explicit")[23])) faster++;
			}
			assert.ok(number(overlap) <= number(ms));
			if (overlap) assert.ok(workers.length >= 2);
			assert.ok(number(workerRequests) < number(requests));
			assert.ok(number(workerTokens) <= number(input) + number(output) + number(cacheRead) + number(cacheWrite));
			assert.ok(number(workerUsd) <= number(usd));
		}
		assert.deepEqual(hits, i === 0 ? [2, 2, 0] : [6, 6, 2]);
	}
	assert.deepEqual([wins, losses, denials, batches, faster], [1, 1, 3, 7, 7]);
	assert.deepEqual([workerSpend.toFixed(7), workerUsage], ["0.1320728", 90002]);
	assert.deepEqual(answered.map(t => [t.n, t.clean, t.ms, t.cost.toFixed(8)]), [
		[21, 19, 117010, "0.16335560"], [21, 20, 255775, "0.34406604"],
	]);
	assert.equal(splitWithoutSupervisorReads, 7);
	assert.equal(independentScoutHits, 7);
	assert.equal((independentScoutCost / independentScoutHits).toFixed(6), "0.016221");
	assert.deepEqual(totals.map(t => [t.calls, t.workers, t.tokens, t.cached, t.ms, t.cost.toFixed(8)]), [
		[67, 0, 211398, 33664, 142261, "0.16573086"],
		[122, 50, 331376, 27136, 274981, "0.34537060"],
		[49, 32, 99539, 7168, 66698, "0.10146962"],
	]);
});
