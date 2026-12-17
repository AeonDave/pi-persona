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

export interface TimedOutcome extends Outcome {
	durationMs: number | null;
}

function measured(value: number | null): value is number {
	return value !== null && Number.isFinite(value) && value >= 0;
}

export function summarize(trials: readonly Outcome[]) {
	const counts = { accepted: 0, rejected: 0, errors: 0 };
	let estimatedUsd: number | null = 0;
	for (const trial of trials) {
		counts[trial.status === "error" ? "errors" : trial.status]++;
		estimatedUsd = estimatedUsd !== null && measured(trial.estimatedUsd) ? estimatedUsd + trial.estimatedUsd : null;
	}
	if (!measured(estimatedUsd)) estimatedUsd = null;
	return { ...counts, estimatedUsd, usdPerCorrectAccepted: estimatedUsd !== null && counts.accepted > 0
		? estimatedUsd / counts.accepted : null };
}

/** Compare only matched accepted trials on speed and cost; errors are not quality outcomes. */
export function compareOutcomes(pairs: readonly { baseline?: TimedOutcome; candidate?: TimedOutcome }[]) {
	function arm(trials: readonly TimedOutcome[]) {
		const summary = { ...summarize(trials), attempted: trials.length };
		const times = trials.map(trial => trial.durationMs);
		if (!times.every(measured)) return { ...summary, totalMs: null, msPerAccepted: null, medianMs: null };
		times.sort((a, b) => a - b);
		const sum = times.reduce((a, b) => a + b, 0);
		const totalMs = measured(sum) ? sum : null;
		const medianMs = times.length ? times[Math.floor((times.length - 1) / 2)]! / 2 + times[Math.floor(times.length / 2)]! / 2 : null;
		const msPerAccepted = totalMs !== null && summary.accepted ? totalMs / summary.accepted : null;
		return { ...summary, totalMs, msPerAccepted, medianMs };
	}
	const paired = { bothAccepted: 0, bothRejected: 0, gains: 0, regressions: 0, errors: 0,
		faster: 0, slower: 0, sameTime: 0, missingTime: 0, cheaper: 0, dearer: 0, sameCost: 0, unknownCost: 0 };
	let unmatched = 0;
	for (const { baseline, candidate } of pairs) {
		if (!baseline || !candidate) { unmatched++; continue; }
		if (baseline.status === "error" || candidate.status === "error") { paired.errors++; continue; }
		if (baseline.status === "rejected" && candidate.status === "rejected") { paired.bothRejected++; continue; }
		if (baseline.status === "rejected") { paired.gains++; continue; }
		if (candidate.status === "rejected") { paired.regressions++; continue; }
		paired.bothAccepted++;
		if (!measured(baseline.durationMs) || !measured(candidate.durationMs)) paired.missingTime++;
		else if (candidate.durationMs < baseline.durationMs) paired.faster++;
		else if (candidate.durationMs > baseline.durationMs) paired.slower++;
		else paired.sameTime++;
		if (!measured(baseline.estimatedUsd) || !measured(candidate.estimatedUsd)) paired.unknownCost++;
		else if (candidate.estimatedUsd < baseline.estimatedUsd) paired.cheaper++;
		else if (candidate.estimatedUsd > baseline.estimatedUsd) paired.dearer++;
		else paired.sameCost++;
	}
	return { baseline: arm(pairs.flatMap(pair => pair.baseline ?? [])), candidate: arm(pairs.flatMap(pair => pair.candidate ?? [])), paired, unmatched };
}
