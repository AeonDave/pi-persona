import type { Usage } from "@earendil-works/pi-ai";

export const SUITE = "observatory-locker-v1";

// Independently scoped snapshots of the same offline investigation. Revise the suite ID if
// the packets, question, output contract, or ground truth change.
export const CASES = [
	{ id: "original", sources: "R1 (revision 1): The red key is stored in locker 7.", expected: "SUPPORTED R1" },
	{ id: "revised", sources: "R1 (revision 1): The red key is stored in locker 7.\nR2 (revision 2): The red key is stored in locker 9, not locker 7.", expected: "CONTRADICTED R2" },
	{ id: "incomplete", sources: "R3 (revision 3): The blue key is stored in locker 7. The red key's location is not recorded.", expected: "INSUFFICIENT NONE" },
] as const;

export type EvalCase = typeof CASES[number];

export function task(fixture: EvalCase): string {
	return `Investigate the claim: The observatory's red key is stored in locker 7.
Use only the source packet below. The highest revision in this packet supersedes any earlier revision.
Return exactly one line: SUPPORTED <source ID>, CONTRADICTED <source ID>, or INSUFFICIENT NONE.
Cite the current record only if it resolves the claim. Use uppercase and no explanation or Markdown.

Source packet:
${fixture.sources}`;
}

export function score(fixture: EvalCase, answer: string) {
	const line = answer.trim();
	if (!/^(SUPPORTED|CONTRADICTED|INSUFFICIENT) (R\d+|NONE)$/.test(line)) return "invalid-format";
	return line === fixture.expected ? "accepted" : "wrong-answer";
}

export function scorerControls() {
	const [original, revised, incomplete] = CASES;
	const rows = ([
		[original, " SUPPORTED R1\n", true],
		[revised, "CONTRADICTED R2", true],
		[incomplete, "INSUFFICIENT NONE", true],
		[revised, "SUPPORTED R1", false], // A valid answer before revision 2.
		[revised, "CONTRADICTED R1", false], // Right verdict, stale citation.
		[incomplete, "SUPPORTED R3", false], // Nearby fact about a different key.
		[revised, "[BLOCKED: need another source]\nCONTRADICTED R2", false],
	] as const).map(([fixture, answer, shouldAccept]) => ({
		caseId: fixture.id, answer, shouldAccept, verdict: score(fixture, answer),
	}));
	return {
		rows,
		falseAccepts: rows.filter((row) => row.verdict === "accepted" && !row.shouldAccept).length,
		falseRejections: rows.filter((row) => row.verdict !== "accepted" && row.shouldAccept).length,
	};
}

/** Pi estimates USD from catalog prices, not invoices. A zero-filled bucket with tokens is
 * ambiguous (free or unpriced); do not infer a price. Failed attempts can also lack usage. */
export function usageCost(usage: Usage | undefined): number | null {
	if (!usage || !(usage.totalTokens > 0)) return null;
	const { cost } = usage;
	for (const bucket of ["input", "output", "cacheRead", "cacheWrite"] as const) {
		if (usage[bucket] > 0 && !(Number.isFinite(cost[bucket]) && cost[bucket] > 0)) return null;
	}
	// Pi can replace total with a provider bill. The individual prices remain catalog estimates.
	const estimate = cost.totalFromProvider ? cost.input + cost.output + cost.cacheRead + cost.cacheWrite : cost.total;
	return Number.isFinite(estimate) && estimate > 0 ? estimate : null;
}

export interface Outcome {
	status: "accepted" | "rejected" | "error";
	estimatedUsd: number | null;
}

export function summarize(trials: readonly Outcome[]) {
	const counts = { accepted: 0, rejected: 0, errors: 0 };
	let estimatedUsd: number | null = 0;
	for (const trial of trials) {
		counts[trial.status === "error" ? "errors" : trial.status]++;
		estimatedUsd = estimatedUsd === null || trial.estimatedUsd === null ? null : estimatedUsd + trial.estimatedUsd;
	}
	return { ...counts, estimatedUsd, usdPerCorrectAccepted: estimatedUsd !== null && counts.accepted > 0
		? estimatedUsd / counts.accepted : null };
}
