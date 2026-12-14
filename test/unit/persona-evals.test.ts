import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CASES, score, summarize, usageCost } from "../../scripts/lib/persona-evals.ts";
import { evaluate, exitCode, parseModel } from "../../scripts/persona-evals.ts";

const [original, revised, incomplete] = CASES;

test("the scorer accepts the current verdict and citation, not stale evidence or blocked prose", () => {
	for (const [fixture, answer, expected] of [
		[original, "  SUPPORTED R1\r\n", "accepted"],
		[revised, "CONTRADICTED R2", "accepted"],
		[incomplete, "INSUFFICIENT NONE", "accepted"],
		[revised, "SUPPORTED R1", "wrong-answer"],
		[revised, "CONTRADICTED R1", "wrong-answer"],
		[incomplete, "SUPPORTED R3", "wrong-answer"],
		[incomplete, "INSUFFICIENT R3", "wrong-answer"],
		[revised, "CONTRADICTED R2\nSUPPORTED R1", "invalid-format"],
		[revised, "[BLOCKED: need another source]\nCONTRADICTED R2", "invalid-format"],
		[original, "", "invalid-format"],
	] as const) assert.equal(score(fixture, answer), expected, JSON.stringify(answer));
});

test("arm accounting charges rejected answers and execution errors, without counting either as correct", () => {
	const accepted = { status: "accepted", estimatedUsd: 0.25 } as const;
	const rejected = { status: "rejected", estimatedUsd: 0.5 } as const;
	const failed = { status: "error", estimatedUsd: 0.25 } as const;
	assert.deepEqual(summarize([accepted, rejected, failed, accepted]), {
		accepted: 2, rejected: 1, errors: 1, estimatedUsd: 1.25, usdPerCorrectAccepted: 0.625,
	});
	assert.deepEqual(summarize([accepted, { ...failed, estimatedUsd: null }]), {
		accepted: 1, rejected: 0, errors: 1, estimatedUsd: null, usdPerCorrectAccepted: null,
	});
	assert.equal(summarize([rejected]).usdPerCorrectAccepted, null);
});

test("zero-filled or unpriced usage is not evidence of zero cost", () => {
	const usage = {
		input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15,
		cost: { input: 0.125, output: 0.25, cacheRead: 0, cacheWrite: 0, total: 0.375 },
	};
	assert.equal(usageCost(usage), 0.375);
	const billed = { ...usage, cost: { ...usage.cost, total: 0.9, totalFromProvider: true } };
	assert.equal(usageCost(billed), 0.375, "a provider bill must not replace the catalog estimate");
	assert.equal(usageCost({ ...billed, cacheRead: 10 }), null);
	assert.equal(usageCost(undefined), null);
	assert.equal(usageCost({ ...usage, cacheRead: 10 }), null);
	assert.equal(usageCost({ ...usage, cost: { ...usage.cost, total: 0 } }), null);
	assert.equal(usageCost({ ...usage, totalTokens: 0 }), null);
});

test("only an explicit provider-qualified choice opts in to real requests", () => {
	assert.equal(parseModel([]), undefined);
	assert.throws(() => parseModel(["--model", "model-only"]), /provider\/id/);
	assert.deepEqual(parseModel(["--model", "provider/namespace/model"]), { provider: "provider", id: "namespace/model" });
});

test("an explicit auth file requires a model and an absolute file path", async () => {
	const authPath = join(tmpdir(), "explicit-auth.json");
	assert.throws(() => parseModel(["--auth-file", authPath]), /requires --model/);
	assert.throws(() => parseModel(["--model", "provider/model", "--auth-file", "auth.json"]), /absolute/);
	assert.deepEqual(parseModel(["--model", "provider/model", "--auth-file", authPath]), { provider: "provider", id: "model", authPath });
	await assert.rejects(evaluate({ provider: "provider", id: "model", authPath: tmpdir() }), /expected a file/i);
});

test("default pilot runs matched no-tool Pi SDK trials and restores the caller's profile", async (t) => {
	// These inherited switches must not disable or replace the isolated Persona.
	const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected fetch during offline smoke"); });
	const agentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_PERSONA_DISABLE = "1";
	process.env.PI_PERSONA_DEFAULT = "outside-profile";
	let report;
	try {
		report = await evaluate();
		assert.equal(process.env.PI_CODING_AGENT_DIR, agentDir);
		assert.equal(process.env.PI_PERSONA_DISABLE, "1");
		assert.equal(process.env.PI_PERSONA_DEFAULT, "outside-profile");
	} finally {
		delete process.env.PI_PERSONA_DISABLE;
		delete process.env.PI_PERSONA_DEFAULT;
	}
	assert.equal(exitCode(report), 0, JSON.stringify(report));
	assert.equal(fetch.mock.callCount(), 0);
	assert.equal(report.mode, "offline-smoke");
	assert.equal(report.host.pi, "1.10.0");
	assert.equal(report.suite, "observatory-locker-v1");
	assert.equal(report.controls.falseAccepts, 0);
	assert.equal(report.controls.falseRejections, 0);
	assert.ok(report.controls.rows.some((row: { shouldAccept: boolean }) => row.shouldAccept));
	assert.ok(report.controls.rows.some((row: { shouldAccept: boolean }) => !row.shouldAccept));
	assert.deepEqual(report.trials.map(({ caseId, arm, requests, personaPrompt, status, estimatedUsd }) =>
		[caseId, arm, requests, personaPrompt, status, estimatedUsd]), [
		["original", "plain", 1, false, "accepted", null],
		["original", "persona-direct", 1, true, "accepted", null],
		["revised", "plain", 1, false, "accepted", null],
		["revised", "persona-direct", 1, true, "accepted", null],
		["incomplete", "plain", 1, false, "accepted", null],
		["incomplete", "persona-direct", 1, true, "accepted", null],
	]);
});

test("a missing physical model records errors for all pairs without making or grading a request", async (t) => {
	const fetch = t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected fetch for an unavailable model"); });
	const report = await evaluate({ provider: "persona-no-such-provider", id: "no-such-model" });
	assert.equal(exitCode(report), 1);
	assert.equal(fetch.mock.callCount(), 0);
	assert.equal(report.mode, "live");
	assert.equal(report.trials.length, 6);
	assert.ok(report.trials.every((trial) => trial.requests === 0 && trial.status === "error" && trial.verdict === undefined));
	assert.deepEqual(report.arms.plain, { accepted: 0, rejected: 0, errors: 3, estimatedUsd: 0, usdPerCorrectAccepted: null });
});
