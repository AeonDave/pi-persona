import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { reviewCounts } from "../core/defects.ts";
import { verificationSummary } from "../core/worktree-verification.ts";
import {
	createTerminalResultRecord, intactVerification, isResultRef, readStoredBodyPage, parseTerminalResultInput,
	parseTerminalResultRecord, payloadBytes,
} from "./record.ts";
import {
	TERMINAL_RESULT_ENTRY, RESULT_MAX_ENTRIES, RESULT_MAX_PAYLOAD_BYTES, RESULT_LIST_DEFAULT, RESULT_LIST_MAX,
	type ArchiveEvidence, type ArchiveFailure, type ResultListRequest, type ResultPage, type ResultReadRequest,
	type ResultStorage, type ResultSummary, type ResultSummaryPage, type ResultWarning, type SaveOutcome,
	type TerminalResultArchiveDeps, type TerminalResultInput, type TerminalResultRecord,
} from "./types.ts";

interface RetainedResult {
	record: TerminalResultRecord;
	index: number;
	bytes: number;
	storage: ResultStorage;
	storageError?: string;
}
type Identity = RetainedResult | "expired" | "ambiguous" | "corrupt";

function identity(data: unknown): { ref?: string; originKey?: string } {
	try {
		if (data === null || typeof data !== "object") return {};
		const value = data as Record<string, unknown>;
		return {
			...(isResultRef(value.ref) ? { ref: value.ref } : {}),
			...(typeof value.originKey === "string" && value.originKey.length <= 1024 ? { originKey: value.originKey } : {}),
		};
	} catch { return {}; }
}

function summary(record: TerminalResultRecord, storage: ResultStorage): ResultSummary {
	// Parse again to detach metadata; listings and tiny body pages must never smuggle
	// a full command report through their summaries.
	const copy = parseTerminalResultRecord(record)!;
	const { body: _body, payloadHash: _hash, verification, ...metadata } = copy;
	return { ...metadata, storage, ...(verification ? { verification: verificationSummary(verification) } : {}) };
}

function validQuery(value: unknown, keys: readonly string[]): boolean {
	try {
		if (value === null || typeof value !== "object") return false;
		const proto: unknown = Object.getPrototypeOf(value);
		if (proto !== Object.prototype && proto !== null) return false;
		return Reflect.ownKeys(value).every((key) => {
			const descriptor = Object.getOwnPropertyDescriptor(value, key);
			return typeof key === "string" && keys.includes(key) && descriptor?.enumerable === true && "value" in descriptor;
		});
	} catch { return false; }
}

function errorDetail(error: unknown): string {
	try {
		const text = error instanceof Error ? error.message : String(error);
		return text.slice(0, 2048);
	} catch { return "Storage callback threw an unreadable error"; }
}

/** A bounded suffix of terminal reports, not a lifetime admission budget. Keep the
 * identities of rotated reports (never their bodies) so retries, including uncertain
 * appends, cannot alias a ref or write a second report for the same origin. */
export class TerminalResultArchive {
	private readonly deps: TerminalResultArchiveDeps;
	private hydrated = false;
	private hydrating = false;
	private historyCount = 0;
	private nextIndex = 0;
	private bytes = 0;
	private readonly retained: RetainedResult[] = [];
	private readonly refs = new Map<string, Identity>();
	private readonly origins = new Map<string, Identity>();
	private readonly warnings = new Set<ResultWarning>();
	private saving = false;

	constructor(deps: TerminalResultArchiveDeps) {
		// Copy callbacks/flags: mutating a caller's dependency object cannot retarget this owner.
		this.deps = { ...deps };
	}

	save(input: TerminalResultInput): SaveOutcome {
		if (this.saving || this.hydrating) return this.failure("busy", "A terminal result save or history accounting is already in progress");
		this.saving = true;
		try { this.hydrate(); return this.saveInput(input); }
		finally { this.saving = false; }
	}

	/** Ordinary rotation never needs operator intervention. */
	launchWarnings(expectedReports: number): string[] {
		if (expectedReports <= 0 || this.hydrating || this.saving) return [];
		this.hydrate();
		return this.deps.persistent && this.warnings.has("accounting-unavailable")
			? ["Terminal report storage accounting is unavailable; new reports can only be kept in memory."] : [];
	}

	/** Operator-only export comparison: never reassemble paged worker output. */
	verificationFor(ref: string) {
		if (!isResultRef(ref) || this.hydrating || this.saving) return undefined;
		this.hydrate();
		const found = this.refs.get(ref);
		return typeof found === "object" ? intactVerification(found.record) : undefined;
	}

	read(request: ResultReadRequest): ResultPage {
		if (this.hydrating) return this.failure("busy", "Terminal result history accounting is in progress");
		this.hydrate();
		if (!validQuery(request, ["ref", "offset", "limit"]) || !isResultRef(request.ref)) {
			return this.failure("invalid", "Expected result:<UUID> and an optional stored-body offset/limit");
		}
		const found = this.refs.get(request.ref);
		if (!found) return this.failure("unavailable", "Result reference is unavailable in this session");
		if (found === "expired") return this.failure("unavailable", "Report unavailable: outside this session's recent report window");
		if (typeof found === "string") return this.failure(found, "Result identity is ambiguous or corrupt in this owning session");
		const result = readStoredBodyPage(found.record, request.offset, request.limit);
		if (!result.ok) return this.failure("invalid", result.message);
		return {
			ok: true, summary: summary(found.record, found.storage), ...result.page,
			...this.evidence(found),
		};
	}

	/** Current activation only. Never hydrate history or parse report bodies during a UI paint. */
	recentReviews(limit: number) {
		const rows = [];
		for (let i = this.retained.length - 1; i >= 0 && rows.length < limit; i--) {
			const row = this.retained[i]!;
			if (row.index < this.historyCount) break;
			const { originRunId, status, criticReview } = row.record;
			if (originRunId && criticReview) rows.push({ id: originRunId, status, review: reviewCounts(criticReview) });
		}
		return rows.reverse();
	}

	list(request: ResultListRequest = {}): ResultSummaryPage {
		if (this.hydrating) return this.failure("busy", "Terminal result history accounting is in progress");
		this.hydrate();
		if (!validQuery(request, ["cursor", "limit"])) return this.failure("invalid", "Expected a result-list query");
		const cursor = request.cursor === undefined ? 0 : request.cursor;
		const limit = request.limit === undefined ? RESULT_LIST_DEFAULT : request.limit;
		if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > this.nextIndex
			|| !Number.isInteger(limit) || limit < 1 || limit > RESULT_LIST_MAX) {
			return this.failure("invalid", "Invalid result list cursor or limit (1..50)");
		}
		const results: ResultSummary[] = [];
		let nextCursor: number | undefined;
		for (const row of this.retained) {
			if (row.index < cursor) continue;
			if (results.length === limit) { nextCursor = row.index; break; }
			results.push(summary(row.record, row.storage));
		}
		return { ok: true, results, ...(nextCursor === undefined ? {} : { nextCursor }), ...this.evidence() };
	}

	private saveInput(value: unknown): SaveOutcome {
		const input = parseTerminalResultInput(value);
		if (!input) return this.failure("invalid", "Invalid terminal result projection or metadata limits");
		const existing = this.origins.get(input.originKey);
		if (existing === "expired") return this.failure("unavailable", "This origin is outside the recent report window");
		if (typeof existing === "string") return this.failure(existing, "The origin already has an ambiguous or corrupt result");
		if (existing) {
			const candidate = createTerminalResultRecord(input, existing.record.ref, input.createdAt ?? existing.record.createdAt);
			if (!isDeepStrictEqual(candidate, existing.record)) {
				return this.failure("conflict", "The immutable origin already belongs to a different terminal payload");
			}
			return this.receipt(existing, true);
		}
		let record: TerminalResultRecord;
		try {
			const ref = this.deps.makeRef === undefined ? `result:${randomUUID()}` : this.deps.makeRef();
			if (!isResultRef(ref)) return this.failure("invalid", "Reference factory must return result:<UUID>");
			const collision = this.refs.get(ref);
			if (collision) return this.failure(collision === "ambiguous" || collision === "corrupt" ? collision : "conflict", "Generated result reference is already occupied");
			record = createTerminalResultRecord(input, ref, input.createdAt ?? (this.deps.clock === undefined ? Date.now() : this.deps.clock()));
		} catch (error) { return this.failure("invalid", errorDetail(error)); }
		// Reserve before the host callback: it can throw after committing the record.
		const row = this.retain(record, "memory-only");
		if (this.deps.persistent && !this.warnings.has("accounting-unavailable")) {
			try {
				this.deps.append(TERMINAL_RESULT_ENTRY, parseTerminalResultRecord(record)!);
				row.storage = "session-entry";
			} catch (error) { row.storageError = errorDetail(error); }
		}
		return this.receipt(row, false);
	}

	private retain(record: TerminalResultRecord, storage: ResultStorage): RetainedResult {
		const row = { record, storage, index: this.nextIndex++, bytes: payloadBytes(record) };
		this.refs.set(record.ref, row);
		this.origins.set(record.originKey, row);
		this.retained.push(row);
		this.bytes += row.bytes;
		while (this.retained.length > RESULT_MAX_ENTRIES || this.bytes > RESULT_MAX_PAYLOAD_BYTES) {
			const oldest = this.retained.shift()!;
			this.bytes -= oldest.bytes;
			this.refs.set(oldest.record.ref, "expired");
			this.origins.set(oldest.record.originKey, "expired");
		}
		return row;
	}

	private receipt(row: RetainedResult, idempotent: boolean): SaveOutcome {
		const { record, storage, storageError } = row;
		return {
			ok: true, ref: record.ref, storage, summary: summary(record, storage), idempotent,
			...(storageError === undefined ? {} : { storageError }),
			...this.evidence(row),
		};
	}

	private hydrate(): void {
		if (this.hydrated) return;
		this.hydrated = true;
		this.hydrating = true;
		if (!this.deps.persistent) this.warnings.add("no-session-storage");
		try {
			const entries = this.deps.entries();
			if (!Array.isArray(entries)) throw new Error("Invalid owning-session entry list");
			for (const entry of entries) {
				try {
					if (entry?.type === "custom" && entry.customType === TERMINAL_RESULT_ENTRY) this.restore(entry.data);
				} catch { this.warnings.add("accounting-unavailable"); }
			}
		} catch { this.warnings.add("accounting-unavailable"); }
		finally {
			this.historyCount = this.nextIndex;
			this.hydrating = false;
		}
	}

	private restore(data: unknown): void {
		const record = parseTerminalResultRecord(data);
		const { ref, originKey } = record ?? identity(data);
		const byRef = ref ? this.refs.get(ref) : undefined;
		const byOrigin = originKey ? this.origins.get(originKey) : undefined;
		if (record && !byRef && !byOrigin) {
			this.retain(record, this.deps.persistent ? "session-entry" : "memory-only");
			return;
		}
		if (record && typeof byRef === "object" && byRef === byOrigin && isDeepStrictEqual(record, byRef.record)) {
			this.warnings.add("duplicate-history");
			return;
		}
		if (!record) {
			this.warnings.add("invalid-history");
			// A malformed but serializable entry is not a storage read failure.
			try { payloadBytes(data); } catch { this.warnings.add("accounting-unavailable"); }
		} else this.warnings.add("ambiguous-history");
		const problem = !record || byRef === "corrupt" || byOrigin === "corrupt" ? "corrupt" : "ambiguous";
		for (const row of new Set([byRef, byOrigin])) {
			if (typeof row !== "object") continue;
			this.retained.splice(this.retained.indexOf(row), 1);
			this.bytes -= row.bytes;
			this.refs.set(row.record.ref, problem);
			this.origins.set(row.record.originKey, problem);
		}
		if (ref) this.refs.set(ref, problem);
		if (originKey) this.origins.set(originKey, problem);
	}

	private evidence(row?: RetainedResult): ArchiveEvidence {
		const warnings = new Set(this.warnings);
		if (row?.record.truncated) warnings.add("body-truncated");
		if (row?.storageError !== undefined) warnings.add("append-failed");
		return {
			accounting: { chargedEntries: this.retained.length, chargedPayloadBytes: warnings.has("accounting-unavailable") ? null : this.bytes },
			warnings: [...warnings],
		};
	}

	private failure(reason: ArchiveFailure["reason"], message: string): ArchiveFailure {
		return { ok: false, reason, message, ...this.evidence() };
	}
}
