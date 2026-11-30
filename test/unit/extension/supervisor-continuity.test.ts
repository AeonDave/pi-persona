import assert from "node:assert/strict";
import { test } from "node:test";
import type { StopReason } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installSupervisorContinuity } from "../../../src/extension/supervisor-continuity.ts";

test("only the armed native summary prepares a checkpoint and inactive requests skip branch traversal", () => {
	type Handler = (event: unknown, ctx: unknown) => { messages: unknown[] } | undefined;
	const hooks = new Map<string, Handler>();
	const pi = { on: (name: string, handler: Handler) => hooks.set(name, handler) } as unknown as ExtensionAPI;
	const compaction = { type: "compaction", id: "entry", timestamp: "2026-10-20T10:00:00.000Z" };
	let branchReads = 0;
	let snapshots = 0;
	const ctx = { sessionManager: {
		getSessionId: () => "session",
		getBranch: () => { branchReads++; return [compaction]; },
	} };
	installSupervisorContinuity(pi, () => {
		snapshots++;
		return { runs: [], asks: [{ id: "m1" }] };
	});
	const request = (messages: unknown[]) => hooks.get("context_with_system")!({ messages }, ctx);
	const response = (stopReason: StopReason) => hooks.get("turn_end")!({ message: { role: "assistant", stopReason } }, ctx);
	assert.equal(request([]), undefined);
	assert.equal(branchReads, 0);
	hooks.get("session_compact")!({ compactionEntry: compaction }, ctx);
	const summary = { role: "compactionSummary", summary: "original", timestamp: Date.parse(compaction.timestamp), tokensBefore: 900 };
	assert.equal(request([{ ...summary, timestamp: 0 }]), undefined);
	response("stop");
	assert.equal(snapshots, 0);
	const user = { role: "user", content: "question" };
	const projected = request([summary, user]);
	const updated = projected?.messages[0] as typeof summary;
	assert.ok(updated);
	assert.match(updated.summary, /^original\n\n\[Supervisor continuity.*pi-persona runtime.*\]\npending ask m1$/);
	assert.deepEqual(updated, { ...summary, summary: updated.summary });
	assert.equal(projected?.messages[1], user);
	assert.equal(summary.summary, "original");
	for (const reason of ["aborted", "error", "pending", "length", "deferred"] as const) {
		response(reason);
		assert.ok(request([summary, user]), `a ${reason} turn keeps the checkpoint for recovery`);
	}
	response("toolUse");
	const readsAtSettlement = branchReads;
	assert.equal(request([summary, user]), undefined);
	assert.equal(branchReads, readsAtSettlement);
	assert.equal(snapshots, 6);
});
