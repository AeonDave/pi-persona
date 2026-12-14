/** Defects belong to one critic-loop. Only checked IDs and runtime receipt refs
 * leave the loop as metadata; the critic's descriptions are untrusted prose. */
import { inspectContractData, isContractObject } from "./contract-data.ts";
import { stripTerminalControls } from "./fence.ts";
import type { CriticReview } from "./types.ts";

export const MAX_DEFECT_ROUNDS = 8;
export const MAX_DEFECTS = 8;
export const isDefectId = (id: unknown): id is string => typeof id === "string" && /^D[1-8]$/.test(id);

export interface DefectCheck {
	readonly open: readonly string[];
	/** Only session-entry receipts; never link a new session to memory-only legs. */
	readonly ref?: string;
	readonly draftRef?: string;
}

/** Only complete valid checks become history. An omitted item never counts as a fix. */
export function defectChanges(checks: readonly DefectCheck[]) {
	const seen = new Set<string>();
	return checks.map(({ open }, index) => {
		const previous = checks[index - 1]?.open ?? [];
		const added = open.filter(id => !seen.has(id));
		const fixed = previous.filter(id => !open.includes(id));
		const reopened = open.filter(id => seen.has(id) && !previous.includes(id));
		for (const id of open) seen.add(id);
		return { open, added, fixed, reopened };
	});
}

export type ReviewCounts = ReturnType<typeof reviewCounts>;

/** Shared F9 and telemetry projection. Absence of tracking is not zero defects. */
export function reviewCounts({ status, rounds, checks }: CriticReview) {
	return { status, rounds, ...(checks ? { checks: defectChanges(checks).map(({ open, added, fixed, reopened }) => ({
		open: open.length, added: added.length, fixed: fixed.length, reopened: reopened.length,
	})) } : {}) };
}

interface Finding { id: string; issue: string; state: "open" | "fixed"; evidence: string }

function visibleText(value: unknown, limit: number): value is string {
	return typeof value === "string" && value.length <= limit && !!value.trim() && stripTerminalControls(value) === value;
}

/** The model judges meaning. We check identity, coverage, verdict consistency
 * and that each claimed correction quotes the current draft, not a previous one. */
export class DefectReview {
	private rows: Finding[] = [];
	private lastDraft?: string;
	private readonly history: DefectCheck[] = [];

	get checks(): readonly DefectCheck[] { return Object.freeze([...this.history]); }

	/** Commit the whole round or none of it. Never take refs from the response. */
	observe(report: unknown, draft: string, ref?: string, draftRef?: string): string | undefined {
		if (!isContractObject(report) || inspectContractData(report, 4, 12_000)
			|| typeof report.result !== "string" || !report.result.trim() || !Array.isArray(report.defects)
			|| report.defects.length > MAX_DEFECTS) return "invalid or missing defect report";
		// Compare the text shown by fenceUntrusted (before line quoting), not CRLF
		// or terminal controls the critic never saw. Keep the actual output untouched.
		const visible = stripTerminalControls(draft);
		const next: Finding[] = [];
		for (const row of report.defects) {
			if (!isContractObject(row)) return "invalid defect";
			const { id, issue, state, evidence } = row;
			if (!isDefectId(id) || !visibleText(issue, 200) || !visibleText(evidence, 512)
				|| (state !== "open" && state !== "fixed")) return "invalid defect ID, issue, state or evidence";
			if (next.some(item => item.id === id || item.issue === issue.trim())) return `duplicate defect ID or issue at ${id}`;
			const prior = this.rows.find(item => item.id === id);
			if (prior && prior.issue !== issue.trim()) return `changed identity for ${id}`;
			if (state === "fixed" && (!prior || !visible.includes(evidence))) return `${id} needs a prior issue and an exact quote from this draft`;
			if (state === "fixed" && prior?.state === "open" && this.lastDraft === visible) return `${id} cannot be fixed in an unchanged draft`;
			next.push({ id, issue: issue.trim(), state, evidence });
		}
		const missing = this.rows.find(item => !next.some(row => row.id === item.id));
		if (missing) return `missing recheck for ${missing.id}`;
		const open = next.filter(item => item.state === "open").map(item => item.id).sort();
		if (report.stance === "approve") {
			if (open.length || !visible.trim()) return "approval requires a nonempty draft and no open defects";
		} else if (!open.length || (report.stance !== "reject" && report.stance !== "revise")) {
			return "revision requires an explicit negative stance and an open defect";
		}
		this.lastDraft = visible;
		this.rows = next;
		this.history.push(Object.freeze({ open: Object.freeze(open), ...(ref ? { ref } : {}), ...(draftRef ? { draftRef } : {}) }));
		return undefined;
	}

	/** Recheck every ID, including fixes. Only open issues are sent for repair. */
	checklist(): string {
		return this.rows.map(({ id, issue, state }) => `${id} (${state}): ${issue}`).join("\n");
	}

	openIssues(): string {
		return this.rows.filter(row => row.state === "open")
			.map(({ id, issue, evidence }) => `${id}: ${issue} — ${evidence}`).join("\n");
	}
}
