import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs, { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { SessionManager, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { emptyUsage } from "../../src/engine/stream.ts";
import { SessionResults } from "../../src/extension/results.ts";
import { RESULT_MAX_ENTRIES } from "../../src/results/types.ts";
import { CONVERSATION_RETENTION_MS, ConversationStore } from "../../src/conversations/store.ts";
import type { ConversationCommit } from "../../src/conversations/types.ts";
import { startConversationMaintenance, sweepConversations, sweepLeftovers } from "../../src/conversations/maintenance.ts";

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
	/** Pi's session picker only unlinks the parent. Age everything it leaves behind. */
	function abandon(file: string, transcript: string) {
		unlinkSync(file);
		const dir = dirname(transcript);
		for (const name of readdirSync(dir)) utimesSync(join(dir, name), old / 1000, old / 1000);
		utimesSync(dir, old / 1000, old / 1000);
		return dir;
	}
	return { agent, old, owner, abandon };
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
	const elsewhere = h.owner("other", join(h.agent, "other")), external = elsewhere.save();
	symlinkSync(dirname(elsewhere.file), join(h.agent, "sessions", "--linked--"), "junction");
	const ok = h.owner("eligible").save();
	await Promise.all([sweepConversations(h.agent), sweepConversations(h.agent)]);
	for (const path of [busy, live, linked, pending, unsafe, external]) assert.ok(existsSync(path), path);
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

test("rotated and recent reports go with their parent; sweeping its workers preserves a sibling session", async (t) => {
	const h = fixture(t);
	const gone = h.owner("reports");
	gone.recent();
	const transcript = gone.save({ cached: true });
	const sibling = h.owner("sibling", dirname(gone.file));
	const files = () => readdirSync(h.agent, { recursive: true }).sort();
	const before = files();
	function fill(manager: SessionManager, count: number) {
		const owner = new SessionResults({ appendEntry: (type, data) => { manager.appendCustomEntry(type, data); } });
		owner.activate({ sessionManager: manager } as unknown as ExtensionContext);
		const save = owner.bind("fixture");
		for (let i = 0; i < count; i++) {
			const receipt = save(String(i), { agent: "reader", ok: true, output: `fixture-report-${i}`, usage: emptyUsage() });
			assert.equal(receipt.storage, "session-entry");
		}
		owner.dispose();
	}
	fill(gone.manager, RESULT_MAX_ENTRIES + 1);
	fill(sibling.manager, 1);
	assert.deepEqual(files(), before, "no report files or leftover claims outside the native session");
	const history = readFileSync(gone.file, "utf8");
	assert.ok(history.includes("fixture-report-0\""));
	assert.ok(history.includes(`fixture-report-${RESULT_MAX_ENTRIES}\"`));
	const kept = readFileSync(sibling.file);
	await sweepConversations(h.agent, sibling.manager);
	assert.equal(readFileSync(gone.file, "utf8"), history, "maintenance never rewrites live history");
	assert.ok(existsSync(transcript));
	const dir = h.abandon(gone.file, transcript);
	await sweepConversations(h.agent, sibling.manager);
	assert.equal(existsSync(gone.file), false);
	assert.equal(existsSync(dir), false, "orphaned worker storage is still reclaimed after seven quiet days");
	assert.deepEqual(readFileSync(sibling.file), kept);
});

test("a deleted session's worker storage goes after seven quiet days, watermark and crash debris included", async (t) => {
	const h = fixture(t);
	const gone = h.owner("gone"), transcript = gone.save();
	gone.save({ cached: true });
	const sibling = h.owner("sibling", dirname(gone.file)), kept = sibling.save();
	const dir = dirname(transcript);
	for (const name of ["run-ordinal", `run-ordinal-${randomUUID()}.tmp`, `${randomUUID()}.lock.${randomUUID()}.tmp`, `admission.lock.${randomUUID()}.tmp`, `run-ordinal.claim-2147483647-${randomUUID()}`, `${randomUUID()}.reclaim.claim-2147483647-${randomUUID()}`, `admission.reclaim.claim-2147483647-${randomUUID()}`]) writeFileSync(join(dir, name), "1\n");
	writeFileSync(join(dir, "admission.lock"), JSON.stringify({ pid: 2147483647 }));
	writeFileSync(join(dirname(kept), "run-ordinal"), "7\n");
	h.abandon(gone.file, transcript);
	await sweepConversations(h.agent);
	assert.equal(existsSync(dir), false);
	assert.equal(readFileSync(join(dirname(kept), "run-ordinal"), "utf8"), "7\n", "an old session that still exists keeps its counter");
});

test("an unmatched owner stays while it is recent, in use, foreign or its parent cannot be ruled out", async (t) => {
	const h = fixture(t);
	const opening = join(h.agent, "sessions", "--opening--", "persona-workers", "e".repeat(64));
	mkdirSync(opening, { recursive: true });
	const orphan = (name: string, change: (dir: string, transcript: string) => void = () => {}) => {
		const owner = h.owner(name), transcript = owner.save();
		change(dirname(transcript), transcript);
		h.abandon(owner.file, transcript);
		return transcript;
	};
	const recentFile = orphan("recent-file"), recentDirectory = orphan("recent-directory");
	const now = Date.now() / 1000;
	utimesSync(recentFile, now, now);
	utimesSync(dirname(recentDirectory), now, now);
	const live = orphan("live", (_dir, file) => writeFileSync(file.replace(/\.jsonl$/, ".lock"), JSON.stringify({ pid: process.pid })));
	const launching = orphan("launching", (_dir, file) => writeFileSync(file.replace(/\.jsonl$/, ".lock"), JSON.stringify({ pid: 2147483647, externalWriter: "launching" })));
	const foreign = orphan("foreign", (dir) => writeFileSync(join(dir, "notes.txt"), "mine"));
	const backup = orphan("backup", (dir) => writeFileSync(join(dir, "transcript-backup.tmp"), "mine"));
	const nested = orphan("nested", (dir) => mkdirSync(join(dir, "folder")));
	// Any unreadable sibling could be this owner's renamed or damaged parent.
	const damaged = orphan("damaged", (dir) => writeFileSync(join(dir, "..", "..", "damaged.jsonl"), "{"));
	const tree = mkdtempSync(join(tmpdir(), "pi-persona-wt-"));
	t.after(() => rmSync(tree, { recursive: true, force: true }));
	const isolated = orphan("isolated", (_dir, file) => writeFileSync(file, JSON.stringify({ type: "session", id: "w", cwd: tree }) + "\n"));
	await sweepConversations(h.agent);
	for (const path of [opening, recentFile, recentDirectory, live, launching, foreign, backup, nested, damaged, isolated]) assert.ok(existsSync(path), path);
	rmSync(tree, { recursive: true });
	utimesSync(dirname(isolated), h.old / 1000, h.old / 1000);
	await sweepConversations(h.agent);
	assert.equal(existsSync(dirname(isolated)), false, "nothing is left to recover once the checkout is gone");
});

test("a session under any file name still owns its workers", async (t) => {
	const h = fixture(t);
	const a = h.owner("named");
	const plain = join(dirname(a.file), "my-session");
	copyFileSync(a.file, plain);
	writeFileSync(plain, "\n" + readFileSync(plain, "utf8")); // Pi skips blank lines
	const manager = SessionManager.open(plain);
	const store = new ConversationStore({ sessionFile: plain, sessionId: manager.getSessionId(), now: () => h.old,
		entries: () => manager.getEntries(), append: (type, data) => { manager.appendCustomEntry(type, data); } });
	const created = store.create();
	assert.ok(created.ok);
	created.value.release();
	const workers = join(dirname(a.file), "persona-workers");
	const dir = join(workers, readdirSync(workers)[0]!);
	writeFileSync(join(dir, "run-ordinal"), "3\n");
	for (const path of [join(dir, "run-ordinal"), dir]) utimesSync(path, h.old / 1000, h.old / 1000);
	await sweepConversations(h.agent);
	assert.ok(existsSync(join(dir, "run-ordinal")));
});

test("prompts and handoff drafts stranded by a killed process are removed after a day, nothing else", async (t) => {
	const h = fixture(t);
	const persona = join(h.agent, "persona");
	mkdirSync(persona);
	const old = Date.now() / 1000 - 25 * 60 * 60;
	const file = (path: string, at = old) => { writeFileSync(path, "text"); utimesSync(path, at, at); return path; };
	const draft = file(join(persona, `handoff-${"a".repeat(64)}.json`));
	const fresh = file(join(persona, `handoff-${"b".repeat(64)}.json`), Date.now() / 1000);
	const settings = file(join(persona, "settings.json"));
	const temp = (names: string[], pid = 2147483647, at = old) => {
		const dir = mkdtempSync(join(tmpdir(), `pi-persona-prompt-${pid}-`));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		for (const name of names) file(join(dir, name), at);
		utimesSync(dir, at, at);
		return dir;
	};
	const prompt = temp(["prompt.md"]), recent = temp(["prompt.md"], undefined, Date.now() / 1000);
	const waiting = temp(["prompt.md"], process.pid), other = temp(["prompt.md", "work.txt"]);
	const mine = join(tmpdir(), "pi-persona-" + randomUUID().slice(0, 6));
	mkdirSync(mine);
	t.after(() => rmSync(mine, { recursive: true, force: true }));
	file(join(mine, "prompt.md"));
	utimesSync(mine, old, old);
	const scope = (name: string, heartbeat: number) => {
		const root = join(persona, "exocom", name);
		mkdirSync(join(root, "agents"), { recursive: true });
		mkdirSync(join(root, "artifacts", "received"), { recursive: true });
		file(join(root, "ledger.jsonl"), h.old / 1000);
		file(join(root, "artifacts", "received", `${randomUUID()}.txt`), h.old / 1000);
		file(join(root, "agents", "peer.json"), heartbeat);
		for (const path of ["artifacts/received", "artifacts", "agents", "."]) utimesSync(join(root, path), h.old / 1000, h.old / 1000);
		return root;
	};
	const closed = scope("c".repeat(24), h.old / 1000), active = scope("d".repeat(24), Date.now() / 1000);
	const codes = scope("codes", h.old / 1000);
	const checkout = (at: number, content?: string) => {
		const dir = mkdtempSync(join(tmpdir(), "pi-persona-wt-"));
		t.after(() => rmSync(dir, { recursive: true, force: true }));
		if (content) writeFileSync(join(dir, content), "unapplied");
		utimesSync(dir, at, at);
		return dir;
	};
	// Windows can refuse to remove a checkout's directory while a killed process still holds it.
	const emptied = checkout(old), starting = checkout(Date.now() / 1000), edited = checkout(old, "edit.txt");
	await sweepLeftovers(h.agent);
	assert.deepEqual([draft, prompt, emptied, closed].map((path) => existsSync(path)), [false, false, false, false]);
	for (const path of [join(active, "ledger.jsonl"), join(codes, "ledger.jsonl"), starting, join(edited, "edit.txt")]) assert.ok(existsSync(path), path);
	for (const path of [fresh, settings, ...[recent, waiting, other, mine].map((dir) => join(dir, "prompt.md"))]) assert.ok(existsSync(path), path);
});
