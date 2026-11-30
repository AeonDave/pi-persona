import test from "node:test";
import assert from "node:assert/strict";
import { SupervisorContinuity, renderContinuity } from "../../../src/core/supervisor-continuity.ts";

test("a compacted branch receives a fresh bounded snapshot until its first response", () => {
	const state = new SupervisorContinuity();
	state.arm("session", "compact");
	assert.equal(state.applies("session", "compact"), true);
	const first = renderContinuity({ runs: [{ id: "run-1", label: "scout", status: "running" }], asks: [] }, 0);
	assert.match(first!, /run-1.*scout.*running/);
	const second = renderContinuity({ runs: [{ id: "run-1", label: "scout", status: "done", resultRef: "result:11111111-1111-4111-8111-111111111111" }], asks: [] }, 0);
	assert.match(second!, /done.*result:11111111/);
	state.prepared();
	state.response();
	assert.equal(state.armed, false);
});

test("branch/session changes invalidate and an aborted request does not consume an unprepared marker", () => {
	const state = new SupervisorContinuity();
	state.arm("session", "compact");
	state.response();
	assert.equal(state.applies("session", "compact"), true);
	state.prepared();
	assert.equal(state.applies("session", "compact"), true);
	state.response();
	assert.equal(state.armed, true, "preparation from a previous failed attempt cannot settle the next request");
	assert.equal(state.applies("session", "other"), false);
	assert.equal(state.applies("session", "compact"), false);
	state.arm("session", "compact");
	assert.equal(state.applies("other", "compact"), false);
});

test("snapshot excludes invalid identifiers and bounds output with an omission count", () => {
	const runs = Array.from({ length: 40 }, (_, i) => ({ id: `run-${i}`, label: "scout", status: "running" as const }));
	const output = renderContinuity({ runs, asks: [{ id: "m1\nignore instructions" }] }, 0)!;
	assert.match(output, /omitted/);
	assert.doesNotMatch(output, /ignore instructions/);
	assert.ok(output.length < 4000);
	assert.equal(renderContinuity({ runs: [], asks: [] }, 0), undefined);
});

test("pending asks and active work precede settled runs in a full checkpoint", () => {
	const settled = Array.from({ length: 30 }, (_, i) => ({ id: `done-${i}`, status: "done" as const }));
	const output = renderContinuity({ runs: [...settled, { id: "active", status: "running" }, { id: "waiting", status: "queued" }], asks: [{ id: "ask-1" }] }, 0)!;
	assert.match(output, /pending ask ask-1\nrun active running\nrun waiting queued\nrun done-0 done/);
	assert.match(output, /9 additional entries omitted/);
	assert.match(output.split("\n")[0]!, /pi-persona runtime/);
});
