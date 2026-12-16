/** Supervisor-facing terminal receipts and the shared fenced page projection. No lifecycle effects. */
import { type CriticReview, defectChanges } from "../core/defects.ts";
import { exportVerdict, patchObservation, verificationSummary, type VerificationSummary, type WorktreeVerificationResult } from "../core/worktree-verification.ts";
import { fenceUntrusted } from "../core/fence.ts";
import { RESULT_READ_DEFAULT, RESULT_READ_MAX, type ResultStorage, type SaveOutcome, type TerminalStatus } from "./types.ts";
import type { StoredBodyPage } from "./record.ts";

export interface ResultReceipt {
	ref?: string;
	storage?: ResultStorage;
	truncated?: boolean;
	warning?: string;
}

export type SelectedTerminalOutput = {
	body: string;
	provenance: "result-output" | "partial-output";
};

/** Select one retained result body without merging unrelated transcripts. On interrupted runs,
 *  recover progress only when it is a strict exact-prefix extension of the final partial result. */
export function selectTerminalOutput(
	resultOutput: string,
	partialOutput: string,
	status: TerminalStatus | "running",
): SelectedTerminalOutput | undefined {
	const hasResult = resultOutput.trim().length > 0;
	const hasPartial = partialOutput.trim().length > 0;
	if (hasResult && hasPartial && (status === "stopped" || status === "failed")
		&& partialOutput.length > resultOutput.length && partialOutput.startsWith(resultOutput)) {
		return { body: partialOutput, provenance: "partial-output" };
	}
	if (hasResult) return { body: resultOutput, provenance: "result-output" };
	if (hasPartial) return { body: partialOutput, provenance: "partial-output" };
	return undefined;
}

export function resultReceipt(outcome: SaveOutcome): ResultReceipt {
	if (!outcome.ok) return { warning: `Terminal report not archived (${outcome.reason}).` };
	return {
		ref: outcome.ref, storage: outcome.storage, truncated: outcome.summary.truncated,
		...(outcome.warnings.length > 0 ? { warning: `Terminal storage: ${outcome.warnings.join(", ")}.` } : {}),
	};
}

export function resultReceiptHint(receipt: ResultReceipt | undefined): string {
	if (!receipt) return "";
	const reference = receipt.ref
		? `${receipt.ref} · ${receipt.storage === "session-entry" ? "native session entry accepted (not an fsync guarantee)" : "memory-only; runtime-only, not durable"}. Read with intercom { action:"result", ref:"${receipt.ref}" }.`
		: "";
	return [reference, receipt.truncated ? "Saved report truncated by archive limits." : "", receipt.warning ?? ""].filter(Boolean).join(" ");
}

/** Live reports are not restricted to archive body retention; paging still obeys the same UTF-16 contract. */
export function pageLiveResult(body: string, offset = 0, limit = RESULT_READ_DEFAULT): StoredBodyPage | undefined {
	const splitsPair = (at: number): boolean => at > 0 && at < body.length
		&& /[\uD800-\uDBFF]/.test(body[at - 1]!) && /[\uDC00-\uDFFF]/.test(body[at]!);
	if (!Number.isSafeInteger(offset) || offset < 0 || offset > body.length || splitsPair(offset)
		|| !Number.isInteger(limit) || limit < 2 || limit > RESULT_READ_MAX) return undefined;
	let end = Math.min(body.length, offset + limit);
	if (splitsPair(end)) end--;
	return { body: body.slice(offset, end), offset, endOfStoredBody: end === body.length, ...(end < body.length ? { nextOffset: end } : {}) };
}

/** Only runtime enum/numeric observations become trusted text; command content stays paged. */
function runtimeVerificationSummary(report: VerificationSummary): string {
	const patch = report.patchChanged === undefined ? "" : ` · ${patchObservation(report.patchChanged)}`;
	return `Runtime verification observation: ${report.status} · ${report.exitCode === undefined ? "no exit observed" : `exit ${report.exitCode}`} · ${report.durationMs} ms${report.outputTruncated ? " · command output truncated" : ""}${patch}.`;
}

type Observations = { criticReview?: CriticReview; verification?: VerificationSummary | WorktreeVerificationResult };

/** IDs are validated; issue and evidence prose stay inside the critic's fenced report. */
function defectReport(review: CriticReview | undefined, compact: boolean): string {
	if (!review?.checks) return "";
	const checks = review.checks;
	const last = checks.at(-1);
	if (!last) return "Defects: no valid check";
	if (compact) return `Defects at round ${checks.length}: ${last.open.length} open`;
	const lines = defectChanges(checks).map(({ open, added, fixed, reopened }, index) => {
		const { ref, draftRef } = checks[index]!;
		const delta = [
			added.length && `added ${added.join(",")}`,
			fixed.length && `fixed ${fixed.join(",")}`,
			reopened.length && `reopened ${reopened.join(",")}`,
		].filter(Boolean).join("; ");
		const change = delta || (index ? "unchanged" : "");
		return [`Defects round ${index + 1}: open ${open.join(",") || "none"}${change ? "; " + change : ""}`,
			ref && `review ${ref}`, draftRef && `draft ${draftRef}`].filter(Boolean).join(" · ");
	});
	if (checks.length !== review.rounds) lines.push(`No valid defect check for round ${review.rounds}.`);
	return lines.join("\n");
}

export function resultObservations({ criticReview, verification }: Observations, compact = false): string[] {
	const lines: string[] = [];
	if (criticReview) lines.push(`Critic review: ${criticReview.status} · rounds: ${criticReview.rounds}`);
	const defects = defectReport(criticReview, compact);
	if (defects) lines.push(defects);
	if (verification) {
		const summary = "command" in verification ? verificationSummary(verification) : verification;
		lines.push(exportVerdict(summary.exportStatus), runtimeVerificationSummary(summary));
	}
	return lines;
}

/** Metadata is caller-owned; report and diagnostic text are always independently fenced. */
export function projectResultPage(page: StoredBodyPage, error?: string, observations: Observations = {}): string {
	const cause = error ? `\nFailure detail:\n${fenceUntrusted(error.slice(0, 2048))}` : "";
	const observed = resultObservations(observations).join("\n");
	const next = page.nextOffset === undefined ? "end of stored body" : `next offset: ${page.nextOffset}`;
	return `Page offset ${page.offset}; ${page.body.length} UTF-16 units; ${next}.${observed ? `\n${observed}` : ""}${cause}\n${page.body === "(no output)" ? page.body : fenceUntrusted(page.body)}`;
}
