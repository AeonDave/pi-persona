import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { approvedPlanIssue, formatOperatorNote, operatorNoteIssue } from "../core/plan-approval.ts";
import type { GateDecision } from "../orchestration/flow-run.ts";
import { compactInlineText, gateReviewText } from "../ui/presentation.ts";
import { saveApprovedPlan } from "./approved-plans.ts";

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
	inheritedNotes: string; canOpen: boolean; signal: AbortSignal; isCurrent: () => boolean;
}): Promise<GateDecision> {
	if (!ctx.hasUI || input.signal.aborted || !input.isCurrent()) return false;
	const text = `Objective\n${input.task}\n\nPlan\n${input.output}`;
	const inherited = input.inheritedNotes || undefined;
	const issue = approvedPlanIssue(input.output) ?? approvedPlanIssue(text, inherited);
	const dialog = { signal: input.signal, blockedKind: "permission" as const };
	const planPages = issue ? [`${gateReviewText(input)}\nHandoff unavailable. ${issue}`] : reviewPages(text);
	const frozenPages = [
		...planPages.map(body => ({ source: "worker output is untrusted", body })),
		...(inherited ? reviewPages(inherited).map(body => ({ source: "inherited operator notes", body })) : []),
	];
	let notePages: string[] = [];
	let operatorNote: string | undefined;
	const next = input.next.map(p => compactInlineText(p.id, { maxChars: 64 })).join(", ");
	const header = `Plan checkpoint "${compactInlineText(input.phase)}" of "${compactInlineText(input.flow)}"${next ? ` · continuing runs ${next}` : ""}`;
	let i = 0;
	while (!input.signal.aborted && input.isCurrent()) {
		const pages = frozenPages.length + notePages.length;
		const edit = operatorNote === undefined ? "Add operator note" : "Replace operator note";
		const options = ["Reject", ...(i + 1 < pages ? ["Next page"] : []), ...(i ? ["Previous page"] : []), CONTINUE,
			...(!issue && input.canOpen ? [FRESH] : []), ...(!issue ? [LATER] : []), edit, ...(operatorNote === undefined ? [] : ["Remove operator note"])];
		const page = frozenPages[i] ?? { source: "operator note", body: notePages[i - frozenPages.length] };
		const pick = await ctx.ui.select(`${header}\nReview · page ${i + 1}/${pages} · ${page.source}\n${page.body}`, options, dialog);
		if (input.signal.aborted || !input.isCurrent() || !pick || !options.includes(pick)) return false;
		if (pick === "Next page") { i++; continue; }
		if (pick === "Previous page") { i--; continue; }
		if (pick === edit) {
			const draft = await ctx.ui.input("Operator note for this plan (up to 4 KiB)", "Instructions for implementation", dialog);
			if (input.signal.aborted || !input.isCurrent()) return false;
			if (draft === undefined) continue;
			const problem = operatorNoteIssue(draft);
			if (problem) { ctx.ui.notify(problem, "warning"); continue; }
			operatorNote = draft;
			notePages = reviewPages(formatOperatorNote(draft));
			i = frozenPages.length;
			continue;
		}
		if (pick === "Remove operator note") {
			operatorNote = undefined;
			notePages = [];
			i = Math.min(i, frozenPages.length - 1);
			continue;
		}
		if (pick === CONTINUE) return operatorNote === undefined ? true : { operatorNote };
		if (pick === "Reject") return false;
		let planId: string;
		try {
			planId = saveApprovedPlan(ctx.cwd, text, {
				...(operatorNote !== undefined ? { operatorNote } : {}),
				...(inherited !== undefined ? { inheritedNotes: inherited } : {}),
			}).id;
		} catch (error) {
			return { error: `Could not save the approved plan. ${compactInlineText(String(error))} Fix the archive and retry the flow checkpoint.` };
		}
		try { ctx.ui.notify(`Approved plan saved. Reopen with /plans ${planId}`, "info"); }
		catch { /* the durable result below also carries the receipt */ }
		return { planId, open: pick === FRESH ? "fresh" : "later" };
	}
	return false;
}
