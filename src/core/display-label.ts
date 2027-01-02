import { stripTerminalControls } from "./fence.ts";

/**
 * Make an untrusted name safe where pi-persona needs an identifier-like label.
 *
 * Routing and attribution labels are metadata, not instructions: keep them to one
 * bounded line and reduce punctuation/whitespace to identifier-like separators before
 * interpolating them outside an untrusted-output fence. Human-facing persona status uses
 * `sanitizeStatusLabel` below so safe presentation such as emoji is not discarded.
 */
export const MAX_DISPLAY_LABEL_CHARS = 80;

const unsafeLabelCharacters = /[^\p{L}\p{N}._@+#-]+/gu;
const edgeSeparators = /^[-._@+#]+|[-._@+#]+$/g;

export function sanitizeDisplayLabel(value: string, fallback = "agent", maxChars = MAX_DISPLAY_LABEL_CHARS): string {
	const limit = Number.isFinite(maxChars) ? Math.max(1, Math.floor(maxChars)) : MAX_DISPLAY_LABEL_CHARS;
	const normalize = (input: string): string =>
		input
			.normalize("NFKC")
			.replace(unsafeLabelCharacters, "-")
			.replace(/-{2,}/g, "-")
			.replace(edgeSeparators, "")
			.slice(0, limit);
	const safe = normalize(value);
	if (safe) return safe;
	return normalize(fallback) || "agent";
}

/** At most `units` UTF-16 code units of `text`, never ending inside a surrogate pair. */
export function clipCodeUnits(text: string, units: number): string {
	if (text.length <= units) return text;
	const last = text.charCodeAt(units - 1);
	return text.slice(0, last >= 0xd800 && last <= 0xdbff ? units - 1 : units);
}

/**
 * Sanitize a human-facing persona label without reducing it to a protocol identifier.
 * Emoji, spaces, and ordinary punctuation are presentation, not control syntax; preserve
 * them after removing terminal sequences and folding the value to one bounded line.
 */
export function sanitizeStatusLabel(value: string, fallback = "agent", maxChars = MAX_DISPLAY_LABEL_CHARS): string {
	const limit = Number.isFinite(maxChars) ? Math.max(1, Math.floor(maxChars)) : MAX_DISPLAY_LABEL_CHARS;
	const normalize = (input: string): string => stripTerminalControls(input).normalize("NFKC").replace(/\s+/gu, " ").trim();
	const readable = normalize(value) || normalize(fallback) || "agent";
	if (readable.length <= limit) return readable;
	return `${clipCodeUnits(readable, limit - 1)}…`;
}

export function sanitizePeerField(value: string, max: number): string {
	return value
		.normalize("NFKC")
		.replace(/[^A-Za-z0-9._/@:+#-]+/g, "-")
		.replace(/-{2,}/g, "-")
		.replace(/^[-._/@:+#]+|[-._/@:+#]+$/g, "")
		.slice(0, max);
}

export function sanitizeLabel(s: string): string {
	return sanitizePeerField(s, 80) || "peer";
}

/** Short model name for display: drop provider + `claude-`; model ids remain opaque. */
export function shortModel(ref: string | undefined): string {
	if (!ref) return "";
	const base = ref.split("/").pop() ?? ref;
	return base.replace(/^claude-/, "");
}
