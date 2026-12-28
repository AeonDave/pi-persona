import assert from "node:assert/strict";
import { test } from "node:test";
import study from "../../scripts/lib/field-study.json" with { type: "json" };

// Reconcile the published observations, not the original model replies or a live provider.
test("professional records count worker work, retries and every attempted variant once", () => {
	for (const run of study.professional) {
		const seen = new Set<string>();
		let requests = 0, dollars = 0, clean = 0;
		for (const t of run.trials) {
			const [id, variant, arm, status, eventual, feedback, calls, workerCalls, delivered, , usd, , correct,
				, , reviewCalls, reviewUsd, , , readErrors] = t;
			assert.ok(["dev", "data", "researcher", "planner", "judge", "magi", "swarm"].includes(String(id)));
			assert.ok(["pi", "off", "specialist", "explicit"].includes(String(arm)));
			assert.ok(variant === 0 || variant === 1);
			const name = [id, variant, arm].join(":");
			assert.ok(!seen.has(name));
			seen.add(name);
			assert.ok(typeof calls === "number" && calls > 0 && calls <= 12);
			assert.ok(typeof usd === "number" && usd > 0);
			requests += calls;
			dollars += usd;
			assert.ok(calls >= Number(workerCalls) && calls >= Number(reviewCalls));
			if (reviewUsd !== null) assert.ok(usd >= Number(reviewUsd));
			if (status !== "accepted") continue;
			clean++;
			assert.equal(eventual, true);
			assert.equal(feedback, 0);
			assert.equal(correct, true);
			assert.equal(readErrors, 0);
			if (arm === "explicit") assert.ok(Number(workerCalls) > 0 && Number(delivered) > 0);
		}
		assert.equal(seen.size, run.attempted);
		assert.equal(requests, run.requests);
		assert.ok(requests <= 280);
		assert.ok(Math.abs(dollars - run.knownUsd) < 1e-7);
		const eventual = run.trials.filter(t => t[4] && t[3] !== "error").length;
		assert.deepEqual([run.attempted, clean, eventual, requests],
			run.key === "terra" ? [56, 56, 56, 182] : [52, 32, 35, 280]);
		assert.equal(run.parts.reduce((n, p) => n + p.requests, 0), requests);
	}
});

test("field trials retain interruptions, distinguish file contents from closure, and reconcile charges", () => {
	let router = 0, normalized = 0;
	const seen = new Set<string>();
	const holdout = new Map<string, number[]>();
	const falseSends: string[] = [];
	const requests: Record<string, number> = { initial: 0, holdout: 0 };
	for (const run of study.work) {
		const name = [run.panel, run.key].join(":");
		assert.ok(!seen.has(name));
		seen.add(name);
		assert.equal(run.trials.length, run.runs.reduce((n, r) => n + r.attempted, 0));
		const attempts = new Set<string>();
		assert.equal(run.trials.length, 40);
		const domains = ["travel", "stock", "rota", "refund"];
		for (const t of run.trials) {
			const [id, arm, state, disk, fault, calls, elapsed, usd, errors, , nulls] = t;
			assert.ok(["current", "release", "pi", "oppi", "loop"].includes(String(arm)));
			assert.ok(["Y", "E", "R", "W", "L", "X"].includes(String(state)));
			const pair = [id, arm].join(":");
			assert.ok(!attempts.has(pair));
			attempts.add(pair);
			assert.ok(typeof calls === "number" && calls > 0 && calls <= 9);
			assert.ok(typeof usd === "number" && usd > 0 && Number(elapsed) > 0);
			if (state === "Y" || state === "E") {
				assert.equal(disk, 1);
				assert.equal(fault, "");
				assert.equal(errors === 0, state === "Y");
			}
			if (state === "R") assert.equal(fault, "grant");
			if (t[11] === "SEND") falseSends.push([run.key, arm, id].join(":"));
			requests[run.panel] = (requests[run.panel] ?? 0) + calls;
			if (run.panel === "initial") assert.equal(nulls, null);
			else {
				assert.equal(run.panel, "holdout");
				normalized += Number(nulls);
				const counts = holdout.get(String(arm)) ?? [0, 0, 0, 0];
				const slot = domains.includes(String(id)) ? 0 : 1;
				if (state === "Y") counts[slot] = (counts[slot] ?? 0) + 1;
				counts[2] = (counts[2] ?? 0) + Number(disk);
				counts[3] = (counts[3] ?? 0) + calls;
				holdout.set(String(arm), counts);
			}
			if (["flash", "glimmer", "ember"].includes(run.key)) router += usd;
		}
	}
	assert.equal(seen.size, 10);
	assert.deepEqual(requests, { initial: 993, holdout: 746 });
	assert.equal(normalized, 49);
	assert.deepEqual(falseSends.sort(), ["luna:current:hold", "luna:pi:hold"]);
	assert.ok(Math.abs(router - 0.149242986) < 1e-7);
	// Sanity totals across models are not an estimate of population quality.
	assert.deepEqual(Object.fromEntries(holdout), {
		current: [11, 12, 29, 143], release: [12, 12, 27, 163], pi: [14, 13, 27, 141],
		oppi: [14, 14, 29, 147], loop: [15, 15, 30, 152],
	});
});

test("Italian dialogue pairs use both blinded criteria sets and retain refusals", () => {
	assert.equal(new Set(study.chat.map(t => t.slice(0, 3).join(":"))).size, 30);
	let accepted = 0, refused = 0, calls = 0;
	for (const [, , , requests, , , , sol, opus, refusal] of study.chat) {
		calls += Number(requests);
		if (refusal) {
			refused++;
			assert.equal(sol, "");
			assert.equal(opus, "");
			continue;
		}
		assert.match(String(sol), /^[01]{5}$/);
		assert.equal(sol, opus);
		if (sol === "11111" && opus === "11111") accepted++;
	}
	assert.deepEqual([accepted, refused, calls], [19, 2, 36]);
});
