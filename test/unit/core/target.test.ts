import assert from "node:assert/strict";
import { test } from "node:test";
import { decideTarget, parseTarget, type TargetEvidence } from "../../../src/core/target.ts";

const work: TargetEvidence = { fresh: true, request: true, answer: false };
const trial = (changes: Partial<TargetEvidence> = {}, check = false, remaining = 1) =>
	decideTarget({ ...work, ...changes }, check, remaining).kind;

test("target preserves the user's condition and exact check; options never become commands", () => {
	assert.deepEqual(parseTarget("  Fix the parser\nKeep the API.  "), { objective: "Fix the parser\nKeep the API.", extra: 1 });
	assert.deepEqual(parseTarget(`--extra 3 --check 'npm test -- "CSV files"' Fix it`),
		{ objective: "Fix it", extra: 3, check: 'npm test -- "CSV files"' });
	assert.deepEqual(parseTarget('--check "npm test" --extra 0 -- pause'), { objective: "pause", extra: 0, check: "npm test" });
	for (const bad of ["", "--unknown task", "--extra 6 x", "--extra -1 x", "--extra 1.5 x", "--extra 2 --extra 1 x",
		'--check "a" --check "b" x', '--check "" x', '--check "open x', '--check "abc"xyz', '--check "abc"xyz "test" test', '--check test', "--", "x".repeat(4097)]) {
		assert.throws(() => parseTarget(bad), /\/target/, bad);
	}
});

test("a natural answer always stops; only the check itself can pass, never the objective", () => {
	const answer = { answer: true, request: false };
	assert.equal(trial(answer), "reported");
	assert.equal(trial({ ...answer, exit: 0 }, true, 0), "passed");
	for (const result of [{}, { exit: 1 }, { exit: 126 }, { unavailable: true }]) {
		assert.equal(trial({ ...answer, ...result }, true), "paused");
	}
	assert.equal(trial({ request: false }), "paused", "empty or interrupted stop");
	assert.equal(trial({ request: false, exit: 0 }, true), "paused");
});

test("only explicit, actionable requests with new evidence and budget can continue", () => {
	assert.equal(trial(), "continue");
	assert.equal(trial({}, true), "continue", "check not attempted yet");
	assert.equal(trial({ exit: 1 }, true), "continue");
	assert.equal(trial({ exit: 0 }, true), "paused", "no recheck loop on green");
	assert.equal(trial({ fresh: false }), "paused");
	assert.equal(trial({ unavailable: true }, true), "paused");
	assert.equal(trial({ answer: true }), "paused");
	assert.equal(trial({}, false, 0), "paused");
	for (const exit of [-1, 126, 127, 137, NaN]) assert.equal(trial({ exit }, true), "paused");
});
