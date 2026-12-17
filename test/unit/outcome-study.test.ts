/** Recompute the published comparisons from recorded SDK observations, never a provider replay. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { compareOutcomes } from "../../scripts/lib/persona-evals.ts";
import { PROCEDURES, workflowCases, WORKFLOW_SUITE } from "../../scripts/lib/workflow-cases.ts";

const study = JSON.parse(readFileSync(new URL("../../scripts/lib/outcome-study.json", import.meta.url), "utf8"));

test("four-arm project study pairs only like fixtures and includes the time and price of misses", () => {
	assert.equal(study.suite, WORKFLOW_SUITE);
	assert.equal(study.rows.length, 32);
	const rows = study.rows.map((row: unknown[]) => Object.fromEntries(study.columns.map((key: string, i: number) => [key, row[i]]))) as Array<{
		variant: string; id: string; seed: number; fixtureHash: string; durationMs: number; requests: number;
		verdict: string; estimatedUsd: number; actions: string[]; usage: { input: number; output: number; cacheRead: number; cacheWrite: number };
	}>;
	assert.equal(rows.reduce((n, r) => n + r.requests, 0), 88);
	const pick = (variant: string, seed: number, id: string) => {
		const fixture = workflowCases(seed).find(c => c.id === id)!;
		const matches = rows.filter(r => r.variant === variant && r.id === id && r.seed === seed);
		assert.equal(matches.length, 1);
		const row = matches[0]!;
		assert.equal(row.fixtureHash, createHash("sha256").update(JSON.stringify({ fixture, PROCEDURES })).digest("hex"));
		assert.ok(fixture.required.every(key => row.actions.includes(`read:${key}`)));
		const { input, output, cacheRead, cacheWrite } = row.usage;
		assert.equal(cacheWrite, 0);
		assert.ok(Math.abs((input + 5 * output + 0.05 * cacheRead) / 1e6 - row.estimatedUsd) < 1e-10);
		assert.ok(row.verdict === "accepted" || (row.verdict === "answer" && id === "procedure"));
		return { status: row.verdict === "accepted" ? "accepted" as const : "rejected" as const,
			durationMs: row.durationMs, estimatedUsd: row.estimatedUsd };
	};
	for (const [variant, accepted, elapsed, usd, faster, cheaper] of [
		["plain", 7, 84172, 0.01901630, 2, 2], ["tag", 6, 78718, 0.01895675, 1, 2],
		["current", 8, 86138, 0.01914770, 0, 0], ["proposal", 8, 93301, 0.01944365, 4, 1],
	] as const) {
		const result = compareOutcomes([1, 2].flatMap(seed => workflowCases(seed).map(({ id }) => ({
			baseline: pick("current", seed, id), candidate: pick(variant, seed, id),
		}))));
		assert.equal(result.candidate.accepted, accepted);
		assert.equal(result.candidate.msPerAccepted, elapsed / accepted);
		assert.ok(Math.abs(result.candidate.usdPerCorrectAccepted! - usd / accepted) < 1e-10);
		assert.equal(result.paired.faster, faster);
		assert.equal(result.paired.cheaper, cheaper);
	}
});

test("fresh and reopened QA compare the same three fixtures within each cohort, never across cohorts", () => {
	const { columns, rows } = study.continuation as { columns: string[]; rows: unknown[][] };
	const trials = rows.map(row => Object.fromEntries(columns.map((key, i) => [key, row[i]]))) as Array<{
		cohort: string; case: string; arm: string; fixtureHash: string; accepted: boolean;
		durationMs: number; estimatedUsd: number; requests: number; tokens: number;
	}>;
	assert.equal(trials.length, 18);
	assert.equal(trials.reduce((n, r) => n + r.requests, 0), 56);
	assert.equal(trials.reduce((n, r) => n + r.tokens, 0), 107843);
	assert.equal(trials.reduce((n, r) => n + r.estimatedUsd, 0).toFixed(8), "0.05310875");
	for (const [cohort, arm, ms, usd] of [
		["new", "plain", 25409, "0.00838550"], ["new", "tag", 35722, "0.00922720"], ["new", "development", 30566, "0.00924435"],
		["reopened", "plain", 21739, "0.00730015"], ["reopened", "tag", 27602, "0.00956875"], ["reopened", "development", 22229, "0.00938280"],
	] as const) {
		const sample = trials.filter(r => r.cohort === cohort && r.arm === arm);
		assert.deepEqual(sample.map(r => r.case).sort(), ["edit", "manifest", "skill"]);
		for (const r of sample) {
			assert.equal(r.accepted, true);
			assert.match(r.fixtureHash, /^[a-f0-9]{64}$/);
			assert.equal(trials.filter(t => t.cohort === cohort && t.case === r.case && t.fixtureHash === r.fixtureHash).length, 3);
		}
		assert.equal(sample.reduce((n, r) => n + r.durationMs, 0), ms);
		assert.equal(sample.reduce((n, r) => n + r.estimatedUsd, 0).toFixed(8), usd);
	}
});

test("skill choice, project acceptance and fast but incorrect launches stay distinct", () => {
	type Row = { id: string; variant: string; status: "accepted" | "rejected"; durationMs: number;
		estimatedUsd: number; tokens: number; calls: number; initialMs?: number; top?: string; skill?: string; wrong?: string[] };
	const { skills, project, compact, search } = study.fit as Record<"skills" | "project" | "compact" | "search", { rows: Row[] }>;
	const all = [skills, project, compact, search].flatMap(panel => panel.rows);
	assert.deepEqual([skills, project, compact, search].map(panel => panel.rows.length), [16, 18, 8, 8]);
	assert.equal(all.reduce((n, r) => n + r.calls, 0), 164);
	assert.equal(all.reduce((n, r) => n + r.tokens, 0), 349165);
	assert.equal(all.reduce((n, r) => n + r.estimatedUsd, 0).toFixed(7), "0.2148703");
	assert.ok([...skills.rows, ...project.rows, ...search.rows].every(r => r.status === "accepted" && !r.wrong?.length));
	for (const variant of ["original", "tested"]) {
		const selected = search.rows.filter(r => r.variant === variant);
		assert.equal(selected.filter(r => r.skill && r.top !== r.skill).length, 2);
		assert.equal(selected.filter(r => !r.skill).length, 1);
	}
	const pairs = compact.rows.filter(r => r.variant === "concise").map(candidate => ({
		baseline: compact.rows.find(r => r.variant === "original" && r.id === candidate.id)!, candidate,
	}));
	const { baseline, candidate, paired } = compareOutcomes(pairs);
	assert.equal(pairs.filter(p => p.candidate.initialMs! < p.baseline.initialMs!).length, 3);
	assert.equal(paired.regressions, 1);
	assert.ok(candidate.msPerAccepted! > baseline.msPerAccepted!);
	assert.ok(candidate.usdPerCorrectAccepted! > baseline.usdPerCorrectAccepted!);
});

test("a proposal is not an execution; a worker request is charged exactly once", () => {
	const proposals = study.routes as { id: string; expected: string; observed: string; clock?: string | number }[];
	assert.equal(proposals.length, 16);
	assert.ok(proposals.every(r => r.expected === r.observed));
	assert.deepEqual(proposals.filter(r => r.id === "clock").map(r => r.clock), [720, "absolute-not-verified"]);
	const followup = study.followup as Array<{ seed: number; arm: string; elapsed: number; usd: number; completed: number; accepted: boolean; requests: number }>;
	assert.equal(followup.length, 10);
	for (const [arm, elapsed, usd] of [["stock", 52912, 0.03084495], ["batch", 58882, 0.03068430]] as const) {
		const runs = followup.filter(r => r.arm === arm);
		assert.deepEqual(runs.map(r => r.seed), [3, 4, 5, 6, 7]);
		assert.ok(runs.every(r => r.accepted && r.completed === (r.seed === 7 ? 2 : 0)));
		assert.equal(runs.reduce((n, r) => n + r.elapsed, 0), elapsed);
		assert.equal(runs.reduce((n, r) => n + r.requests, 0), 17);
		assert.ok(Math.abs(runs.reduce((n, r) => n + r.usd, 0) - usd) < 1e-10);
	}
	const branches = study.branches as Array<{
		arm: string; seed: number; elapsed: number; usd: number; completed: number; accepted: boolean;
		dispatch: { child: boolean; pinned: boolean; usd: number; t0: number; t1: number }[];
	}>;
	assert.equal(branches.length, 6);
	for (const [arm, elapsed, usd, calls] of [
		["plain", 16856, 0.005956, 4], ["direct", 27451, 0.01063095, 6], ["pair", 43567, 0.0227162, 12],
	] as const) {
		const rows = branches.filter(r => r.arm === arm);
		assert.deepEqual(rows.map(r => r.seed).sort(), [1, 2]);
		assert.ok(rows.every(r => r.accepted && r.completed === (arm === "pair" ? 2 : 0)));
		assert.equal(rows.reduce((n, r) => n + r.elapsed, 0), elapsed);
		const requests = rows.flatMap(r => r.dispatch);
		assert.equal(requests.length, calls);
		assert.ok(requests.every(r => r.pinned && r.t1 >= r.t0));
		assert.equal(requests.filter(r => r.child).length, arm === "pair" ? 8 : 0);
		assert.ok(Math.abs(requests.reduce((n, r) => n + r.usd, 0) - usd) < 1e-10);
		assert.ok(Math.abs(rows.reduce((n, r) => n + r.usd, 0) - usd) < 1e-10);
	}
});
