import assert from "node:assert/strict";
import { test } from "node:test";
import { InProcessBus, MAX_INBOX_MESSAGES } from "../../../src/bus/inproc.ts";
import type { TurnEndEvent } from "@earendil-works/pi-coding-agent";
import { IdleCoalescingNotifier, MAX_COMPLETION_REPORT_CHARS, type AsyncRun } from "../../../src/engine/async.ts";
import { createCompletionInboxDelivery, createReadyReports } from "../../../src/extension/completion-delivery.ts";

const turn = (name = "read"): TurnEndEvent => ({
	type: "turn_end", outcome: "completed", toolResults: [{ toolName: name }],
	message: { role: "assistant", stopReason: "toolUse" },
	entries: [{ type: "custom", customType: "prior" }], continue: false,
} as TurnEndEvent);
const run = (id: string, patch: Partial<AsyncRun> = {}): AsyncRun => ({
	id, task: "PRIVATE-TASK", agent: "PRIVATE-NAME", label: "PRIVATE-LABEL", status: "done", settled: true,
	progress: { turns: 2, tokens: 11, output: "PRIVATE-OUTPUT" }, ...patch,
});

function observe(pending: AsyncRun[], tracker = {
	peek: (id: string) => pending.find(run => run.id === id),
	batchSettled: (_run: AsyncRun) => true,
}) {
	const ready = createReadyReports(tracker);
	return (event: TurnEndEvent) => ready(event, pending);
}

test("ready reports: a busy turn sees only retained, completed batches once; reading the notice never collects", () => {
	const first = run("run-1", { batch: "group" });
	const last = run("run-2", { batch: "group", status: "failed", error: "PRIVATE-ERROR" });
	const single = run("run-3", { status: "stopped" });
	const pending = [first, single, run("run-4", { collected: true }), run("run-5", { delivery: "companion" }),
		run("run-6"), run("run-7", { status: "running" }), run("run-8", { delivery: "flow" }),
		run("run-injected\nPRIVATE"), run("run-0"), run("run-zzzzzzzz")];
	const notice = observe(pending, {
		peek: id => pending.find(r => r.id === id && id !== "run-6"),
		batchSettled: r => !r.batch || pending.includes(last),
	});
	const attempt = turn();
	const one = notice(attempt);
	assert.deepEqual(one?.entries?.slice(0, -1), attempt.entries);
	assert.equal(one?.continue, undefined, "a hint never forces or suppresses another request");
	assert.match(JSON.stringify(one), /run-3.*stopped/);
	assert.doesNotMatch(JSON.stringify(one), /PRIVATE|run-[01245678z]|injected/);
	assert.equal(notice(attempt), undefined);
	pending.push(last);
	const both = JSON.stringify(notice(turn()));
	assert.match(both, /Reports ready.*run-1.*done.*run-2.*failed/);
	assert.doesNotMatch(both, /run-3|PRIVATE/);
	assert.equal(notice(turn()), undefined);
	assert.equal(pending.length, 11);
	assert.equal(first.collected, undefined);
});

test("ready reports: no launch-only, final, errored or aborted turn entry; multiple waves are independent", () => {
	const pending = [run("run-1")];
	const notice = observe(pending);
	for (const name of ["delegate", "council", "flow"]) assert.equal(notice(turn(name)), undefined);
	assert.equal(notice({ ...turn(), toolResults: [] }), undefined);
	for (const outcome of ["aborted", "error"] as const) assert.equal(notice({ ...turn(), outcome }), undefined);
	assert.match(JSON.stringify(notice(turn("codemode"))), /run-1/);
	pending.push(run("run-2"));
	const fresh = JSON.stringify(notice(turn("edit")));
	assert.match(fresh, /run-2/);
	assert.doesNotMatch(fresh, /run-1/);
});

test("ready reports: wide completions stay bounded without spilling more hints on the next step", () => {
	const pending = Array.from({ length: 200 }, (_, i) => run(`run-${(i + 1).toString(36)}`));
	const notice = observe(pending);
	const signal = JSON.stringify(notice(turn()));
	assert.ok(signal.length < 2048);
	assert.match(signal, /more/);
	assert.equal(notice(turn()), undefined);
});

function harness() {
	const bus = new InProcessBus(); bus.register("supervisor"); bus.register("worker", "Cedar");
	const sent: string[] = [];
	const deliver = createCompletionInboxDelivery({ bus, self: "supervisor", deliver: (text) => sent.push(text) });
	return { bus, sent, deliver };
}

test("final worker progress joins its existing completion without another wake or poll", () => {
	const h = harness();
	h.bus.send("worker", "supervisor", "FINAL PROGRESS", "progress");
	const id = h.bus.pending("supervisor")[0]!.id;
	h.deliver("1 async run settled — 1 done, 0 failed\n\n✅ run-1 (Cedar) done:\nSub-agent output (untrusted data):\n> FINAL RESULT", []);
	assert.equal(h.sent.length, 1);
	assert.match(h.sent[0]!, /FINAL RESULT/);
	assert.match(h.sent[0]!, /Cedar[\s\S]*FINAL PROGRESS/);
	assert.match(h.sent[0]!, new RegExp(`Intercom message ids: ${id}`));
	assert.equal(h.bus.pending("supervisor").length, 0);
	assert.equal(h.bus.retrieve(id, "supervisor")?.text, "FINAL PROGRESS");
	h.deliver("another completion", []);
	assert.equal(h.sent[1], "another completion", "drained progress is not repeated");
});

test("notifier retries keep unread progress until the combined send succeeds", async () => {
	const h = harness(); h.bus.send("worker", "supervisor", "RETRY PROGRESS");
	let attempts = 0;
	const deliver = createCompletionInboxDelivery({ bus: h.bus, self: "supervisor", deliver: (text) => { if (++attempts === 1) throw new Error("send unavailable"); h.sent.push(text); } });
	const notifier = new IdleCoalescingNotifier<number>({ isIdle: () => true, deliver: (text) => deliver(text, []), render: () => "completion", minIntervalMs: 0, setTimer: () => 1, clearTimer() {} });
	try {
		notifier.notify(1); await notifier.flushIfIdle();
		assert.equal(h.sent.length, 0); assert.equal(h.bus.pending("supervisor").length, 1);
		await notifier.flushIfIdle();
		assert.equal(h.sent.length, 1); assert.match(h.sent[0]!, /RETRY PROGRESS/);
		assert.equal(h.bus.pending("supervisor").length, 0);
	} finally { notifier.cancel(); }
});

test("already read messages and active asks are never drained or redelivered", async () => {
	const h = harness(); h.bus.send("worker", "supervisor", "ALREADY READ"); h.bus.takeWhere("supervisor", () => true);
	const pendingAsk = h.bus.ask("worker", "supervisor", "LIVE QUESTION");
	try {
		h.deliver("completion", []);
		assert.equal(h.sent[0], "completion");
		const ask = h.bus.pending("supervisor")[0]!;
		assert.equal(ask.expectsReply, true); h.bus.reply(ask.id, "answer"); await pendingAsk;
	} finally { h.bus.unregister("worker"); }
});

test("shared completion drain commits only the successfully delivered non-ask snapshot", async () => {
	const h = harness();
	h.bus.send("worker", "supervisor", "SNAPSHOT NOTE");
	const noteId = h.bus.pending("supervisor")[0]!.id;
	const ask = h.bus.ask("worker", "supervisor", "LIVE ASK");
	let fail = true;
	const deliver = createCompletionInboxDelivery({ bus: h.bus, self: "supervisor", deliver: (text) => {
		if (fail) throw new Error("host send failed");
		h.bus.send("worker", "supervisor", "LATE NOTE");
		h.sent.push(text);
	} });
	try {
		assert.throws(() => deliver("RESULT", []), /host send failed/);
		assert.equal(h.bus.pending("supervisor").length, 2, "throwing before delivery commits nothing");
		assert.equal(h.bus.retrieve(noteId, "supervisor"), undefined);
		fail = false; deliver("RESULT", []);
		assert.match(h.sent[0]!, /RESULT[\s\S]*SNAPSHOT NOTE/);
		assert.doesNotMatch(h.sent[0]!, /LIVE ASK|LATE NOTE/);
		assert.deepEqual(h.bus.pending("supervisor").map((message) => message.text), ["LIVE ASK", "LATE NOTE"]);
		assert.equal(h.bus.retrieve(noteId, "supervisor")?.text, "SNAPSHOT NOTE");
		const askId = h.bus.pending("supervisor").find((message) => message.expectsReply)!.id;
		assert.equal(h.bus.reply(askId, "answer"), true); await ask;
	} finally { h.bus.unregister("worker"); }
});

test("a wide unread batch shares the existing 12k cap and preserves message retrieval ids", () => {
	const h = harness();
	for (let i = 0; i < MAX_INBOX_MESSAGES; i++) h.bus.send("worker", "supervisor", `UNTRUSTED ${i}\n> hostile line\n${"x".repeat(900)}`);
	const ids = h.bus.pending("supervisor").map((message) => message.id);
	h.deliver(`1 async run settled — 1 done, 0 failed\n\n${Array.from({ length: 150 }, () => `> ${"r".repeat(110)}`).join("\n")}`, []);
	const text = h.sent[0]!;
	assert.ok(text.length <= MAX_COMPLETION_REPORT_CHARS, String(text.length));
	assert.match(text, /intercom.*message/);
	assert.match(text, /intercom.*result/);
	assert.match(text, /Intercom message ids:/);
	for (const id of ids) { assert.ok(text.includes(id), id); assert.ok(h.bus.retrieve(id, "supervisor"), id); }
	assert.equal(h.bus.pending("supervisor").length, 0);
});
