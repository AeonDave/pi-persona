import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs, { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { CONVERSATION_RETENTION_MS, ConversationStore } from "../../src/conversations/store.ts";
import type { ConversationCommit } from "../../src/conversations/types.ts";
import { startConversationMaintenance, sweepConversations } from "../../src/conversations/maintenance.ts";

function fixture(t: TestContext) {
	const agent = mkdtempSync(join(tmpdir(), "persona-maintenance-"));
	t.after(() => rmSync(agent, { recursive: true, force: true }));
	const old = Date.now() - CONVERSATION_RETENTION_MS - 60_000;
	function owner(name: string, dir = join(agent, "sessions", `--${name}--`)) {
		mkdirSync(dir, { recursive: true });
		const manager = SessionManager.create(agent, dir);
		manager.appendMessage({ role: "user", content: name, timestamp: old });
		const file = manager.getSessionFile()!;
		let now = old, n = 0;
		const store = new ConversationStore({ sessionFile: file, sessionId: manager.getSessionId(), now: () => now,
			entries: () => manager.getEntries(), append: (type, data) => { manager.appendCustomEntry(type, data); } });
		function save(extra: Partial<ConversationCommit> = {}) {
			const result = store.create();
			assert.ok(result.ok);
			const lease = result.value;
			const id = `run-${++n}`;
			writeFileSync(lease.file, "worker transcript\n");
			assert.ok(lease.commit({ runId: id, rootRunId: id, cwd: agent, persona: null, model: "fixture/model", fingerprint: "a".repeat(64),
				spec: { agent: "scout", task: "inspect" }, ...extra }).ok);
			lease.release();
			utimesSync(lease.file, now / 1000, now / 1000);
			return lease.file;
		}
		return { file, manager, store, save, recent: () => { now = Date.now(); } };
	}
	return { agent, old, owner };
}

test("a different project reaps old closed sessions, not their parent, ordinal, retained worktree or recent workers", async (t) => {
	const h = fixture(t);
	const abandoned = h.owner("abandoned");
	const plain = abandoned.save(), cached = abandoned.save({ cached: true });
	const tree = mkdtempSync(join(tmpdir(), "pi-persona-wt-"));
	t.after(() => rmSync(tree, { recursive: true, force: true }));
	writeFileSync(join(tree, "unapplied"), "keep");
	const retained = abandoned.save({ worktree: { path: tree, root: h.agent, baseCommit: "a".repeat(40) } });
	const ordinal = join(dirname(plain), "run-ordinal");
	writeFileSync(ordinal, "42\n");
	const parent = readFileSync(abandoned.file);
	const current = h.owner("current");
	current.recent();
	const recent = current.save();
	await sweepConversations(h.agent, current.manager);
	assert.equal(existsSync(cached), false);
	assert.equal(existsSync(plain), false);
	assert.deepEqual(readFileSync(abandoned.file), parent);
	assert.equal(readFileSync(ordinal, "utf8"), "42\n");
	assert.equal(readFileSync(join(tree, "unapplied"), "utf8"), "keep");
	for (const path of [recent, retained]) assert.ok(existsSync(path));
});

test("maintenance covers a custom session directory on reopen, with no new delegate and no admission lock", async (t) => {
	const h = fixture(t);
	const dir = join(h.agent, "custom");
	const a = h.owner("a", dir), b = h.owner("b", dir);
	const stale = a.save(), sibling = b.save();
	const guard = join(dirname(stale), "admission.lock");
	writeFileSync(guard, JSON.stringify({ pid: process.pid }));
	await sweepConversations(h.agent, SessionManager.open(a.file));
	assert.ok(existsSync(guard));
	assert.equal(existsSync(stale), false);
	assert.equal(existsSync(sibling), false);
});

test("concurrent sweeps skip busy, uncertain, linked and unprovable owners, and retry after release", async (t) => {
	const h = fixture(t);
	const a = h.owner("busy");
	const busy = a.save(), live = a.save(), linked = a.save(), pending = a.save();
	const acquired = a.store.acquire("run-1");
	assert.ok(acquired.ok);
	writeFileSync(live.replace(/\.jsonl$/, ".lock"), JSON.stringify({ pid: 2147483647, externalWriter: "launching" }));
	linkSync(linked, join(h.agent, "linked"));
	writeFileSync(pending.replace(/\.jsonl$/, ".forgotten"), "pending");
	const corrupt = h.owner("truncated"), unsafe = corrupt.save();
	writeFileSync(corrupt.file, "{", { flag: "a" });
	const missing = h.owner("missing"), orphan = missing.save();
	unlinkSync(missing.file);
	const elsewhere = h.owner("other", join(h.agent, "other")), external = elsewhere.save();
	symlinkSync(dirname(elsewhere.file), join(h.agent, "sessions", "--linked--"), "junction");
	const ok = h.owner("eligible").save();
	await Promise.all([sweepConversations(h.agent), sweepConversations(h.agent)]);
	for (const path of [busy, live, linked, pending, unsafe, orphan, external]) assert.ok(existsSync(path), path);
	assert.equal(existsSync(ok), false);
	acquired.value.lease.release();
	await sweepConversations(h.agent);
	assert.equal(existsSync(busy), false);
});

test("maintenance reaches orphaned files past a page and completes an interrupted forget without guessing about pending work", async (t) => {
	const h = fixture(t);
	const a = h.owner("crash");
	const cleaned = a.save(), dir = dirname(cleaned);
	const marker = cleaned.replace(/\.jsonl$/, ".forgotten");
	writeFileSync(marker, "cleaned");
	for (let i = 0; i < 270; i++) {
		const path = join(dir, `${randomUUID()}.jsonl`);
		writeFileSync(path, "orphan");
		utimesSync(path, h.old / 1000, h.old / 1000);
	}
	const fresh = join(dir, `${randomUUID()}.jsonl`);
	writeFileSync(fresh, "recent");
	await sweepConversations(h.agent, undefined, AbortSignal.abort());
	assert.ok(existsSync(cleaned));
	await sweepConversations(h.agent);
	assert.equal(existsSync(cleaned), false);
	assert.equal(readFileSync(marker, "utf8"), "cleaned", "until the forget can be recorded on the right branch");
	assert.equal(a.store.listAll()[0]?.reason, "cleanup-pending");
	assert.ok((await a.store.forget("run-1")).ok);
	assert.deepEqual(readdirSync(dir).map(name => join(dir, name)), [fresh]);
});

test("large abandoned sessions confirm orphan keys across read boundaries without loading the entire parent", async (t) => {
	const h = fixture(t);
	const a = h.owner("large");
	const old = a.save();
	const key = randomUUID();
	const mentioned = join(dirname(old), `${key}.jsonl`);
	const orphan = join(dirname(old), `${randomUUID()}.jsonl`);
	for (const file of [mentioned, orphan]) {
		writeFileSync(file, "stranded");
		utimesSync(file, h.old / 1000, h.old / 1000);
	}
	const size = 1024 * 1024;
	const prefix = '{"type":"custom","data":"';
	writeFileSync(a.file, prefix + " ".repeat(size - readFileSync(a.file).length - prefix.length - 10) + key + '"}\n', { flag: "a" });
	let wholeReads = 0;
	const original = fs.readFileSync;
	fs.readFileSync = ((file: string, ...args: unknown[]) => {
		if (file === a.file) wholeReads++;
		return (original as (...args: unknown[]) => unknown)(file, ...args);
	}) as typeof fs.readFileSync;
	syncBuiltinESMExports();
	try { await sweepConversations(h.agent); }
	finally { fs.readFileSync = original; syncBuiltinESMExports(); }
	assert.equal(wholeReads, 0);
	assert.ok(existsSync(mentioned));
	assert.equal(existsSync(orphan), false);
	assert.equal(existsSync(old), false);
});

test("daily maintenance retries a previously busy worker and shutdown disarms it", async (t) => {
	const h = fixture(t);
	const a = h.owner("daily");
	const old = a.save();
	const busy = a.store.acquire("run-1");
	assert.ok(busy.ok);
	t.mock.timers.enable({ apis: ["setInterval"] });
	const day = 24 * 60 * 60 * 1000;
	let starts = 0;
	const stop = startConversationMaintenance(h.agent, {
		getSessionFile: () => { starts++; return a.file; },
		getSessionId: () => a.manager.getSessionId(), getEntries: () => a.manager.getEntries(),
	});
	try {
		await t.waitFor(() => { t.mock.timers.tick(day); assert.ok(starts > 1); });
		assert.ok(existsSync(old));
		busy.value.lease.release();
		await t.waitFor(() => { t.mock.timers.tick(day); assert.equal(existsSync(old), false); });
	} finally { await Promise.all(stop()); }
	const stopped = starts;
	t.mock.timers.tick(day * 2);
	assert.equal(starts, stopped);
});

test("maintenance rechecks a peer promotion between discovery and the lineage lock", async (t) => {
	const h = fixture(t);
	const a = h.owner("promotion");
	const file = a.save({ cached: true });
	const peer = SessionManager.open(a.file);
	let peerTime = h.old;
	const other = new ConversationStore({ sessionFile: a.file, sessionId: peer.getSessionId(), now: () => peerTime, entries: () => peer.getEntries(),
		append: (type, data) => { peer.appendCustomEntry(type, data); } });
	const original = fs.linkSync;
	let injected = false, committed = false;
	fs.linkSync = (src, dest) => {
		if (!injected && dest === file.replace(/\.jsonl$/, ".lock")) {
			injected = true;
			const acquired = other.acquire("run-1");
			assert.ok(acquired.ok);
			const { lease, record } = acquired.value;
			try {
				const { cached: _cached, ...fields } = record;
				peerTime = Date.now();
				committed = lease.commit({ ...fields, runId: "run-2", previousRunId: record.runId }).ok;
			} finally { lease.release(); }
		}
		return original(src, dest);
	};
	syncBuiltinESMExports();
	try { await sweepConversations(h.agent, a.manager); }
	finally { fs.linkSync = original; syncBuiltinESMExports(); }
	assert.ok(injected && committed);
	assert.ok(existsSync(file));
});

test("a vanished owned temporary worktree no longer strands an expired transcript or prevents explicit forget", async (t) => {
	const h = fixture(t);
	const a = h.owner("vanished");
	const worktree = { path: join(tmpdir(), `pi-persona-wt-${randomUUID()}`), root: h.agent, baseCommit: "a".repeat(40) };
	const expired = a.save({ worktree });
	const discard = a.save({ worktree });
	assert.ok((await a.store.forget("run-2")).ok);
	assert.equal(existsSync(discard), false);
	await sweepConversations(h.agent);
	assert.equal(existsSync(expired), false);
});
