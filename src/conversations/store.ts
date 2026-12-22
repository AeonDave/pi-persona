import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, fstatSync, linkSync, lstatSync, openSync, readFileSync, readSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { isThinkingLevel } from "../core/types.ts";
import { parseVerification } from "../core/worktree-verification.ts";
import { tryFileClaim } from "../io/file-claim.ts";
import { processState } from "../io/process-state.ts";
import { nativeSessionStorage, prepareSessionStorage, regularPath } from "../io/session-storage.ts";
import { ConversationHistory, CONVERSATION_ENTRY, CONVERSATION_FORGOTTEN_ENTRY } from "./history.ts";
import { savedWorkerChat } from "./saved-chat.ts";
import type { WorkerChatSnapshot } from "../core/worker-chat.ts";
import { restoreRejectedResume } from "./rejected-resume.ts";
import type { ConversationCommit, ConversationLease, ConversationListing, ConversationRecord, ConversationResult, ConversationStoreDeps } from "./types.ts";

export { CONVERSATION_ENTRY, CONVERSATION_FORGOTTEN_ENTRY } from "./history.ts";
export const CONVERSATION_MAX_FILE_BYTES = 8 * 1024 * 1024;
export const CONVERSATION_MAX_TOTAL_BYTES = 64 * 1024 * 1024;
export const CONVERSATION_MAX_LINEAGES = 64;
export const CONVERSATION_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_METADATA_BYTES = 64 * 1024;
const RECLAIM_SCAN_LIMIT = 256;
const COMMIT_ADMISSION_WAIT_MS = 1000;
const lockWait = new Int32Array(new SharedArrayBuffer(4));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const RUN = /^run-[a-z0-9-]{1,80}$/i;
const HASH = /^[a-f0-9]{64}$/i;
const SPEC_KEYS = new Set(["agent", "task", "name", "model", "thinking", "tools", "skills", "role", "outputContract", "isolation", "verification", "mcp", "timeoutMs", "writeSet"]);
const fail = <T>(code: string, error: string): ConversationResult<T> => ({ ok: false, code, error });

function transcriptKey(name: string): string | undefined {
	const key = /^(.+)\.(?:jsonl|lock|forgotten)$/.exec(name)?.[1];
	return key && UUID.test(key) ? key : undefined;
}

/** The OS can remove a temporary checkout. Never follow or remove a workspace here:
 * only a positively absent direct child of the current temp root is no longer retained. */
function retainsWorktree(record: ConversationRecord): boolean {
	if (!record.worktree) return false;
	const path = record.worktree.path;
	if (dirname(path) !== resolve(tmpdir()) || !basename(path).startsWith("pi-persona-wt-")) return true;
	try { lstatSync(path); return true; }
	catch (error) { return (error as NodeJS.ErrnoException).code !== "ENOENT"; }
}

/** Confirm the absence of all orphan keys in one pass under their leases. A worker
 * key is an ASCII UUID and can straddle two chunks. Never buffer a large parent file. */
function unmentionedKeys(file: string, keys: string[]): Set<string> {
	const absent = new Set(keys);
	const chunkSize = 1024 * 1024, overlap = 36 - 1;
	const inspect = (chunk: Buffer) => {
		for (const key of absent) if (chunk.includes(key)) absent.delete(key);
	};
	const info = lstatSync(file);
	if (!info.isFile() || info.nlink !== 1) throw new Error("Unsafe session file");
	if (info.size <= chunkSize) inspect(readFileSync(file));
	else {
		const fd = openSync(file, "r");
		try {
			const buffer = Buffer.allocUnsafe(chunkSize + overlap);
			let offset = 0, carry = 0;
			while (offset < info.size && absent.size) {
				const n = readSync(fd, buffer, carry, Math.min(chunkSize, info.size - offset), offset);
				if (!n) throw new Error("Incomplete session file");
				const chunk = buffer.subarray(0, carry + n);
				inspect(chunk);
				carry = Math.min(overlap, chunk.length);
				chunk.copy(buffer, 0, chunk.length - carry);
				offset += n;
			}
		} finally { closeSync(fd); }
	}
	const after = lstatSync(file);
	if (info.dev !== after.dev || info.ino !== after.ino || info.size !== after.size || info.mtimeMs !== after.mtimeMs) {
		throw new Error("Session changed during cleanup");
	}
	return absent;
}

function validRecord(value: unknown, owner: string): value is ConversationRecord {
	try {
		if (!value || typeof value !== "object" || Array.isArray(value) || Buffer.byteLength(JSON.stringify(value)) > MAX_METADATA_BYTES) return false;
		const r = value as ConversationRecord;
		if (r.owner !== owner || !UUID.test(r.key) || !RUN.test(r.rootRunId) || !RUN.test(r.runId)
			|| (r.previousRunId !== undefined && !RUN.test(r.previousRunId)) || !isAbsolute(r.cwd)
			|| !(r.persona === null || (typeof r.persona === "string" && r.persona.length <= 256))
			|| !HASH.test(r.fingerprint) || !HASH.test(r.transcriptHash) || !Number.isSafeInteger(r.updatedAt) || r.updatedAt < 0
			|| typeof r.model !== "string" || !/^[^/\s]+\/[^\s]+$/.test(r.model) || r.model.length > 512
			|| (r.thinking !== undefined && !isThinkingLevel(r.thinking))) return false;
		if (!r.spec || typeof r.spec !== "object" || Array.isArray(r.spec) || typeof r.spec.agent !== "string" || !r.spec.agent || typeof r.spec.task !== "string") return false;
		if (Object.keys(r.spec).some((key) => !SPEC_KEYS.has(key))) return false;
		for (const key of ["tools", "skills", "writeSet"] as const) {
			const v = r.spec[key];
			if (v !== undefined && (!Array.isArray(v) || v.length > 128 || v.some((item) => typeof item !== "string" || item.length > 4096))) return false;
		}
		for (const key of ["name", "model", "role", "outputContract"] as const) if (r.spec[key] !== undefined && typeof r.spec[key] !== "string") return false;
		if (r.cached !== undefined && (r.cached !== true || r.previousRunId !== undefined || r.worktree !== undefined || r.spec.isolation === "worktree")) return false;
		if (r.spec.thinking !== undefined && !isThinkingLevel(r.spec.thinking)) return false;
		if (r.spec.isolation !== undefined && r.spec.isolation !== "none" && r.spec.isolation !== "worktree") return false;
		if (r.spec.verification !== undefined && !parseVerification(r.spec.verification).ok) return false;
		if (r.spec.mcp !== undefined && typeof r.spec.mcp !== "boolean") return false;
		if (r.spec.timeoutMs !== undefined && (typeof r.spec.timeoutMs !== "number" || !Number.isFinite(r.spec.timeoutMs))) return false;
		if (r.worktree && (!isAbsolute(r.worktree.path) || !isAbsolute(r.worktree.root) || !/^[a-f0-9]{40,64}$/i.test(r.worktree.baseCommit))) return false;
		return true;
	} catch { return false; }
}

/**
 * Creates `path` holding `record`, or throws EEXIST. A lock visible without its owner record
 * could never be proved stale, so the record is written to a private file and hard-linked into
 * place. Filesystems without hard links fall back to an exclusive create followed by the write.
 */
function publishLock(path: string, record: string): void {
	const temp = `${path}.${randomUUID()}.tmp`;
	writeFileSync(temp, record, { flag: "wx", mode: 0o600 });
	try {
		linkSync(temp, path);
		return;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST") throw error;
	} finally { try { unlinkSync(temp); } catch { /* left for manual cleanup */ } }
	const fd = openSync(path, "wx", 0o600);
	try { writeFileSync(fd, record); }
	catch (error) {
		try { unlinkSync(path); } catch { /* reported by the caller */ }
		throw error;
	} finally { closeSync(fd); }
}

/** A previously saved transcript can belong to the spelling originally opened by Pi.
 * Derive that one candidate from this file and session ID, so a fork cannot select a
 * source directory through an inherited record. New sessions use canonical storage. */
function conversationStorage(deps: ConversationStoreDeps) {
	const canonical = nativeSessionStorage(deps.sessionFile, deps.sessionId);
	if (!canonical || !deps.sessionFile) return canonical;
	const original = resolve(deps.sessionFile);
	if (original === canonical.file || !existsSync(canonical.file)) return canonical;
	const owner = createHash("sha256").update(`${realpathSync(original)}\0${deps.sessionId}`).digest("hex");
	const directory = join(dirname(original), "persona-workers", owner);
	if (directory === canonical.directory || !existsSync(directory) || !regularPath(directory) || !lstatSync(directory).isDirectory()) return canonical;
	const retained = readdirSync(directory, { withFileTypes: true }).some((entry) => {
		const key = /^(.+)\.(?:jsonl|forgotten)$/.exec(entry.name)?.[1];
		return entry.isFile() && key !== undefined && UUID.test(key);
	});
	return retained ? { file: canonical.file, owner, directory } : canonical;
}

/** Session-owned transcript index. Paths are derived from opaque keys, never from callers. */
export class ConversationStore {
	private readonly deps: ConversationStoreDeps;
	private readonly owner: string;
	private readonly directory: string | undefined;
	private readonly sessionFile: string | undefined;
	private readonly nativeHistory: ConversationHistory;
	constructor(deps: ConversationStoreDeps) {
		this.deps = { ...deps };
		this.nativeHistory = deps.nativeHistory ?? new ConversationHistory();
		const storage = conversationStorage(deps);
		this.owner = storage?.owner ?? "";
		this.directory = storage?.directory;
		this.sessionFile = storage?.file;
	}

	/** No transcript reads, cleanup or claims. Only consult the index under pressure:
	 * an idle temporary turn is potential space, not a reservation. */
	launchWarnings(newLineages: number, resumeKey?: string): string[] {
		if (newLineages <= 0 && resumeKey === undefined) return [];
		if (!this.directory) return ["Worker transcripts cannot be saved for continuation without a persistent supervisor session."];
		try {
			const directory = lstatSync(this.directory, { throwIfNoEntry: false });
			if (!directory) return [];
			if (!directory.isDirectory() || !regularPath(this.directory)) return ["Worker transcript storage directory is unsafe; continuation cannot be saved there."];
			const quota = this.quota();
			const warnings: string[] = [];
			let slots = CONVERSATION_MAX_LINEAGES - quota.count, bytes = quota.bytes;
			if (slots < newLineages || bytes >= CONVERSATION_MAX_TOTAL_BYTES) {
				for (const { key } of this.cacheCandidates(quota.files)) {
					if (this.lockIsBusy(join(this.directory, `${key}.lock`))) continue;
					slots++;
					bytes -= quota.files.get(key)!;
				}
			}
			if (newLineages > 0 && slots <= 0) warnings.push("Worker transcript lineage quota is currently full; admission may reclaim unused storage, but new continuations may not be saved.");
			else if (slots < newLineages && newLineages > 0) warnings.push(`Worker transcript lineage quota has only ${slots} free for ${newLineages} new continuations before admission can reclaim unused storage.`);
			if (bytes >= CONVERSATION_MAX_TOTAL_BYTES) warnings.push("Worker total transcript byte quota is currently full; continuation may not be saved unless space is freed.");
			if (resumeKey && UUID.test(resumeKey)) {
				const file = lstatSync(join(this.directory, `${resumeKey}.jsonl`), { throwIfNoEntry: false });
				if (file?.isFile() && file.size >= CONVERSATION_MAX_FILE_BYTES) warnings.push("Resumed worker is at its per-transcript byte quota; further growth cannot be saved under the current quota.");
			}
			return warnings;
		} catch { return ["Worker transcript storage could not be inspected; continuation is not guaranteed."]; }
	}

	create(): ConversationResult<ConversationLease> {
		try {
			const prepared = this.prepare();
			if (!prepared.ok) return prepared;
			// Read history before admission, so the guarded read covers only appended bytes.
			try { this.entries(); } catch { /* reclaim reads it again under the guard */ }
			const guard = this.lock("admission");
			if (!guard.ok) return guard;
			try {
				this.reclaim();
				if (!this.makeRoom("admission")) return fail("quota", "Conversation storage quota exhausted");
				const key = randomUUID();
				return this.makeLease(key);
			} finally { guard.value(); }
		} catch (e) { return fail("storage", String(e)); }
	}

	acquire(runId: string, branchEntries?: readonly unknown[]): ConversationResult<{ record: ConversationRecord; lease: ConversationLease }> {
		let pendingLease: ConversationLease | undefined;
		try {
			const prepared = this.prepare();
			if (!prepared.ok) return prepared;
			const selected = this.select(runId, branchEntries);
			if (!selected.ok) return selected;
			const latest = selected.value;
			const lease = this.makeLease(latest.key, latest);
			if (!lease.ok) return lease;
			pendingLease = lease.value;
			// Re-read after the lock: another owner may have settled while we were acquiring it.
			const current = this.entries();
			const check = this.records(current).findLast((r) => r.key === latest.key);
			if (!check || check.runId !== latest.runId) return fail("stale", "Conversation changed during admission");
			if (this.forgotten(current).has(latest.key) || existsSync(join(this.directory!, `${latest.key}.forgotten`))) return fail("unavailable", "Conversation has been forgotten");
			pendingLease = undefined; // The successful caller now owns the lease and its writer lifecycle.
			return { ok: true, value: { record: latest, lease: lease.value } };
		} catch (e) { return fail("storage", String(e)); }
		finally { pendingLease?.release(); }
	}

	private select(runId: string, branchEntries?: readonly unknown[]): ConversationResult<ConversationRecord> {
		const entries = this.entries();
		const all = this.records(entries);
		const selected = all.findLast((r) => r.runId === runId);
		if (!selected) return fail("unavailable", "Conversation is unavailable in this session");
		const latest = all.findLast((r) => r.key === selected.key);
		if (!latest || latest.runId !== runId) return fail("stale", "A later turn already continued this conversation");
		if (this.forgotten(entries).has(selected.key) || existsSync(join(this.directory!, `${selected.key}.forgotten`))) return fail("unavailable", "Conversation has been forgotten");
		if (branchEntries && !this.records(branchEntries).some((r) => r.key === selected.key && r.runId === runId)) return fail("branch", "Conversation is not available on this session branch");
		if (this.expired(latest)) return fail("expired", "Conversation retention has expired");
		return { ok: true, value: latest };
	}

	/** Metadata-only candidates for the inspector. Verify the selected bytes when opened. */
	chatCandidates(branchEntries?: readonly unknown[]): ConversationRecord[] {
		return this.listings(branchEntries, false).filter((item) => item.available).map((item) => item.record);
	}

	async readChat(runId: string, branchEntries: readonly unknown[] | undefined, allowed: (record: ConversationRecord) => boolean, signal: AbortSignal): Promise<ConversationResult<WorkerChatSnapshot>> {
		try {
			if (!this.directory || !regularPath(this.directory) || !lstatSync(this.directory).isDirectory()) return fail("unavailable", "Saved conversation unavailable");
			const selected = this.select(runId, branchEntries);
			if (!selected.ok) return selected;
			if (!allowed(selected.value)) return fail("denied", "Saved conversation unavailable");
			const locked = this.lock(selected.value.key);
			if (!locked.ok) return locked;
			try {
				const current = this.select(runId, branchEntries);
				if (!current.ok) return current;
				if (current.value.key !== selected.value.key || !allowed(current.value)) return fail("changed", "Saved conversation unavailable");
				const chat = await savedWorkerChat(join(this.directory, `${current.value.key}.jsonl`), current.value.transcriptHash, CONVERSATION_MAX_FILE_BYTES, signal);
				if (this.expired(current.value) || !allowed(current.value) || signal.aborted) return fail("changed", "Saved conversation unavailable");
				return { ok: true, value: chat };
			} finally { locked.value(); }
		} catch { return fail("unavailable", "Saved conversation unavailable"); }
	}

	list(branchEntries?: readonly unknown[]): ConversationRecord[] {
		return this.listAll(branchEntries).filter((item) => item.available).map((item) => item.record);
	}

	listAll(branchEntries?: readonly unknown[]): ConversationListing[] {
		return this.listings(branchEntries, true);
	}

	private listings(branchEntries: readonly unknown[] | undefined, verifyDigest: boolean): ConversationListing[] {
		try {
			if (!this.directory || !regularPath(this.directory)) return [];
			const entries = this.entries();
			const all = this.records(entries), forgotten = this.forgotten(entries);
			const branch = branchEntries ? new Map(this.records(branchEntries).map((record) => [record.runId, record.key])) : undefined;
			const latest = new Map<string, ConversationRecord>();
			for (const record of all) latest.set(record.key, record);
			const out: ConversationListing[] = [];
			for (const r of latest.values()) {
				if (branch && branch.get(r.runId) !== r.key) continue;
				const file = join(this.directory, `${r.key}.jsonl`);
				const pendingMarker = existsSync(join(this.directory, `${r.key}.forgotten`));
				// Rotated cache entries remain historical metadata, not unavailable rows
				// that could crowd an older saved worker out of the bounded listing.
				if (r.cached && !pendingMarker && !existsSync(file)) continue;
				if (forgotten.has(r.key) || pendingMarker) {
					if (existsSync(file) || pendingMarker) out.push({ record: structuredClone(r), available: false, reason: "cleanup-pending" });
					continue;
				}
				let reason: string | undefined;
				if (this.lockIsBusy(join(this.directory, `${r.key}.lock`))) reason = "busy";
				else if (this.expired(r)) reason = "expired";
				else {
					try { if (!this.usableFile(file) || (verifyDigest && this.hashFile(file).digest !== r.transcriptHash)) reason = "transcript-unavailable"; }
					catch { reason = "transcript-unavailable"; }
				}
				out.push({ record: structuredClone(r), available: reason === undefined, ...(reason === undefined ? {} : { reason }) });
			}
			return out.slice(-CONVERSATION_MAX_LINEAGES);
		} catch { return []; }
	}

	/** Explicit, operator-requested cleanup; callback owns worktree verification/removal. */
	async forget(runId: string, branchEntries?: readonly unknown[]): Promise<ConversationResult<true>> {
		try {
			const prepared = this.prepare();
			if (!prepared.ok) return prepared;
			const all = this.records(this.entries());
			const selected = all.findLast((r) => r.runId === runId);
			if (!selected) return fail("unavailable", "Conversation is unavailable in this session");
			if (all.findLast((r) => r.key === selected.key)?.runId !== runId) return fail("stale", "A later conversation turn exists");
			if (branchEntries && !this.records(branchEntries).some((r) => r.key === selected.key && r.runId === runId)) return fail("branch", "Conversation is not available on this session branch");
			const locked = this.lock(selected.key);
			if (!locked.ok) return locked;
			try {
				const file = join(this.directory!, `${selected.key}.jsonl`);
				const marker = join(this.directory!, `${selected.key}.forgotten`);
				if (existsSync(file) && (!regularPath(file) || !lstatSync(file).isFile())) return fail("unsafe-path", "Transcript path is unsafe");
				if (existsSync(marker) && (!regularPath(marker) || !lstatSync(marker).isFile())) return fail("unsafe-path", "Conversation cleanup marker is unsafe");
				const current = this.entries();
				if (this.records(current).findLast((r) => r.key === selected.key)?.runId !== runId) return fail("stale", "Conversation changed during admission");
				const recorded = this.forgotten(current).has(selected.key);
				let markerState = existsSync(marker) ? readFileSync(marker, "utf8") : undefined;
				if (markerState !== undefined && markerState !== "pending" && markerState !== "cleaned") return fail("cleanup", "Conversation cleanup state is invalid");
				if (!recorded && markerState === undefined) { writeFileSync(marker, "pending", { flag: "wx", mode: 0o600 }); markerState = "pending"; }
				if (!recorded && markerState !== "cleaned" && retainsWorktree(selected)) {
					if (!this.deps.removeWorktree) { unlinkSync(marker); return fail("cleanup", "Worktree cleanup is unavailable"); }
					const cleaned = await this.deps.removeWorktree(structuredClone(selected));
					if (!cleaned.ok) { unlinkSync(marker); return fail("cleanup", cleaned.error); }
				}
				if (!existsSync(marker)) writeFileSync(marker, "cleaned", { flag: "wx", mode: 0o600 });
				else if (markerState !== "cleaned") writeFileSync(marker, "cleaned", { flag: "w", mode: 0o600 });
				if (!recorded) this.deps.append(CONVERSATION_FORGOTTEN_ENTRY, { owner: this.owner, key: selected.key, runId });
				if (existsSync(file)) {
					if (!regularPath(file) || !lstatSync(file).isFile()) return fail("unsafe-path", "Transcript path changed during cleanup");
					unlinkSync(file);
				}
				unlinkSync(marker);
				return { ok: true, value: true };
			} finally { locked.value(); }
		} catch (error) { return fail("storage", String(error)); }
	}

	/** Native managers only know their local branch and the history loaded when they opened it. */
	private entries(): readonly unknown[] {
		const local = this.deps.entries();
		const stored = this.nativeHistory.read(this.sessionFile!, this.deps.sessionId);
		if (!stored.length) return local;
		const persistedIds = new Set(stored.map((entry) => entry.id).filter((id) => typeof id === "string"));
		const unpersisted = local.filter((entry) => {
			const id = (entry as { id?: unknown } | null)?.id;
			return typeof id !== "string" || !persistedIds.has(id);
		});
		return [...stored, ...unpersisted];
	}

	private forgotten(entries: readonly unknown[]): Set<string> {
		const out = new Set<string>();
		for (const raw of entries) {
			if (!raw || typeof raw !== "object") continue;
			const entry = raw as { type?: unknown; customType?: unknown; data?: unknown };
			if (entry.type !== "custom" || entry.customType !== CONVERSATION_FORGOTTEN_ENTRY) continue;
			const data = entry.data as { owner?: unknown; key?: unknown; runId?: unknown } | null;
			if (data && typeof data.owner === "string" && data.owner !== this.owner) continue;
			if (!data || data.owner !== this.owner || typeof data.key !== "string" || !UUID.test(data.key) || typeof data.runId !== "string" || !RUN.test(data.runId)) throw new Error("Corrupt forgotten conversation history");
			out.add(data.key);
		}
		return out;
	}

	private records(entries: readonly unknown[]): ConversationRecord[] {
		const out: ConversationRecord[] = [];
		const seenRuns = new Set<string>();
		const latest = new Map<string, ConversationRecord>();
		for (const entry of entries) {
			if (!entry || typeof entry !== "object") continue;
			const e = entry as { type?: unknown; customType?: unknown; data?: unknown };
			if (e.type !== "custom" || e.customType !== CONVERSATION_ENTRY) continue;
			if (e.data && typeof e.data === "object" && typeof (e.data as { owner?: unknown }).owner === "string" && (e.data as { owner: string }).owner !== this.owner) continue;
			if (!validRecord(e.data, this.owner)) throw new Error("Corrupt conversation history");
			const record = structuredClone(e.data), previous = latest.get(record.key);
			if (seenRuns.has(record.runId) || (previous ? record.rootRunId !== previous.rootRunId || record.previousRunId !== previous.runId : record.rootRunId !== record.runId || record.previousRunId !== undefined)) throw new Error("Ambiguous conversation history");
			seenRuns.add(record.runId);
			latest.set(record.key, record);
			out.push(record);
		}
		return out;
	}
	private expired(record: ConversationRecord): boolean { return (this.deps.now?.() ?? Date.now()) - record.updatedAt > CONVERSATION_RETENTION_MS; }
	private prepare(): ConversationResult<true> {
		if (!this.directory) return fail("sessionless", "A persistent supervisor session is required");
		if (!prepareSessionStorage(this.directory)) return fail("unsafe-path", "Conversation storage directory is unsafe");
		return { ok: true, value: true };
	}
	private usableFile(file: string): boolean {
		try { const s = lstatSync(file); return regularPath(file) && s.isFile() && s.nlink === 1 && s.size > 0 && s.size <= CONVERSATION_MAX_FILE_BYTES; }
		catch { return false; }
	}
	private hashFile(file: string) {
		const fd = openSync(file, "r");
		try {
			const before = fstatSync(fd);
			if (!before.isFile() || before.size < 1 || before.size > CONVERSATION_MAX_FILE_BYTES) throw new Error("Invalid conversation transcript size");
			const hash = createHash("sha256"), buffer = Buffer.allocUnsafe(64 * 1024);
			let total = 0;
			for (;;) {
				const n = readSync(fd, buffer, 0, buffer.length, null);
				if (!n) break;
				total += n;
				if (total > CONVERSATION_MAX_FILE_BYTES) throw new Error("Conversation transcript exceeded quota during reading");
				hash.update(buffer.subarray(0, n));
			}
			const after = fstatSync(fd);
			if (total !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs) throw new Error("Conversation transcript changed during reading");
			return { digest: hash.digest("hex"), stat: after };
		} finally { closeSync(fd); }
	}
	/** Read-only discovery for a dedicated maintenance instance. Never create an owner,
	 * take its admission lock, or hold a lock across an await. Cold projects need no
	 * history scan unless at least one artifact is old enough for collection. */
	async sweep(signal: AbortSignal, active: boolean): Promise<void> {
		if (!this.directory || !this.sessionFile || signal.aborted || !regularPath(this.directory)) return;
		const cutoff = active ? undefined : Date.now() - CONVERSATION_RETENTION_MS;
		const keys = new Set<string>();
		for (const name of await readdir(this.directory)) {
			if (signal.aborted) return;
			const key = transcriptKey(name);
			if (!key) continue;
			if (cutoff !== undefined) {
				try { if ((await lstat(join(this.directory, name))).mtimeMs >= cutoff) continue; }
				catch { continue; }
			}
			keys.add(key);
		}
		if (!keys.size || !await this.nativeHistory.warm(this.sessionFile, this.deps.sessionId, signal)) return;
		const all = [...keys];
		for (let i = 0; i < all.length; i += RECLAIM_SCAN_LIMIT) {
			if (i) await setImmediate();
			if (signal.aborted || !regularPath(this.directory)) return;
			this.reclaim(all.slice(i, i + RECLAIM_SCAN_LIMIT), cutoff);
		}
	}

	/** Admission already excludes commits. Maintenance instead rechecks the native
	 * index after claiming the individual keys. Never infer quiescence from age. */
	private reclaim(batch?: string[], cutoff?: number): void {
		const index = () => {
			const entries = this.entries();
			return { latest: new Map(this.records(entries).map(r => [r.key, r])), forgotten: this.forgotten(entries) };
		};
		const held = new Map<string, () => void>();
		try {
			const initial = index();
			if (!existsSync(this.sessionFile!)) return;
			const keys = batch ?? new Set(readdirSync(this.directory!).slice(0, RECLAIM_SCAN_LIMIT).map(transcriptKey));
			for (const key of keys) {
				if (!key) continue;
				const record = initial.latest.get(key);
				if (record && !this.expired(record) && !initial.forgotten.has(key) && !existsSync(join(this.directory!, `${key}.forgotten`))) continue;
				const locked = this.lock(key);
				if (locked.ok) held.set(key, locked.value);
			}
			if (!held.size) return;
			const { latest, forgotten } = batch ? index() : initial;
			const unindexed: { key: string; file: string }[] = [];
			for (const key of held.keys()) {
				try {
					const file = join(this.directory!, `${key}.jsonl`);
					const marker = join(this.directory!, `${key}.forgotten`);
					const record = latest.get(key);
					const info = lstatSync(file, { throwIfNoEntry: false });
					if (info && (!info.isFile() || info.nlink !== 1 || !regularPath(file) || (cutoff !== undefined && info.mtimeMs >= cutoff))) continue;
					const cleanup = lstatSync(marker, { throwIfNoEntry: false });
					// Only a completed cleanup or a recorded forget authorizes finishing
					// an interrupted unlink. A pending worktree decision is never ours.
					if (cleanup && (!record || !cleanup.isFile() || cleanup.nlink !== 1 || cleanup.size !== 7
						|| !regularPath(marker) || readFileSync(marker, "utf8") !== "cleaned")) continue;
					if (record && (forgotten.has(key) || cleanup)) {
						if (info) unlinkSync(file);
						// Without a native tombstone, forget still needs this proof on its original branch.
						if (cleanup && forgotten.has(key)) unlinkSync(marker);
					} else if (info && record) {
						if (this.expired(record) && !retainsWorktree(record)) unlinkSync(file);
					} else if (info && !forgotten.has(key)) unindexed.push({ key, file });
				} catch { /* Leave an uncertain path for a later pass. */ }
			}
			// A stale local manager or an interrupted append can hide a peer's record.
			if (!unindexed.length) return;
			const absent = unmentionedKeys(this.sessionFile!, unindexed.map(item => item.key));
			for (const { key, file } of unindexed) {
				try { if (absent.has(key)) unlinkSync(file); }
				catch { /* Retained for the next pass. */ }
			}
		} catch { /* Missing or unreadable history cannot authorize deletion. */ }
		finally { for (const release of held.values()) release(); }
	}
	/** Fails closed: a session file that exists but cannot be read counts as mentioning the key. */
	private sessionFileMentions(key: string): boolean {
		try { return !unmentionedKeys(this.sessionFile!, [key]).has(key); }
		catch (error) { return (error as NodeJS.ErrnoException).code !== "ENOENT"; }
	}
	private quota() {
		const files = new Map<string, number>();
		let count = 0, bytes = 0;
		for (const name of readdirSync(this.directory!)) {
			const key = /^([0-9a-f-]+)\.(?:jsonl|lock)$/i.exec(name)?.[1];
			if (!key) continue;
			let s;
			try { s = lstatSync(join(this.directory!, name)); }
			catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
			if (s.isSymbolicLink() || !s.isFile()) throw new Error("Unsafe conversation storage entry");
			if (name.endsWith(".jsonl")) { count++; bytes += s.size; files.set(key, s.size); }
			else if (!existsSync(join(this.directory!, `${key}.jsonl`))) count++;
		}
		return { count, bytes, files };
	}

	/** The latest turn across all branches decides. A successful resume is no longer cached. */
	private cacheCandidates(files: ReadonlyMap<string, number>): ConversationRecord[] {
		const entries = this.entries();
		// Pi can allocate a path before its first flush. Local-only metadata cannot
		// establish that another activation has not promoted this turn.
		if (!existsSync(this.sessionFile!)) return [];
		const latest = new Map(this.records(entries).map((r) => [r.key, r]));
		const forgotten = this.forgotten(entries);
		return [...latest.values()].filter((r) => r.cached && files.has(r.key) && !forgotten.has(r.key)
			&& !existsSync(join(this.directory!, `${r.key}.forgotten`)))
			.sort((a, b) => a.updatedAt - b.updatedAt);
	}

	/** Caller holds admission, serializing new leases and commits. Never wait for a worker
	 * lock here: a reader, resume or forget might already own it. Confirm enough intact
	 * candidates before deleting any, then remeasure since other live files can grow. */
	private makeRoom(phase: "admission" | "settlement"): boolean {
		const admitting = phase === "admission";
		const fits = ({ count, bytes }: { count: number; bytes: number }) => admitting
			? count < CONVERSATION_MAX_LINEAGES && bytes < CONVERSATION_MAX_TOTAL_BYTES
			: bytes <= CONVERSATION_MAX_TOTAL_BYTES;
		const quota = this.quota();
		if (fits(quota)) return true;
		const held: { file: string; release: () => void }[] = [];
		try {
			for (const record of this.cacheCandidates(quota.files)) {
				const locked = this.lock(record.key);
				if (!locked.ok) continue;
				const file = join(this.directory!, `${record.key}.jsonl`);
				let intact = false;
				try {
					intact = !existsSync(join(this.directory!, `${record.key}.forgotten`)) && this.usableFile(file)
						&& this.hashFile(file).digest === record.transcriptHash;
				} catch { /* An unreadable or changing file stays put. */ }
				if (!intact) { locked.value(); continue; }
				held.push({ file, release: locked.value });
				quota.count--;
				quota.bytes -= quota.files.get(record.key)!;
				if (fits(quota)) break;
			}
			if (!fits(quota)) return false;
			for (const candidate of held) unlinkSync(candidate.file);
		} finally { for (const candidate of held) candidate.release(); }
		// Release first: a lock without a transcript still counts as a slot.
		return fits(this.quota());
	}
	/** Listing is read-only: only a positively identified dead owner is recoverable. */
	private lockIsBusy(path: string): boolean {
		return this.lockState(path) === "busy";
	}

	private lockState(path: string): "absent" | "busy" | "stale" {
		try {
			const info = lstatSync(path);
			if (!info.isFile() || info.isSymbolicLink() || info.size > 1024) return "busy";
			const data = JSON.parse(readFileSync(path, "utf8")) as { pid?: number; externalWriter?: unknown };
			if (processState(data.pid ?? 0) !== "dead") return "busy";
			if (data.externalWriter === undefined) return "stale";
			return typeof data.externalWriter === "number" && processState(data.externalWriter) === "dead" ? "stale" : "busy";
		} catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "busy"; }
	}
	private lock(name: string, token = randomUUID()): ConversationResult<() => void> {
		const path = join(this.directory!, `${name}.lock`);
		for (let attempt = 0; attempt < 2; attempt++) {
			try {
				publishLock(path, JSON.stringify({ pid: process.pid, token }));
				return { ok: true, value: () => { try { if (!lstatSync(path).isSymbolicLink() && JSON.parse(readFileSync(path, "utf8")).token === token) unlinkSync(path); } catch { /* already released */ } } };
			} catch (e) {
				if ((e as NodeJS.ErrnoException).code !== "EEXIST") return fail("storage", String(e));
				try {
					const state = this.lockState(path);
					if (state === "absent") continue;
					if (state === "busy") return fail("busy", "Conversation is already in use");
					const reclaim = tryFileClaim(this.directory!, `${name}.reclaim`);
					if (!reclaim) return fail("busy", "Conversation lock recovery is already in progress");
					try {
						// Only the claimant may unlink a dead owner. Recheck once the claim
						// is ours, since another claimant may already have replaced it.
						if (this.lockState(path) === "stale") unlinkSync(path);
					} finally { reclaim(); }
				} catch { return fail("busy", "Conversation lock cannot be verified"); }
			}
		}
		return fail("busy", "Conversation is already in use");
	}
	/** A settled turn cannot be replayed, so its commit outwaits a peer window's brief admission. */
	private lockWithin(name: string, timeoutMs: number): ConversationResult<() => void> {
		const deadline = performance.now() + timeoutMs;
		for (;;) {
			const locked = this.lock(name);
			const left = deadline - performance.now();
			if (locked.ok || locked.code !== "busy" || left <= 0) return locked;
			Atomics.wait(lockWait, 0, 0, Math.min(left, 10));
		}
	}
	private makeLease(key: string, previous?: ConversationRecord): ConversationResult<ConversationLease> {
		const token = randomUUID();
		const locked = this.lock(key, token);
		if (!locked.ok) return locked;
		const file = join(this.directory!, `${key}.jsonl`);
		const lockFile = join(this.directory!, `${key}.lock`);
		let baseline: ReturnType<ConversationStore["hashFile"]> | undefined;
		if (previous) {
			try {
				baseline = this.usableFile(file) ? this.hashFile(file) : undefined;
				if (baseline?.digest !== previous.transcriptHash) return fail("unavailable", "Conversation transcript is missing, incomplete or changed since settlement");
			} catch (error) { return fail("storage", String(error)); }
			finally { if (baseline?.digest !== previous.transcriptHash) locked.value(); }
		}
		let released = false, committed = false, attemptedAppend = false;
		const leaseOwned = (): boolean => {
			try {
				return !released && !committed && regularPath(lockFile) && lstatSync(lockFile).isFile()
					&& JSON.parse(readFileSync(lockFile, "utf8")).token === token;
			} catch { return false; }
		};
		const lease: ConversationLease = {
			key, file,
			exceedsFileLimit: () => {
				try {
					const stat = lstatSync(file);
					return stat.isFile() && stat.nlink === 1 && stat.size > CONVERSATION_MAX_FILE_BYTES && regularPath(file);
				} catch { return false; }
			},
			setExternalWriter: (externalWriter) => {
				if (!leaseOwned()) throw new Error("Conversation writer lease is unavailable");
				// Atomic replacement preserves the launching fence if the supervisor dies
				// before publishing the child PID or a filesystem write fails mid-update.
				const temp = `${lockFile}.${randomUUID()}.tmp`;
				try {
					writeFileSync(temp, JSON.stringify({ pid: process.pid, token, externalWriter }), { flag: "wx", mode: 0o600 });
					renameSync(temp, lockFile);
				} finally { try { unlinkSync(temp); } catch { /* renamed or absent */ } }
			},
			restoreRejectedResume: () => baseline !== undefined && leaseOwned() && restoreRejectedResume(file, baseline.stat, baseline.digest),
			release: () => {
				if (released) return;
				try {
					// Unsettled fresh attempts have no index entry through which forget could reach
					// them. An append failure may still have written the record to the native file.
					// Read the file only for uncertain appends: the originating context may be stale.
					if (!previous && !committed && (!attemptedAppend || !this.sessionFileMentions(key))
						&& existsSync(file) && regularPath(file) && lstatSync(file).isFile()) unlinkSync(file);
				} catch { /* A path or ownership that cannot be verified is retained. */ }
				finally { released = true; locked.value(); }
			},
			commit: (fields: ConversationCommit) => {
				if (released || committed) return fail("lease", "Conversation lease is no longer writable");
				try {
					if (!this.usableFile(file)) return lease.exceedsFileLimit()
						? fail("quota", "Conversation transcript exceeds per-conversation quota")
						: fail("unavailable", "Conversation transcript missing or unsafe");
					const record: ConversationRecord = { ...fields, key, owner: this.owner, transcriptHash: this.hashFile(file).digest, updatedAt: this.deps.now?.() ?? Date.now() };
					if (!validRecord(record, this.owner) || (previous ? record.rootRunId !== previous.rootRunId || record.previousRunId !== previous.runId : record.rootRunId !== record.runId || record.previousRunId !== undefined)) return fail("invalid", "Invalid conversation metadata or lineage");
					const guard = this.lockWithin("admission", COMMIT_ADMISSION_WAIT_MS);
					if (!guard.ok) return guard;
					try {
						const entries = this.entries();
						const records = this.records(entries);
						if (records.some((r) => r.runId === record.runId)) return fail("conflict", "Conversation run id already exists");
						if (previous && records.findLast((r) => r.key === key)?.runId !== previous.runId) return fail("stale", "Conversation changed during the turn");
						if (!this.makeRoom("settlement")) return fail("quota", "Conversation total storage quota exceeded");
						attemptedAppend = true;
						this.deps.append(CONVERSATION_ENTRY, structuredClone(record));
						committed = true;
						return { ok: true, value: structuredClone(record) };
					} finally { guard.value(); }
				} catch (e) { return fail("storage", String(e)); }
			},
		};
		return { ok: true, value: lease };
	}
}
