import { stripTerminalControls } from "./fence.ts";

/** Preserve the exact reviewed text, including line endings. Reject anything we cannot
 * faithfully encode or display, instead of changing the contents of an approval. */
function textIssue(value: unknown, label: string, maxKiB: number): string | undefined {
	if (typeof value !== "string") return `The ${label} must be text.`;
	if (Buffer.byteLength(value) > maxKiB * 1024) return `The ${label} exceeds ${maxKiB} KiB.`;
	if (!value.trim()) return `The ${label} is empty.`;
	if (Buffer.from(value).toString("utf8") !== value) return `The ${label} contains invalid UTF-8 text.`;
	if (stripTerminalControls(value) !== value.replace(/\r\n/g, "\n")) return `The ${label} contains terminal controls that cannot be displayed faithfully.`;
	return undefined;
}

export function approvedPlanIssue(text: string, inheritedNotes?: string): string | undefined {
	const issue = textIssue(text, "approved plan", 128);
	if (issue || inheritedNotes === undefined) return issue;
	const notesIssue = textIssue(inheritedNotes, "inherited checkpoint notes", 128);
	if (notesIssue) return notesIssue;
	if (Buffer.byteLength(text) + Buffer.byteLength(inheritedNotes) > 128 * 1024) return "The approved plan and its inherited checkpoint notes exceed 128 KiB.";
	return undefined;
}
export function operatorNoteIssue(note: unknown): string | undefined { return textIssue(note, "operator note", 4); }

export function formatOperatorNote(note: string): string { return `Operator note:\n${note}`; }
