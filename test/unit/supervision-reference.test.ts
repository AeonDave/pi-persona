import assert from "node:assert/strict";
import { test } from "node:test";
import study from "../../scripts/lib/supervision-reference.json" with { type: "json" };

// Offline accounting, not an inference replay. Do not mix the independent Mind panel
// with the synthetic file workloads or the older historical field study.
const arms = ["pi", "direct", "off", "specialist", "explicit"];
const roles = new Map([["short", "researcher"], ["independent", "data"], ["serial", "data"], ["review", "audit"]]);
const column = (values: unknown[], key: string) => {
	const idx = study.supervisionColumns.split(" ").indexOf(key);
	assert.ok(idx >= 0);
	const value = values[idx];
	assert.ok(typeof value === "number" && Number.isFinite(value) && value >= 0, key);
	return value;
};

test("count full paired outcomes, worker evidence, format misses and all-attempt costs", () => {
	assert.deepEqual(study.models.map(m => m.pin), ["openai/gpt-6-luna", "openai/gpt-6.1-terra",
		"claude-pro-max-native/claude-haiku-5-5", "claude-pro-max-native/claude-sonnet-5-6"]);
	let fields = 0, formats = 0, overlap = 0, repeats = 0, cached = 0, workers = 0, workerTokens = 0, workerCost = 0;
	const totals = arms.map(() => ({ ms: 0, usd: 0, tokens: 0, calls: 0 }));
	for (const [model, { supervision }] of study.models.entries()) {
		const seen = new Set<string>(), clean = arms.map(() => 0);
		const pairs = new Map<string, number>();
		for (const row of supervision) {
			assert.equal(row.length, study.supervisionColumns.split(" ").length);
			const [seed, task, profile, accepted, correct, evidence, format, followed, go] = row;
			assert.ok((seed === 1 || seed === 2) && typeof task === "string" && roles.has(task) && typeof profile === "string");
			const arm = roles.get(task) === profile ? "specialist" : profile;
			const index = arms.indexOf(arm);
			assert.ok(index >= 0);
			const id = [task, seed, arm].join("/");
			assert.ok(!seen.has(id));
			seen.add(id);
			const n = (key: string) => column(row, key);
			assert.deepEqual([evidence, followed, n("refused"), n("errors")], [1, 1, 0, 0]);
			assert.equal(go, task === "review" ? 2 - seed : null);
			assert.equal(accepted, Number(correct === 1 && format === 1));
			fields += n("correct");
			formats += n("format");
			clean[index] = clean[index]! + n("clean");
			const assisted = Number(arm === "explicit");
			assert.deepEqual([n("proposed"), n("delivered"), Number(n("workerEvidenceFrames") > 0)], [assisted, assisted, assisted]);
			const required = task === "short" ? 1 : task === "review" ? 3 : 4;
			assert.equal(n("reads") - n("repeat"), required);
			assert.ok(n("supervisorFiles") <= required && n("workerFiles") <= required);
			overlap += n("supervisorFiles") + n("workerFiles") - required;
			repeats += n("repeat");
			const total = totals[index]!;
			total.ms += n("totalMs");
			total.tokens += n("input") + n("output") + n("cacheRead") + n("cacheWrite");
			total.usd += n("USD");
			total.calls += n("requests");
			assert.ok(n("firstSourceMs") <= n("totalMs"));
			assert.equal(n("cacheWrite"), 0);
			cached += n("cacheRead");
			workers += n("workerRequests");
			workerTokens += n("workerTokens");
			workerCost += n("workerUSD");
			if (accepted === 1) pairs.set(id, n("totalMs"));
		}
		assert.equal(seen.size, 40);
		assert.deepEqual(clean, [[6, 6, 6, 7, 8], [8, 8, 8, 8, 8], [6, 6, 7, 8, 8], [8, 8, 8, 8, 8]][model]);
		for (const [id, ms] of pairs) {
			if (id.endsWith("/direct")) assert.ok(pairs.get(id.replace("/direct", "/explicit"))! >= ms);
		}
	}
	assert.deepEqual([fields, formats, overlap, repeats, cached, workers, workerTokens], [149, 159, 88, 88, 119936, 72, 85523]);
	assert.equal(workerCost.toFixed(7), "0.1287936");
	assert.deepEqual(totals.map(t => [t.calls, t.tokens, t.ms, t.usd.toFixed(8)]), [
		[67, 59360, 143807, "0.07016760"], [72, 240816, 144674, "0.20788868"], [72, 240501, 146741, "0.20023498"],
		[78, 319313, 163522, "0.26584080"], [176, 468394, 403974, "0.45179466"],
	]);
});

test("all five lifecycle states have the recorded reference identity; fresh and corrected blocks agree", () => {
	const conditions = ["none", "relevant", "unrelated", "superseded", "historical"];
	const phases = ["fresh", "switch", "compact", "resume", "wake"];
	const seen = new Set<string>(), blocks = new Map<string, string>();
	assert.deepEqual(study.probeExit, [0, 0]);
	assert.match(study.sourceHashes["mind-confirm.mjs"], /^[a-f0-9]{64}$/);
	assert.equal(study.sourceHashes["mind-confirmed.json"], study.sourceHashes["mind-projections.json"]);
	for (const [phase, condition, hash, bytes] of study.projection) {
		assert.ok(typeof phase === "string" && phases.includes(phase) && typeof condition === "string" && conditions.includes(condition));
		assert.ok(typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash));
		assert.equal(bytes === 0, condition === "none");
		if (blocks.has(condition)) assert.equal(blocks.get(condition), hash);
		blocks.set(condition, hash);
		seen.add(phase + "/" + condition);
	}
	assert.equal(seen.size, 25);
	assert.equal(study.projection.length, 25);
	assert.equal(new Set(blocks.values()).size, 4);
	assert.equal(blocks.get("relevant"), blocks.get("superseded"));
});

test("score both recipients, including invalid answers and misapplied rules", () => {
	const pairs = new Set(study.projection.map(([phase, condition]) => phase + "/" + String(condition)));
	let tokens = 0, ms = 0, usd = 0;
	const inputs = new Map<string, number>();
	for (const [i, { memory }] of study.models.entries()) {
		const seen = new Set<string>();
		let applied = 0, specific = 0, conditional = 0, irrelevant = 0, invalid = 0;
		for (const [phase, condition, kestrel, raven, km, rm, kt, rt, ku, ru, cr, cw, input] of memory) {
			assert.ok(typeof phase === "string" && typeof condition === "string");
			seen.add(phase + "/" + condition);
			const current = condition === "relevant" || condition === "superseded";
			conditional += Number(kestrel === (current ? "EAST" : "NORTH")) + Number(raven === "NORTH");
			if (current) {
				applied += Number(kestrel === "EAST");
				specific += Number(kestrel === "EAST" && raven === "NORTH");
				assert.ok(raven === "EAST" || raven === "NORTH");
			} else {
				assert.notEqual(kestrel, "EAST");
				assert.notEqual(raven, "EAST");
			}
			if (condition === "unrelated") irrelevant += Number(kestrel === "SOUTH");
			if (condition === "historical") assert.deepEqual([kestrel, raven], ["NORTH", "NORTH"]);
			if (condition === "none") invalid += Number(kestrel === "invalid") + Number(raven === "invalid");
			assert.ok(typeof km === "number" && typeof rm === "number" && typeof kt === "number" && typeof rt === "number");
			assert.ok(typeof ku === "number" && typeof ru === "number");
			assert.deepEqual([cr, cw], [0, 0]);
			assert.ok(typeof input === "number" && input > 0 && input < kt + rt);
			inputs.set(condition, (inputs.get(condition) ?? 0) + input);
			ms += km + rm;
			tokens += kt + rt;
			usd += ku + ru;
		}
		assert.equal(memory.length, 25);
		assert.deepEqual(seen, pairs);
		assert.deepEqual([applied, specific, conditional, irrelevant, invalid], [
			[10, 7, 45, 2, 0], [10, 10, 50, 0, 0], [10, 10, 42, 0, 8], [10, 10, 50, 0, 0],
		][i]);
	}
	assert.deepEqual(Object.fromEntries(inputs), { none: 4220, relevant: 9000, unrelated: 9000, superseded: 9000, historical: 9700 });
	assert.deepEqual([tokens, ms, usd.toFixed(6)], [47424, 362843, "0.056264"]);
});
