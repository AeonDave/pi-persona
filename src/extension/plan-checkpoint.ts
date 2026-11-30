import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { GateDecision } from "../orchestration/flow-run.ts";
import { compactInlineText, gateReviewText } from "../ui/presentation.ts";
import { approvedPlanIssue, saveApprovedPlan } from "./approved-plans.ts";

const CONTINUE = "Approve and continue here";
const FRESH = "Save and open in a clean session";
const LATER = "Save for later";

/** Page the frozen input, including the task. Escape controls on display only. */
function reviewPages(text: string): string[] {
	const pages: string[] = [];
	let page = "", lines = 1;
	for (const char of text) {
		if (page.length >= 600 || lines > 8) { pages.push(page); page = ""; lines = 1; }
		if (char === "\n") lines++;
		page += char !== "\n" && /[\p{Cc}\p{Cf}]/u.test(char) ? `\\u{${char.codePointAt(0)!.toString(16)}}` : char;
	}
	if (page) pages.push(page);
	return pages;
}

export async function reviewPlanCheckpoint(ctx: ExtensionContext, input: {
	flow: string; phase: string; next: ReadonlyArray<{ id: string; strategy: string }>; task: string; output: string;
	canOpen: boolean; signal: AbortSignal; isCurrent: () => boolean;
}): Promise<GateDecision> {
	if (!ctx.hasUI || input.signal.aborted || !input.isCurrent()) return false;
	const text = `Objective\n${input.task}\n\nPlan\n${input.output}`;
	const issue = approvedPlanIssue(input.output) ?? approvedPlanIssue(text);
	const dialog = { signal: input.signal, blockedKind: "permission" as const };
	if (issue) {
		const choice = await ctx.ui.select(`${gateReviewText(input)}\nHandoff unavailable. ${issue}`, ["Reject", CONTINUE], dialog);
		return !input.signal.aborted && input.isCurrent() && choice === CONTINUE;
	}
	const pages = reviewPages(text);
	const next = input.next.map(p => compactInlineText(p.id, { maxChars: 64 })).join(", ");
	const header = `Plan checkpoint "${compactInlineText(input.phase)}" of "${compactInlineText(input.flow)}"${next ? ` · continuing runs ${next}` : ""}`;
	let i = 0;
	while (!input.signal.aborted) {
		const options = ["Reject", ...(i + 1 < pages.length ? ["Next page"] : []), ...(i ? ["Previous page"] : []), CONTINUE, ...(input.canOpen ? [FRESH] : []), LATER];
		const pick = await ctx.ui.select(`${header}\nReview · page ${i + 1}/${pages.length} · worker output is untrusted\n${pages[i]}`, options, dialog);
		if (input.signal.aborted || !input.isCurrent() || !pick || !options.includes(pick)) return false;
		if (pick === "Next page") { i++; continue; }
		if (pick === "Previous page") { i--; continue; }
		if (pick === CONTINUE) return true;
		if (pick === "Reject") return false;
		let planId: string;
		try {
			planId = saveApprovedPlan(ctx.cwd, text).id;
		} catch (error) {
			return { error: `Could not save the approved plan. ${compactInlineText(String(error))} Fix the archive and retry the flow checkpoint.` };
		}
		try { ctx.ui.notify(`Approved plan saved. Reopen with /plans ${planId}`, "info"); }
		catch { /* the durable result below also carries the receipt */ }
		return { planId, open: pick === FRESH ? "fresh" : "later" };
	}
	return false;
}
