import assert from "node:assert/strict";
import { test } from "node:test";
import { freshVerificationConflict } from "../../../src/core/fresh-verification.ts";

const verifier = { agent: "qa", mayWrite: false };
const writer = { agent: "operator", mayWrite: true };
const reader = { agent: "reader", mayWrite: false };
const live = (row: typeof writer) => ({ agent: row.agent, id: "run-1", mutates: row.mayWrite });

test("verification order only considers admitted writers; dropping a verifier rejects the whole call", () => {
	const gate = (tasks: typeof writer[], concurrency: number, limit = 3) =>
		freshVerificationConflict(tasks, [], ["qa"], limit, concurrency);
	assert.equal(gate([writer, reader, verifier], 1), undefined);
	assert.equal(gate([writer, reader, verifier], 2)?.kind, "parallel");
	assert.equal(gate([writer, verifier, writer], 1)?.kind, "order");
	assert.equal(gate([verifier, writer], 2, 1), undefined);
	assert.equal(gate([writer, verifier], 1, 1)?.kind, "truncated");
	assert.equal(gate([verifier, { ...verifier, mayWrite: true }], 2), undefined);
});

test("declared verification and mutation cannot overlap in either direction, including across single and batch calls", () => {
	const gate = (tasks: typeof writer[], active: typeof writer[], names = ["qa"]) =>
		freshVerificationConflict(tasks, active.map(live), names, 2, 1);
	assert.equal(gate([reader, writer], [verifier])?.kind, "live-verifier");
	assert.equal(gate([reader, verifier], [writer])?.kind, "live-writer");
	assert.equal(gate([reader, reader, writer], [verifier]), undefined);
	assert.equal(gate([reader], [verifier, writer]), undefined);
	assert.equal(gate([writer], [verifier], []), undefined);
	assert.equal(gate([writer], []), undefined);
});
