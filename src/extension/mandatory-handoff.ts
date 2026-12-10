/**
 * The hand-off of a mandated orchestration's outcome to the supervisor run it was performed for.
 */
import { fenceUntrusted } from "../core/fence.ts";
import { boundCompletionSurface, MAX_COMPLETION_REPORT_CHARS } from "../engine/async.ts";
import type { FailureKind } from "../orchestration/types.ts";
import { resultReceiptHint, type ResultReceipt } from "../results/retrieval.ts";

export interface MandatoryOutcome {
	label: string;
	output: string;
	ok: boolean;
	error?: string;
	failureKind?: FailureKind;
	resultReceipt?: ResultReceipt;
}

/** The hidden message that carries the outcome into the user's run. */
export const MANDATORY_HANDOFF_CUSTOM_TYPE = "pi-persona-orchestration";

/** The hand-off text, bounded as one completion surface like every other: the verdict wording leads,
 *  the fence holds the untrusted report, and the receipt of the saved result closes it. */
export function mandatoryHandoff(outcome: MandatoryOutcome): string {
	const receipt = resultReceiptHint(outcome.resultReceipt);
	const saved = outcome.resultReceipt?.ref !== undefined && outcome.resultReceipt.truncated !== true;
	const text = `[orchestration: ${outcome.label}] ${verdict(outcome)}:\n\n${fenceUntrusted(evidence(outcome))}${receipt ? `\n\n${receipt}` : ""}`;
	return boundCompletionSurface(text, `orchestration report truncated at ${MAX_COMPLETION_REPORT_CHARS} characters${saved ? "; the saved result named below holds all of it" : ""}`);
}

function verdict(outcome: MandatoryOutcome): string {
	// A successful mandatory run is a ruling the supervisor presents without spending the same council twice.
	if (outcome.ok) return "The mandated multi-agent orchestration was run on the user's request and produced the result below. Present and build on it as your answer — do not re-run it";
	return outcome.failureKind === "abort"
		? "The mandated multi-agent orchestration was CANCELLED. Report the cancellation; do not present its partial output as approved, and do not resume or re-run it unless the user explicitly asks"
		: "The mandated multi-agent orchestration FAILED or remained unresolved. Do not present its output as approved or claim completion. Report the blocker, then repair and verify before declaring success";
}

function evidence(outcome: MandatoryOutcome): string {
	if (outcome.ok || !outcome.error || outcome.error === outcome.output) return outcome.output;
	return `${outcome.output}\n\n--- RUNTIME ERROR ---\n${outcome.error}`;
}
