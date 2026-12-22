import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import type { PathLike } from "node:fs";
import { existsSync, mkdtempSync, readdirSync, rmSync, truncateSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { CONVERSATION_ENTRY, CONVERSATION_MAX_FILE_BYTES, CONVERSATION_MAX_LINEAGES, CONVERSATION_MAX_TOTAL_BYTES, CONVERSATION_RETENTION_MS, ConversationStore } from "../../../src/conversations/store.ts";

test("conversation leases persist, reject concurrent and stale continuations, and honor branches", () => {
	const dir = mkdtempSync(join(tmpdir(), "persona-conversation-"));
	try {
		const entries: unknown[] = [];
		const options = { sessionId: "session-a", sessionFile: join(dir, "parent.jsonl"), entries: () => entries,
			append: (customType: string, data: unknown) => { entries.push({ type: "custom", customType, data }); } };
		const first = new ConversationStore(options);
		const leaseResult = first.create();
		assert.equal(leaseResult.ok, true);
		if (!leaseResult.ok) return;
		const lease = leaseResult.value;
		writeFileSync(lease.file, "{\"type\":\"session\"}\n");
		const saved = lease.commit({ rootRunId: "run-1", runId: "run-1", cwd: dir, persona: null,
			fingerprint: "a".repeat(64), spec: { agent: "scout", task: "inspect" }, model: "provider/model" });
		assert.equal(saved.ok, true);
		const second = new ConversationStore(options);
		assert.equal(second.acquire("run-1").ok, false);
		assert.equal(second.listAll()[0]?.reason, "busy");
		assert.deepEqual(second.list(), []);
		lease.release();
		const resumed = second.acquire("run-1");
		assert.equal(resumed.ok, true);
		if (!resumed.ok) return;
		assert.equal(resumed.value.lease.commit({ ...saved.value, runId: "run-2", previousRunId: "run-1" }).ok, true);
		resumed.value.lease.release();
		assert.equal(first.acquire("run-1").ok, false);
		assert.equal(first.acquire("run-2", entries.slice(0, 1)).ok, false);
		assert.deepEqual(first.list(entries.slice(0, 1)), []);
		assert.equal(first.list().at(0)?.runId, "run-2");
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a verifiably stale lock remains visible as resumable without a listing mutation", () => {
	const dir = mkdtempSync(join(tmpdir(), "persona-conversation-stale-lock-"));
	try {
		const entries: unknown[] = [];
		const store = new ConversationStore({ sessionId: "owner", sessionFile: join(dir, "parent"), entries: () => entries,
			append: (customType, data) => { entries.push({ type: "custom", customType, data }); } });
		const created = store.create();
		assert.ok(created.ok);
		writeFileSync(created.value.file, "saved");
		assert.ok(created.value.commit({ rootRunId: "run-1", runId: "run-1", cwd: dir, persona: null,
			fingerprint: "a".repeat(64), spec: { agent: "scout", task: "inspect" }, model: "provider/model" }).ok);
		created.value.release();
		const lock = created.value.file.replace(/\.jsonl$/, ".lock");
		writeFileSync(lock, JSON.stringify({ pid: 2147483647, token: "stale" }));
		assert.equal(store.listAll()[0]?.available, true);
		assert.equal(existsSync(lock), true, "listing never removes a lock");
		const acquired = store.acquire("run-1");
		assert.ok(acquired.ok);
		acquired.value.lease.release();
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test("two stale-lock reclaimers cannot both admit a transcript writer", () => {
	const h = storeFixture("persona-conversation-reclaim-race-");
	try {
		const saved = h.commit();
		const path = saved.file.replace(/\.jsonl$/, ".lock");
		writeFileSync(path, DEAD);
		const original = fs.unlinkSync;
		let contender: ReturnType<ConversationStore["acquire"]> | undefined;
		let injected = false;
		fs.unlinkSync = ((candidate: PathLike) => {
			if (!injected && String(candidate) === path) {
				injected = true;
				contender = h.store.acquire(saved.runId);
			}
			original(candidate);
		}) as typeof original;
		syncBuiltinESMExports();
		try {
			const first = h.store.acquire(saved.runId);
			assert.equal(injected, true, "the competing admission ran immediately before stale lock removal");
			assert.equal(Number(first.ok) + Number(contender?.ok), 1, "exactly one writer may own the transcript");
			assert.equal(h.store.acquire(saved.runId).ok, false, "the winning lease must still exclude a third writer");
			if (first.ok) first.value.lease.release();
			if (contender?.ok) contender.value.lease.release();
			assert.equal(h.store.listAll()[0]?.available, true);
		} finally { fs.unlinkSync = original; syncBuiltinESMExports(); }
	} finally { h.close(); }
});

test("failed post-lock continuation validation releases its lease without deleting the saved transcript", () => {
	const dir = mkdtempSync(join(tmpdir(), "persona-conversation-admission-error-"));
	try {
		const entries: unknown[] = [];
		let failAfterLock = false;
		let file: string;
		const store = new ConversationStore({ sessionId: "owner", sessionFile: join(dir, "parent"),
			entries: () => {
				if (failAfterLock && existsSync(file.replace(/\.jsonl$/, ".lock"))) throw new Error("history temporarily unavailable");
				return entries;
			},
			append: (customType, data) => { entries.push({ type: "custom", customType, data }); } });
		const created = store.create();
		assert.ok(created.ok);
		file = created.value.file;
		writeFileSync(file, "saved transcript");
		assert.ok(created.value.commit({ rootRunId: "run-1", runId: "run-1", cwd: dir, persona: null,
			fingerprint: "a".repeat(64), spec: { agent: "scout", task: "inspect" }, model: "provider/model" }).ok);
		created.value.release();
		failAfterLock = true;
		const rejected = store.acquire("run-1");
		assert.equal(rejected.ok, false);
		assert.equal(existsSync(file.replace(/\.jsonl$/, ".lock")), false, "no writer was admitted, so the failed admission must release its lease");
		assert.equal(existsSync(file), true, "saved transcripts remain available for another admission");
		failAfterLock = false;
		const resumed = store.acquire("run-1");
		assert.ok(resumed.ok);
		resumed.value.lease.release();
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test("sessionless storage and invalid model metadata fail closed", () => {
	const store = new ConversationStore({ sessionId: "s", sessionFile: undefined, entries: () => [], append: () => {} });
	assert.equal(store.create().ok, false);
});

test("releasing an unindexed fresh attempt removes its transcript and frees its quota", () => {
	const dir = mkdtempSync(join(tmpdir(), "persona-conversation-failed-"));
	try {
		const store = new ConversationStore({ sessionId: "owner", sessionFile: join(dir, "parent"), entries: () => [], append: () => { throw new Error("disk full"); } });
		for (let i = 0; i < 65; i++) {
			const created = store.create();
			assert.ok(created.ok);
			writeFileSync(created.value.file, "failed transcript");
			assert.equal(created.value.commit({ rootRunId: `run-${i}`, runId: `run-${i}`, cwd: dir, persona: null,
				fingerprint: "a".repeat(64), spec: { agent: "scout", task: "inspect" }, model: "provider/model" }).ok, false);
			created.value.release();
			assert.equal(existsSync(created.value.file), false);
		}
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

function storeFixture(prefix: string) {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	// Reclaim confirms an unindexed key against the session file, which Pi has written by the first turn.
	writeFileSync(join(dir, "parent"), SESSION_HEADER);
	const entries: unknown[] = [];
	let now = 1_000;
	let corrupt = false;
	const store = new ConversationStore({ sessionId: "owner", sessionFile: join(dir, "parent"), now: () => now,
		entries: () => corrupt ? [...entries, { type: "custom", customType: CONVERSATION_ENTRY, data: { owner: (entries[0] as { data: { owner: string } }).data.owner } }] : entries,
		append: (customType, data) => { entries.push({ type: "custom", customType, data }); } });
	let runs = 0;
	const commit = (worktree?: { path: string; root: string; baseCommit: string }, cached = false) => {
		const created = store.create();
		assert.ok(created.ok, created.ok ? "" : created.error);
		writeFileSync(created.value.file, "saved");
		const runId = `run-${++runs}`;
		assert.ok(created.value.commit({ rootRunId: runId, runId, cwd: dir, persona: null, fingerprint: "a".repeat(64),
			spec: { agent: "scout", task: "inspect" }, model: "provider/model", ...(worktree ? { worktree } : {}), ...(cached ? { cached: true as const } : {}) }).ok);
		created.value.release();
		return { file: created.value.file, runId };
	};
	const orphan = (owner: string | undefined) => {
		const key = randomUUID();
		const file = join(dir, "persona-workers", workerDirName(dir), `${key}.jsonl`);
		writeFileSync(file, "orphaned transcript");
		if (owner !== undefined) writeFileSync(file.replace(/\.jsonl$/, ".lock"), owner);
		return file;
	};
	return { dir, store, commit, orphan, advance: (ms: number) => { now += ms; }, corrupt: (value: boolean) => { corrupt = value; }, close: () => rmSync(dir, { recursive: true, force: true }) };
}

test("rejected resume trims only Pi's two empty, unbilled abort forms and never touches a changed prefix", () => {
	const h = storeFixture("persona-conversation-rejection-");
	try {
		const created = h.store.create();
		assert.ok(created.ok);
		const { file } = created.value;
		const prefix = '{"type":"message","id":"root"}\n';
		writeFileSync(file, prefix);
		assert.ok(created.value.commit({ rootRunId: "run-1", runId: "run-1", cwd: h.dir, persona: null,
			fingerprint: "a".repeat(64), spec: { agent: "scout", task: "inspect" }, model: "provider/model" }).ok);
		created.value.release();
		const retry = h.store.acquire("run-1");
		assert.ok(retry.ok);
		const empty = { type: "text", text: "" };
		const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
		const lease = retry.value.lease;
		function check(content: unknown[], ok: boolean, override = {}, head = prefix) {
			const user = { type: "message", id: "one", parentId: "root", message: { role: "user", content: [{ type: "text", text: "retry" }] } };
			const end = { type: "message", id: "two", parentId: "one", message: { role: "assistant", content, usage, stopReason: "aborted", ...override } };
			const bytes = head + JSON.stringify(user) + "\n" + JSON.stringify(end) + "\n";
			writeFileSync(file, bytes);
			assert.equal(lease.restoreRejectedResume(), ok);
			assert.equal(fs.readFileSync(file, "utf8"), ok ? prefix : bytes);
		}
		check([], true);
		check([{ ...empty, text: " " }], false);
		check([{ ...empty, type: "thinking" }], false);
		check([{ ...empty, signature: "retained" }], false);
		check([empty, empty], false);
		check([empty], false, { stopReason: "stop" });
		check([empty], false, { usage: { ...usage, input: 1 } });
		check([empty], false, { usage: { ...usage, cost: { ...usage.cost, total: 1 } } });
		check([empty], false, {}, prefix.replace("message", "changed"));
		check([empty], true);
		lease.release();
	} finally { h.close(); }
});

function workerDirName(dir: string): string {
	return readdirSync(join(dir, "persona-workers"))[0]!;
}
const DEAD = JSON.stringify({ pid: 2147483647, token: "dead" });
const SESSION_HEADER = '{"type":"session","id":"owner"}\n';

test("releasing a fresh uncommitted lease does not read session history", () => {
	const dir = mkdtempSync(join(tmpdir(), "persona-conversation-stale-ctx-"));
	try {
		let stale = false;
		const store = new ConversationStore({ sessionId: "owner", sessionFile: join(dir, "parent"),
			entries: () => { if (stale) throw new Error("This extension ctx is stale"); return []; }, append: () => {} });
		const created = store.create();
		assert.ok(created.ok);
		writeFileSync(created.value.file, "aborted transcript");
		stale = true;
		created.value.release();
		assert.equal(existsSync(created.value.file), false);
		assert.equal(existsSync(created.value.file.replace(/\.jsonl$/, ".lock")), false);
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test("launch advisory observes lineage pressure without reclaiming or counting a resume as new", () => {
	const h = storeFixture("persona-conversation-preflight-count-");
	try {
		assert.deepEqual(h.store.launchWarnings(1), []);
		assert.equal(existsSync(join(h.dir, "persona-workers")), false, "preflight does not create storage");
		const saved = h.commit();
		const dead = h.orphan(DEAD);
		for (let i = 2; i < CONVERSATION_MAX_LINEAGES - 1; i++) h.orphan(JSON.stringify({ pid: process.pid }));
		assert.match(h.store.launchWarnings(2).join("\n"), /lineage.*1.*2.*reclaim/i);
		const busy = h.orphan(JSON.stringify({ pid: process.pid }));
		const before = readdirSync(dirname(busy));
		assert.match(h.store.launchWarnings(1).join("\n"), /lineage.*full.*reclaim/i);
		const resumed = h.store.acquire(saved.runId);
		assert.ok(resumed.ok);
		try { assert.deepEqual(h.store.launchWarnings(0, resumed.value.record.key), []); }
		finally { resumed.value.lease.release(); }
		assert.deepEqual(readdirSync(dirname(busy)), before, "advice neither reclaims nor reserves");
		assert.ok(existsSync(dead));
		const launched = h.store.create();
		assert.ok(launched.ok, "writer is still allowed to reclaim and admit a new transcript");
		launched.value.release();
		assert.equal(existsSync(dead), false);
	} finally { h.close(); }
});

test("pressure rotates only the oldest idle, intact cached first turn, without hiding older saved workers", () => {
	const h = storeFixture("persona-conversation-rotate-");
	try {
		const saved = h.commit();
		const retained = h.commit({ path: join(h.dir, "worktree"), root: h.dir, baseCommit: "a".repeat(40) });
		const cache = () => h.commit(undefined, true);
		const busy = cache(), changed = cache(), pending = cache();
		const held = h.store.acquire(busy.runId);
		assert.ok(held.ok);
		writeFileSync(changed.file, "changed");
		writeFileSync(pending.file.replace(/\.jsonl$/, ".forgotten"), "pending");
		const oldest = cache();
		h.advance(1);
		const recent = cache();
		for (let n = 7; n < CONVERSATION_MAX_LINEAGES; n++) h.commit();
		assert.ok(existsSync(oldest.file), "no rotation until capacity is needed");
		assert.deepEqual(h.store.launchWarnings(1), [], "a temporary slot is available for a saved worker");
		assert.ok(existsSync(oldest.file), "preflight does not evict");
		h.corrupt(true);
		assert.equal(h.store.create().ok, false);
		assert.ok(existsSync(oldest.file), "unreadable history deletes nothing");
		h.corrupt(false);
		const replacement = h.commit();
		assert.equal(existsSync(oldest.file), false);
		for (const kept of [saved, retained, busy, changed, pending, recent, replacement]) assert.ok(existsSync(kept.file), kept.runId);
		held.value.lease.release();
		const listed = h.store.listAll().map(({ record }) => record.runId);
		assert.ok(listed.includes(saved.runId));
		assert.ok(!listed.includes(oldest.runId));
		assert.equal(h.store.acquire(oldest.runId).ok, false);
	} finally { h.close(); }
});

test("a missing native history never authorizes rotation using only local cache metadata", () => {
	const h = storeFixture("persona-conversation-missing-parent-");
	try {
		const cached = h.commit(undefined, true);
		const other = h.orphan(JSON.stringify({ pid: process.pid }));
		truncateSync(other, CONVERSATION_MAX_TOTAL_BYTES - "saved".length);
		unlinkSync(join(h.dir, "parent"));
		assert.equal(h.store.create().ok, false);
		assert.ok(existsSync(cached.file));
	} finally { h.close(); }
});

test("byte pressure reclaims only enough cached transcripts at admission and settlement", () => {
	const h = storeFixture("persona-conversation-rotate-bytes-");
	try {
		const cache = () => h.commit(undefined, true);
		const first = cache(), second = cache(), third = cache(), fourth = cache();
		const other = h.orphan(JSON.stringify({ pid: process.pid }));
		truncateSync(other, CONVERSATION_MAX_TOTAL_BYTES - 4 * "saved".length);
		const opened = h.store.create();
		assert.ok(opened.ok);
		assert.equal(existsSync(first.file), false);
		assert.ok(existsSync(second.file));
		writeFileSync(opened.value.file, "saved".repeat(3));
		const id = "run-settlement";
		const saved = opened.value.commit({ rootRunId: id, runId: id, cwd: h.dir, persona: null, fingerprint: "a".repeat(64),
			spec: { agent: "reader", task: "keep" }, model: "provider/model" });
		opened.value.release();
		assert.ok(saved.ok);
		assert.equal(existsSync(second.file), false);
		assert.equal(existsSync(third.file), false);
		assert.ok(existsSync(fourth.file));
		assert.ok(existsSync(other));
		truncateSync(other, CONVERSATION_MAX_TOTAL_BYTES);
		assert.equal(h.store.create().ok, false);
		assert.ok(existsSync(fourth.file), "do not flush the cache when rotation cannot make room");
	} finally { h.close(); }
});

test("launch advisory warns about total transcript bytes and a resumed transcript's own limit independently", () => {
	const h = storeFixture("persona-conversation-preflight-bytes-");
	try {
		const saved = h.commit();
		const resumeKey = /([0-9a-f-]{36})\.jsonl$/.exec(saved.file)![1]!;
		truncateSync(saved.file, CONVERSATION_MAX_FILE_BYTES);
		assert.match(h.store.launchWarnings(0, resumeKey).join("\n"), /per-transcript byte quota/i);
		assert.deepEqual(h.store.launchWarnings(1), []);
		const live = h.orphan(JSON.stringify({ pid: process.pid }));
		truncateSync(live, CONVERSATION_MAX_TOTAL_BYTES - CONVERSATION_MAX_FILE_BYTES);
		for (const warnings of [h.store.launchWarnings(1), h.store.launchWarnings(0, resumeKey)]) {
			assert.match(warnings.join("\n"), /total transcript byte quota.*full/i);
			assert.doesNotMatch(warnings.join("\n"), /lineage/i);
		}
		const refused = h.store.create();
		assert.ok(!refused.ok && refused.code === "quota", "the writer independently enforces the real limit");
		assert.ok(existsSync(live));
	} finally { h.close(); }
});

test("admission reclaims a dead-owner orphan at the lineage ceiling and never touches live, unknown or indexed files", () => {
	const h = storeFixture("persona-conversation-reclaim-");
	try {
		const saved = h.commit();
		const live = h.orphan(JSON.stringify({ pid: process.pid, token: "live" }));
		const malformed = h.orphan("{not json");
		const dead = h.orphan(DEAD);
		const deadLockOnly = h.orphan(DEAD);
		unlinkSync(deadLockOnly);
		h.corrupt(true);
		const blocked = h.store.create();
		assert.ok(blocked.ok, "quota headroom: only reclaim's own guard decides whether the orphan survives");
		blocked.value.release();
		assert.equal(existsSync(dead), true, "corrupt history deletes nothing");
		h.corrupt(false);
		for (let i = 1; i < CONVERSATION_MAX_LINEAGES - 3; i++) h.commit();
		const admitted = h.store.create();
		assert.ok(admitted.ok, admitted.ok ? "" : admitted.error);
		admitted.value.release();
		assert.equal(existsSync(dead), false);
		assert.equal(existsSync(dead.replace(/\.jsonl$/, ".lock")), false);
		assert.equal(existsSync(deadLockOnly.replace(/\.jsonl$/, ".lock")), false);
		for (const kept of [live, malformed, saved.file]) assert.equal(existsSync(kept), true, `${kept} must survive`);
		assert.equal(existsSync(live.replace(/\.jsonl$/, ".lock")), true);
		assert.ok(h.store.acquire(saved.runId).ok);
	} finally { h.close(); }
});

test("reclaim keeps an unindexed transcript that the session file mentions or cannot confirm absent", () => {
	const h = storeFixture("persona-conversation-stale-view-");
	try {
		h.commit();
		const other = h.orphan(undefined);
		const key = /([0-9a-f-]{36})\.jsonl$/.exec(other)![1]!;
		const admit = () => { const r = h.store.create(); assert.ok(r.ok, r.ok ? "" : r.error); r.value.release(); };
		writeFileSync(join(h.dir, "parent"), `${SESSION_HEADER}{"type":"custom","data":{"key":"${key}"}}\n`);
		admit();
		assert.equal(existsSync(other), true, "another process committed it, so this stale view must not delete it");
		unlinkSync(join(h.dir, "parent"));
		admit();
		assert.equal(existsSync(other), true, "an unreadable session file fails closed");
		writeFileSync(join(h.dir, "parent"), SESSION_HEADER);
		admit();
		assert.equal(existsSync(other), false, "confirmed absent from the session file");
	} finally { h.close(); }
});

test("a dead supervisor with an unpublished child PID leaves the writer lease fenced", () => {
	const h = storeFixture("persona-conversation-launching-writer-");
	try {
		h.commit();
		const file = h.orphan(JSON.stringify({ ...JSON.parse(DEAD), externalWriter: "launching" }));
		const hold = h.store.create();
		assert.ok(hold.ok);
		hold.value.release();
		assert.equal(existsSync(file), true, "launcher crash does not establish child quiescence");
		writeFileSync(file.replace(/\.jsonl$/, ".lock"), JSON.stringify({ ...JSON.parse(DEAD), externalWriter: 2147483647 }));
		const reclaim = h.store.create();
		assert.ok(reclaim.ok);
		reclaim.value.release();
		assert.equal(existsSync(file), false, "both PIDs are now known dead");
	} finally { h.close(); }
});

test("reclaim continues past a transcript that cannot be unlinked, frees its lock and retries it next admission", () => {
	const h = storeFixture("persona-conversation-unlink-fail-");
	try {
		h.commit();
		const orphans = [h.orphan(DEAD), h.orphan(DEAD)].map((file) => fs.realpathSync.native(file));
		const realUnlink = fs.unlinkSync;
		let stuck: string | undefined;
		fs.unlinkSync = ((path: PathLike) => {
			const file = String(path);
			if (!stuck && orphans.includes(file)) {
				stuck = file;
				throw Object.assign(new Error("EBUSY"), { code: "EBUSY" });
			}
			return realUnlink(path);
		}) as typeof fs.unlinkSync;
		syncBuiltinESMExports();
		try {
			const first = h.store.create();
			assert.ok(first.ok, first.ok ? "" : first.error);
			first.value.release();
			assert.ok(stuck, "the first orphan unlink must receive EBUSY");
			const removable = orphans.find((file) => file !== stuck)!;
			assert.equal(existsSync(removable), false, "the sweep continues past the failure");
			assert.equal(existsSync(stuck), true);
			assert.equal(existsSync(stuck.replace(/\.jsonl$/, ".lock")), false, "the failed key's lock is released");
			const second = h.store.create();
			assert.ok(second.ok, second.ok ? "" : second.error);
			second.value.release();
			assert.equal(existsSync(stuck), false, "the next admission retries it");
		} finally { fs.unlinkSync = realUnlink; syncBuiltinESMExports(); }
	} finally { h.close(); }
});

test("admission reclaims an expired transcript without a worktree and keeps a worktree-bearing one", async () => {
	const h = storeFixture("persona-conversation-expired-");
	try {
		const plain = h.commit();
		const retained = h.commit({ path: join(h.dir, "worktree"), root: h.dir, baseCommit: "a".repeat(40) });
		h.advance(CONVERSATION_RETENTION_MS + 1);
		const admitted = h.store.create();
		assert.ok(admitted.ok);
		admitted.value.release();
		assert.equal(existsSync(plain.file), false);
		assert.equal(existsSync(retained.file), true);
		assert.deepEqual(h.store.listAll().map((item) => [item.record.runId, item.reason]), [[retained.runId, "expired"]],
			"nothing is left of the reclaimed one to resume or forget");
		assert.equal((await h.store.forget(plain.runId)).ok, true);
	} finally { h.close(); }
});

test("invalid metadata and oversized transcript cannot be advertised", () => {
	const dir = mkdtempSync(join(tmpdir(), "persona-conversation-"));
	try {
		const entries: unknown[] = [];
		const store = new ConversationStore({ sessionId: "owner", sessionFile: join(dir, "parent"), entries: () => entries,
			append: (customType, data) => { entries.push({ type: "custom", customType, data }); } });
		const created = store.create();
		assert.ok(created.ok);
		writeFileSync(created.value.file, "x");
		const input = { rootRunId: "run-1", runId: "run-1", cwd: dir, persona: null,
			fingerprint: "b".repeat(64), spec: { agent: "scout", task: "inspect" }, model: "not-qualified" };
		assert.equal(created.value.commit(input).ok, false);
		truncateSync(created.value.file, CONVERSATION_MAX_FILE_BYTES + 1);
		assert.equal(created.value.commit({ ...input, model: "provider/model" }).ok, false);
		assert.deepEqual(store.list(), []);
		created.value.release();
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a transcript changed by a failed turn cannot resume from an old receipt", () => {
	const dir = mkdtempSync(join(tmpdir(), "persona-conversation-"));
	try {
		const entries: unknown[] = [];
		const store = new ConversationStore({ sessionId: "owner", sessionFile: join(dir, "parent"), entries: () => entries,
			append: (customType, data) => { entries.push({ type: "custom", customType, data }); } });
		const created = store.create();
		assert.ok(created.ok);
		writeFileSync(created.value.file, "settled");
		assert.ok(created.value.commit({ rootRunId: "run-1", runId: "run-1", cwd: dir, persona: null,
			fingerprint: "c".repeat(64), spec: { agent: "scout", task: "inspect" }, model: "provider/model" }).ok);
		created.value.release();
		const resumed = store.acquire("run-1");
		assert.ok(resumed.ok);
		writeFileSync(resumed.value.lease.file, "interrupted");
		resumed.value.lease.release();
		assert.equal(store.acquire("run-1").ok, false);
		assert.deepEqual(store.list(), []);
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test("corrupt history, a different owner, and expiry fail closed", () => {
	const dir = mkdtempSync(join(tmpdir(), "persona-conversation-"));
	try {
		let now = 1_000;
		const entries: unknown[] = [];
		const options = { sessionId: "owner", sessionFile: join(dir, "parent"), entries: () => entries,
			append: (customType: string, data: unknown) => { entries.push({ type: "custom", customType, data }); }, now: () => now };
		const store = new ConversationStore(options);
		const created = store.create();
		assert.ok(created.ok);
		writeFileSync(created.value.file, "settled");
		assert.ok(created.value.commit({ rootRunId: "run-1", runId: "run-1", cwd: dir, persona: null,
			fingerprint: "d".repeat(64), spec: { agent: "scout", task: "inspect" }, model: "provider/model" }).ok);
		created.value.release();
		assert.equal(new ConversationStore({ ...options, sessionId: "other" }).acquire("run-1").ok, false);
		now += 8 * 24 * 60 * 60 * 1000;
		assert.equal(store.acquire("run-1").ok, false);
		now = 1_000;
		entries.push({ type: "custom", customType: "pi-persona:conversation:v1", data: { owner: "bad" } });
		// Foreign-owner records are ignored; a malformed owning record must block all lookup.
		const saved = entries[0] as { data: { owner: string } };
		entries.push({ type: "custom", customType: "pi-persona:conversation:v1", data: { owner: saved.data.owner } });
		assert.equal(store.acquire("run-1").ok, false);
		assert.deepEqual(store.list(), []);
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test("explicit forget checks branch, lock and worktree cleanup before deleting a transcript", async () => {
	const dir = mkdtempSync(join(tmpdir(), "persona-conversation-forget-"));
	try {
		const entries: unknown[] = [];
		let cleanupWorks = false;
		let now = 1_000;
		const store = new ConversationStore({ sessionId: "owner", sessionFile: join(dir, "parent"), entries: () => entries,
			append: (customType, data) => { entries.push({ type: "custom", customType, data }); }, now: () => now,
			removeWorktree: async () => cleanupWorks ? { ok: true } : { ok: false, error: "cannot remove" } });
		const created = store.create();
		assert.ok(created.ok);
		writeFileSync(created.value.file, "settled");
		assert.ok(created.value.commit({ rootRunId: "run-1", runId: "run-1", cwd: dir, persona: null,
			fingerprint: "d".repeat(64), spec: { agent: "scout", task: "inspect" }, model: "provider/model",
			worktree: { path: join(dir, "worktree"), root: dir, baseCommit: "a".repeat(40) } }).ok);
		assert.equal((await store.forget("run-1")).ok, false);
		created.value.release();
		assert.equal((await new ConversationStore({ sessionId: "owner", sessionFile: join(dir, "parent"), entries: () => entries,
			append: () => {} }).forget("run-1")).ok, false);
		assert.equal((await store.forget("run-1", [])).ok, false);
		assert.equal((await store.forget("run-1")).ok, false);
		const acquired = store.acquire("run-1");
		assert.ok(acquired.ok);
		acquired.value.lease.release();
		now += 8 * 24 * 60 * 60 * 1000;
		assert.equal(store.listAll()[0]?.reason, "expired");
		cleanupWorks = true;
		assert.equal((await store.forget("run-1")).ok, true);
		assert.equal(store.acquire("run-1").ok, false);
		assert.deepEqual(store.listAll(), []);
	} finally { rmSync(dir, { recursive: true, force: true }); }
});

test("the saved chat reader follows the native leaf, verifies settlement and refuses a busy, expired or foreign lineage", async (t) => {
	const h = storeFixture("persona-conversation-chat-");
	t.after(h.close);
	const created = h.store.create();
	assert.ok(created.ok);
	const entries = [
		{ type: "session", version: 3, id: "worker", cwd: h.dir },
		{ type: "message", id: "a", parentId: null, message: { role: "user", content: "original question" } },
		{ type: "message", id: "b", parentId: "a", message: { role: "assistant", content: "off branch" } },
		{ type: "compaction", id: "c", parentId: "a", summary: "internal summary" },
		{ type: "message", id: "d", parentId: "c", message: { role: "user", content: "follow-up" } },
		{ type: "message", id: "e", parentId: "d", message: { role: "assistant", content: [{ type: "text", text: "answer" }, { type: "image", data: "secret-image-bytes" }] } },
	];
	const payload = entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n";
	writeFileSync(created.value.file, payload);
	assert.ok(created.value.commit({ rootRunId: "run-chat", runId: "run-chat", cwd: h.dir, persona: null, fingerprint: "a".repeat(64), spec: { agent: "scout", task: "inspect" }, model: "provider/model" }).ok);
	const read = (branch?: readonly unknown[]) => h.store.readChat("run-chat", branch, () => true, new AbortController().signal);
	assert.equal((await read()).ok, false);
	created.value.release();
	assert.equal((await read([])).ok, false);
	assert.equal((await h.store.readChat("run-chat", undefined, () => false, new AbortController().signal)).ok, false);
	assert.equal(h.store.chatCandidates().length, 1);
	const saved = await read();
	assert.ok(saved.ok);
	const blocks = JSON.stringify(saved.value.blocks);
	assert.match(blocks, /original question.*follow-up.*answer.*image omitted/);
	assert.doesNotMatch(blocks, /off branch|internal summary|secret-image-bytes/);
	const sameBytesElsewhere = join(h.dir, "other-file");
	fs.linkSync(created.value.file, sameBytesElsewhere);
	assert.equal((await read()).ok, false, "a hard link cannot be used as a transcript, even when its digest matches");
	assert.deepEqual(h.store.chatCandidates(), []);
	unlinkSync(sameBytesElsewhere);
	writeFileSync(created.value.file, payload.replace("answer", "forged"));
	assert.equal((await read()).ok, false);
	writeFileSync(created.value.file, payload);
	h.advance(CONVERSATION_RETENTION_MS + 1);
	assert.equal((await read()).ok, false);
	assert.deepEqual(h.store.chatCandidates(), []);
});

test("a resumed turn waits for a peer window's admission instead of losing the saved conversation", { timeout: 30_000 }, async () => {
	const h = storeFixture("persona-conversation-commit-wait-");
	let peer: ReturnType<typeof spawn> | undefined;
	try {
		const { runId } = h.commit();
		const resumed = h.store.acquire(runId);
		assert.ok(resumed.ok, resumed.ok ? "" : resumed.error);
		writeFileSync(resumed.value.lease.file, "saved and continued");
		// A window fanning out delegations holds admission while this one settles its turn.
		peer = spawn(process.execPath, ["--input-type=module", "-e", `
			import { unlinkSync, writeFileSync } from "node:fs";
			const [lock] = process.argv.slice(1);
			writeFileSync(lock, JSON.stringify({ pid: process.pid, token: "peer" }), { flag: "wx" });
			process.once("message", () => { setTimeout(() => unlinkSync(lock), 150); });
			process.send("ready");
		`, join(dirname(resumed.value.lease.file), "admission.lock")], { stdio: ["ignore", "ignore", "inherit", "ipc"], windowsHide: true });
		await once(peer, "message");
		peer.send("release soon");
		const saved = resumed.value.lease.commit({ ...resumed.value.record, runId: "run-2", previousRunId: runId });
		assert.ok(saved.ok, saved.ok ? "" : `${saved.code}: ${saved.error}`);
		resumed.value.lease.release();
		assert.equal(h.store.list()[0]?.runId, "run-2");
	} finally {
		if (peer && peer.exitCode === null && peer.signalCode === null) { peer.kill(); await once(peer, "exit"); }
		h.close();
	}
});

test("a lock whose owner record could not be written is not left behind", () => {
	const h = storeFixture("persona-conversation-lock-write-");
	try {
		const realWrite = fs.writeFileSync;
		let failed = false;
		fs.writeFileSync = ((target: unknown, ...rest: unknown[]) => {
			if (!failed && (typeof target === "number" || /\.lock\./.test(String(target)))) {
				failed = true;
				throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" });
			}
			return (realWrite as (...args: unknown[]) => void)(target, ...rest);
		}) as typeof fs.writeFileSync;
		syncBuiltinESMExports();
		try { assert.equal(h.store.create().ok, false); }
		finally { fs.writeFileSync = realWrite; syncBuiltinESMExports(); }
		assert.ok(failed, "the admission lock's owner record must fail to write");
		const created = h.store.create();
		assert.ok(created.ok, created.ok ? "" : `${created.code}: ${created.error}`);
		created.value.release();
	} finally { h.close(); }
});

test("admission reads the session file once however many orphans it reclaims", () => {
	const h = storeFixture("persona-conversation-reclaim-once-");
	try {
		h.commit();
		const orphans = [h.orphan(DEAD), h.orphan(DEAD), h.orphan(DEAD), h.orphan(undefined)];
		// The store reads the canonical path; a temp directory can be an alias (a short name, a link).
		const sessionFile = fs.realpathSync.native(join(h.dir, "parent"));
		const realRead = fs.readFileSync;
		let reads = 0;
		fs.readFileSync = ((target: unknown, ...rest: unknown[]) => {
			if (target === sessionFile) reads++;
			return (realRead as (...args: unknown[]) => unknown)(target, ...rest);
		}) as typeof fs.readFileSync;
		syncBuiltinESMExports();
		let created;
		try { created = h.store.create(); }
		finally { fs.readFileSync = realRead; syncBuiltinESMExports(); }
		assert.ok(created.ok, created.ok ? "" : created.error);
		created.value.release();
		for (const orphan of orphans) assert.equal(existsSync(orphan), false, `${orphan} must be reclaimed`);
		assert.equal(reads, 1, "one session file read confirms every unindexed key");
	} finally { h.close(); }
});

test("a crash while writing a lock's owner record never leaves an ownerless lock", () => {
	const h = storeFixture("persona-conversation-lock-crash-");
	try {
		h.commit();
		const realWrite = fs.writeFileSync, realUnlink = fs.unlinkSync;
		let crashed = false;
		// The process dies mid-write: the write fails and no cleanup code runs after it.
		fs.writeFileSync = ((target: unknown, ...rest: unknown[]) => {
			if (!crashed && (typeof target === "number" || /\.lock/.test(String(target)))) {
				crashed = true;
				fs.unlinkSync = (() => {}) as typeof fs.unlinkSync;
				syncBuiltinESMExports();
				throw Object.assign(new Error("simulated crash"), { code: "EIO" });
			}
			return (realWrite as (...args: unknown[]) => void)(target, ...rest);
		}) as typeof fs.writeFileSync;
		syncBuiltinESMExports();
		try { assert.equal(h.store.create().ok, false); }
		finally { fs.writeFileSync = realWrite; fs.unlinkSync = realUnlink; syncBuiltinESMExports(); }
		assert.ok(crashed, "the owner record write must have been interrupted");
		const created = h.store.create();
		assert.ok(created.ok, created.ok ? "" : `${created.code}: ${created.error}`);
		created.value.release();
	} finally { h.close(); }
});

test("an ownerless lock from a crash without hard links blocks only while its writer could still be publishing it", () => {
	const h = storeFixture("persona-conversation-empty-lock-");
	try {
		const saved = h.commit();
		const lock = join(dirname(saved.file), "admission.lock");
		writeFileSync(lock, "");
		assert.equal(h.store.create().ok, false);
		utimesSync(lock, Date.now() / 1000 - 120, Date.now() / 1000 - 120);
		const created = h.store.create();
		assert.ok(created.ok, created.ok ? "" : created.error);
		created.value.release();
	} finally { h.close(); }
});

test("an explicit forget can be retried after a crash truncated its marker", async () => {
	const h = storeFixture("persona-conversation-torn-marker-");
	try {
		const saved = h.commit();
		writeFileSync(saved.file.replace(/\.jsonl$/, ".forgotten"), "");
		assert.equal((await h.store.forget(saved.runId)).ok, true);
		assert.equal(existsSync(saved.file), false);
		assert.deepEqual(h.store.listAll(), []);
	} finally { h.close(); }
});
