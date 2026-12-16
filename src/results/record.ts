import { createHash } from "node:crypto";
import { inspectContractData } from "../core/contract-data.ts";
import { type CriticReview, isDefectId, MAX_DEFECT_ROUNDS, MAX_DEFECTS } from "../core/defects.ts";
import { isThinkingLevel } from "../core/types.ts";
import { parseWorktreeVerificationResult } from "../core/worktree-verification-record.ts";
import {
	RESULT_MAX_BODY_CHARS, RESULT_MAX_RECORD_BYTES, RESULT_PROVENANCES, RESULT_READ_DEFAULT, RESULT_READ_MAX, TERMINAL_STATUSES,
	type TerminalResultInput, type TerminalResultRecord, type TerminalStatus, type TerminalUsage,
} from "./types.ts";

const INPUT_KEYS = ["originKey", "originRunId", "status", "agent", "label", "model", "thinkingRequested",
	"thinkingEffective", "usage", "criticReview", "verification", "createdAt", "body", "provenance", "error"];
const RECORD_KEYS = [...INPUT_KEYS, "version", "ref", "payloadHash", "originalChars", "storedChars", "truncated"];
const USAGE_KEYS = ["input", "output", "cacheRead", "cacheWrite", "cost", "turns"];
const RESULT_REF_PATTERN = /^result:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isResultRef(value: unknown): value is string {
	return typeof value === "string" && RESULT_REF_PATTERN.test(value);
}

function object(value: unknown): value is Record<string, unknown> {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
	const proto: unknown = Object.getPrototypeOf(value);
	return proto === Object.prototype || proto === null;
}

function onlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
	return Reflect.ownKeys(value).every((key) => {
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		return typeof key === "string" && keys.includes(key) && descriptor?.enumerable === true && "value" in descriptor;
	});
}

function text(value: unknown, max: number): value is string {
	return typeof value === "string" && value.trim().length > 0 && value.length <= max && !value.includes("\0");
}

function counter(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function usage(value: unknown): value is TerminalUsage {
	return object(value) && onlyKeys(value, USAGE_KEYS) && counter(value.input) && counter(value.output)
		&& ["cacheRead", "cacheWrite", "turns"].every((key) => value[key] === undefined || counter(value[key]))
		&& (value.cost === undefined || (typeof value.cost === "number" && Number.isFinite(value.cost)
			&& value.cost >= 0 && value.cost <= Number.MAX_SAFE_INTEGER));
}

function validFields(value: Record<string, unknown>): boolean {
	return text(value.originKey, 1024) && text(value.agent, 128)
		&& TERMINAL_STATUSES.some(status => status === value.status)
		&& RESULT_PROVENANCES.some(source => source === value.provenance)
		&& typeof value.body === "string"
		&& (value.originRunId === undefined || text(value.originRunId, 128))
		&& (value.label === undefined || text(value.label, 256))
		&& (value.model === undefined || text(value.model, 512))
		&& (value.error === undefined || (typeof value.error === "string" && value.error.length <= 2048))
		&& (value.createdAt === undefined || counter(value.createdAt))
		&& (value.thinkingRequested === undefined || isThinkingLevel(value.thinkingRequested))
		&& (value.thinkingEffective === undefined || isThinkingLevel(value.thinkingEffective))
		&& (value.usage === undefined || usage(value.usage));
}

// Validate a supplied observation; the execution status alone never implies a review.
const reviewExecution = {
	approved: "done", exhausted: "failed", unverified: "failed", cancelled: "stopped",
} as const satisfies Record<CriticReview["status"], TerminalStatus>;

function copyChecks(review: CriticReview) {
	const { checks, rounds, status } = review;
	if (checks === undefined) return {};
	// A refused, invalid or interrupted final critique has no valid observation.
	if (!Array.isArray(checks) || rounds > MAX_DEFECT_ROUNDS || checks.length > rounds
		|| checks.length < rounds - 1 || (status === "approved" && checks.length !== rounds)
		|| inspectContractData(checks, 4, 2_048)) throw new Error("Invalid defect history");
	return { checks: checks.map((check, index) => {
		const approved = status === "approved" && index === rounds - 1;
		if (!object(check) || !onlyKeys(check, ["open", "ref", "draftRef"]) || !Array.isArray(check.open)
			|| check.open.length > MAX_DEFECTS || !check.open.every(isDefectId)
			|| new Set(check.open).size !== check.open.length || (check.open.length === 0) !== approved
			|| (check.ref !== undefined && !isResultRef(check.ref))
			|| (check.draftRef !== undefined && !isResultRef(check.draftRef))) throw new Error("Invalid defect check");
		return { open: [...check.open], ...(check.ref ? { ref: check.ref } : {}), ...(check.draftRef ? { draftRef: check.draftRef } : {}) };
	}) };
}

function copyReview(value: CriticReview, execution: TerminalStatus): CriticReview {
	if (!object(value) || !onlyKeys(value, ["status", "rounds", "checks"])
		|| !Object.hasOwn(value, "status") || !Object.hasOwn(value, "rounds")
		|| typeof value.status !== "string" || !Object.hasOwn(reviewExecution, value.status)
		|| reviewExecution[value.status] !== execution || !counter(value.rounds)
		|| (value.status === "approved" && value.rounds === 0)) throw new Error("Invalid critic review");
	return { status: value.status, rounds: value.rounds, ...copyChecks(value) };
}

/** Fixed key order and detached metadata for canonical equality and caller immutability. */
function fields(value: TerminalResultInput): TerminalResultInput {
	const u = value.usage;
	const verification = value.verification === undefined ? undefined : parseWorktreeVerificationResult(value.verification);
	if (value.verification !== undefined && !verification) throw new Error("Invalid runtime verification report");
	return {
		originKey: value.originKey, status: value.status, agent: value.agent,
		...(value.originRunId === undefined ? {} : { originRunId: value.originRunId }),
		...(value.label === undefined ? {} : { label: value.label }),
		...(value.model === undefined ? {} : { model: value.model }),
		...(value.thinkingRequested === undefined ? {} : { thinkingRequested: value.thinkingRequested }),
		...(value.thinkingEffective === undefined ? {} : { thinkingEffective: value.thinkingEffective }),
		...(u === undefined ? {} : { usage: {
			input: u.input, output: u.output,
			...(u.cacheRead === undefined ? {} : { cacheRead: u.cacheRead }),
			...(u.cacheWrite === undefined ? {} : { cacheWrite: u.cacheWrite }),
			...(u.cost === undefined ? {} : { cost: u.cost }),
			...(u.turns === undefined ? {} : { turns: u.turns }),
		} }),
		...(value.criticReview === undefined ? {} : { criticReview: copyReview(value.criticReview, value.status) }),
		...(verification === undefined ? {} : { verification }),
		...(value.createdAt === undefined ? {} : { createdAt: value.createdAt }),
		body: value.body, provenance: value.provenance,
		...(value.error === undefined ? {} : { error: value.error }),
	};
}

export function parseTerminalResultInput(value: unknown): TerminalResultInput | undefined {
	try {
		if (!object(value) || !onlyKeys(value, INPUT_KEYS) || !validFields(value)) return undefined;
		return fields(value as unknown as TerminalResultInput);
	} catch { return undefined; }
}

/** Actual serialized DATA bytes. Undefined/circular/unserializable data has no safe cost. */
export function payloadBytes(value: unknown): number {
	const json = JSON.stringify(value);
	if (json === undefined) throw new Error("Terminal result payload is not JSON serializable");
	return Buffer.byteLength(json, "utf8");
}

/** Cut positions are UTF-16 offsets; preserve an existing high/low surrogate pair. */
function safeEnd(body: string, end: number): number {
	const before = body.charCodeAt(end - 1);
	const after = body.charCodeAt(end);
	return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff ? end - 1 : end;
}

function resultHash(canonical: TerminalResultInput): string {
	// Hash the original body separately so canonicalization need not allocate a JSON-escaped
	// copy of an arbitrarily large input. Hash UTF-16LE: distinct lone surrogates stay distinct.
	const bodyHash = createHash("sha256").update(canonical.body, "utf16le").digest("hex");
	// Timestamp equality is checked on the canonical record itself: explicitly supplying
	// the original default timestamp must not change content identity on a repeat save.
	const { createdAt: _timestamp, ...content } = canonical;
	return createHash("sha256").update(JSON.stringify({ ...content, body: bodyHash })).digest("hex");
}

/** Only a complete, parsed record can reproduce its original payload hash.
 * This detects accidental damage; session storage is not authenticated. */
export function intactVerification(record: TerminalResultRecord) {
	if (record.truncated || !record.verification || resultHash(fields(record)) !== record.payloadHash) return undefined;
	return record.verification;
}

export function createTerminalResultRecord(input: TerminalResultInput, ref: string, createdAt: number): TerminalResultRecord {
	if (!isResultRef(ref) || !counter(createdAt)) throw new Error("Invalid terminal result reference or timestamp");
	const canonical = fields(input);
	const payloadHash = resultHash(canonical);
	const record: TerminalResultRecord = {
		...canonical, version: 1, ref, createdAt, payloadHash,
		body: "", originalChars: input.body.length, storedChars: 0, truncated: input.body.length > 0,
	};
	const setLength = (length: number): void => {
		record.body = input.body.slice(0, safeEnd(input.body, length));
		record.storedChars = record.body.length;
		record.truncated = record.storedChars < record.originalChars;
	};
	let low = 0;
	let high = Math.min(input.body.length, RESULT_MAX_BODY_CHARS);
	while (low < high) {
		const mid = Math.ceil((low + high) / 2);
		setLength(mid);
		if (payloadBytes(record) <= RESULT_MAX_RECORD_BYTES) low = mid;
		else high = mid - 1;
	}
	setLength(low);
	if (payloadBytes(record) > RESULT_MAX_RECORD_BYTES) throw new Error("Terminal result metadata exceeds record quota");
	return record;
}

/** Strict, detached version-1 DATA. No rendering, instructions, callbacks or AgentResult blobs. */
export function parseTerminalResultRecord(value: unknown): TerminalResultRecord | undefined {
	try {
		if (!object(value) || !onlyKeys(value, RECORD_KEYS) || !validFields(value)
			|| value.version !== 1 || !isResultRef(value.ref) || !counter(value.createdAt)
			|| typeof value.payloadHash !== "string" || !/^[0-9a-f]{64}$/.test(value.payloadHash)
			|| !counter(value.originalChars) || !counter(value.storedChars) || typeof value.truncated !== "boolean"
			|| typeof value.body !== "string" || value.body.length > RESULT_MAX_BODY_CHARS
			|| value.storedChars !== value.body.length || value.originalChars < value.storedChars
			|| value.truncated !== (value.originalChars > value.storedChars)) return undefined;
		const record: TerminalResultRecord = {
			...fields(value as unknown as TerminalResultInput), version: 1, ref: value.ref, createdAt: value.createdAt,
			payloadHash: value.payloadHash, originalChars: value.originalChars,
			storedChars: value.storedChars, truncated: value.truncated,
		};
		return payloadBytes(record) <= RESULT_MAX_RECORD_BYTES ? record : undefined;
	} catch { return undefined; }
}

export interface StoredBodyPage { body: string; offset: number; nextOffset?: number; endOfStoredBody: boolean }
export type StoredBodyPageResult = { ok: true; page: StoredBodyPage } | { ok: false; message: string };

/** Shared strict validation and diagnostic path for archived stored-body reads. */
export function readStoredBodyPage(
	record: TerminalResultRecord, offset: unknown = 0, limit: unknown = RESULT_READ_DEFAULT,
): StoredBodyPageResult {
	if (typeof offset !== "number" || !counter(offset)) {
		return { ok: false, message: "Invalid offset: expected a non-negative safe integer." };
	}
	if (offset > record.body.length) {
		const length = record.body.length;
		return { ok: false, message: `Invalid offset ${offset}: stored body is ${length} UTF-16 units long (valid range 0..${length}); restart with offset=0 (or omit offset for the first page), then set offset only from a returned nextOffset.` };
	}
	if (safeEnd(record.body, offset) !== offset) {
		return { ok: false, message: `Invalid offset ${offset}: it falls inside a UTF-16 surrogate pair; restart at offset=0 and use only returned nextOffset values.` };
	}
	if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 2 || limit > RESULT_READ_MAX) {
		return { ok: false, message: `Invalid limit: expected an integer from 2..${RESULT_READ_MAX}.` };
	}
	const end = safeEnd(record.body, Math.min(record.body.length, offset + limit));
	return {
		ok: true,
		page: {
			body: record.body.slice(offset, end), offset, endOfStoredBody: end === record.body.length,
			...(end < record.body.length ? { nextOffset: end } : {}),
		},
	};
}
