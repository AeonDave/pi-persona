/** One bounded, fenced read of a session-owned process log; never adds a wake. */
import { compactLog } from "../core/progress.ts";
import { neutralizeMonitorUnicode } from "../core/monitor-output.ts";
import { appendBoundedLine, appendTail, MONITOR_LINGERING_NOTE, MONITOR_MAX_DIAGNOSTIC_CHARS } from "../core/monitor.ts";
import { fenceUntrusted, stripTerminalControls } from "../core/fence.ts";
import { compactInlineText } from "../ui/presentation.ts";
import { MONITOR_LOG_MAX_STREAM_CHARS, type MonitorLogRecord } from "./archive.ts";

const PREVIEW_LIMIT = 4_000;
const DISPLAY_OMISSION = "…[display truncated; use result with full=true for the retained capture]\n";
const PREVIEW_GAP = "…[retained output omitted]\n";

// Line forms, not keywords. These prioritize display only; process status comes from the record.
const DIAGNOSTIC_LINES = [
	/^(?:[A-Za-z]:)?[\w./\\@+~-]+(?::\d+(?::\d+)?|\(\d+(?:,\d+)?\))(?::[ \t]*| - )(?:fatal )?error(?: [A-Z]+\d+)?:[ \t]*\S/,
	/^error\[E\d{4}\]:[ \t]*\S/,
	/^(?:FAILED \S+?::\S|E {3,}(?:assert\b|[\w.]*(?:Error|Exception):|Failed:))/,
	/^[ \t]*not ok (?:\d+(?:[ \t]|$)|- \S)/,
	/^[ \t]*--- FAIL: \S+ \(\d+(?:\.\d+)?s\)$/,
];

/** Project an already bounded stream. Never infer a full line from a possible capture cut. */
function previewStream(safe: string, raw: string, partialStart: boolean): string {
	// CRLF is a line ending; don't infer exact repeats from text made equal by sanitization.
	const foldRepeats = safe === raw || safe === raw.replace(/\r\n/g, "\n");
	const input = safe.split("\n");
	const lines: string[] = [];
	const first = partialStart ? 1 : 0;
	let diagnostic = -1;
	for (let i = 0; i < input.length;) {
		const line = input[i]!;
		if (diagnostic < 0 && i >= first && DIAGNOSTIC_LINES.some((pattern) => pattern.test(line))) diagnostic = lines.length;
		let next = i + 1;
		// Don't fold repeated structured rows, indented source, or punctuation-only separators.
		if (foldRepeats && i >= first && /^[\p{L}\p{N}][^{}[\]();"]*$/u.test(line)) {
			while (next < input.length - 1 && input[next] === line) next++;
		}
		const omitted = next - i - 1;
		if (omitted >= 2) {
			const marker = `…[${omitted} identical lines omitted]`;
			if (omitted * (line.length + 1) >= marker.length + 1 + 16) {
				lines.push(line, marker);
				i = next;
				continue;
			}
		}
		while (i < next) lines.push(input[i++]!);
	}

	const display = lines.join("\n");
	const anchor = diagnostic < 0 ? -1 : lines.slice(0, diagnostic).reduce((n, line) => n + line.length + 1, 0);
	const suffix = (start: number) => display.slice(start).replace(/^[\udc00-\udfff]/, "");
	const originalStart = safe.length - PREVIEW_LIMIT;
	if (originalStart > 0 && display === safe && (anchor < 0 || anchor >= originalStart)) return DISPLAY_OMISSION + suffix(originalStart);

	// Charge the fence's two-character quote prefix per line as well as inserted notices.
	const quotedSize = (text: string) => text.length + 2 * text.split("\n").length;
	const tailStart = (budget: number) => {
		let i = display.length;
		for (let left = budget; i > 0;) {
			left -= display[i - 1] === "\n" ? 3 : 1;
			if (left < 0) break;
			i--;
		}
		return i;
	};
	const budget = PREVIEW_LIMIT - quotedSize(DISPLAY_OMISSION);
	const start = tailStart(budget);
	if (anchor < 0 || anchor >= start) return DISPLAY_OMISSION + suffix(start);

	const previous = diagnostic > first && lines[diagnostic - 1]!.length <= 200 ? diagnostic - 1 : diagnostic;
	let context = lines.slice(previous, diagnostic + 1).join("\n");
	for (const line of lines.slice(diagnostic + 1, diagnostic + 4)) {
		if (context.length + line.length + 1 > 960) break;
		context += `\n${line}`;
	}
	const excerpt = (previous > 0 ? PREVIEW_GAP : "") + context.slice(0, 960).replace(/[\ud800-\udbff]$/, "") + "\n" + PREVIEW_GAP;
	const cut = tailStart(budget - quotedSize(excerpt));
	const newline = display.indexOf("\n", cut);
	const tail = newline >= cut && newline < cut + 120 && newline < display.length - 1 && display[cut - 1] !== "\n" ? newline + 1 : cut;
	return DISPLAY_OMISSION + excerpt + suffix(tail);
}

/** Remove only the complete diagnostic block generated from the same raw streams.
 * Ambiguous/partial diagnostics remain intact, including old or truncated records. */
function semanticText(record: MonitorLogRecord): string {
	const prefixes = { exit: /^process exited /, error: /^(monitor|script) process error: /, timeout: /^(monitor|script) timed out after \d+ms\n/ };
	if (!(record.outcome === "exit" || record.outcome === "error" || record.outcome === "timeout") || !prefixes[record.outcome].test(record.text)) return record.text;
	const diagnosticTail = (text: string) => appendTail("", text, MONITOR_MAX_DIAGNOSTIC_CHARS);
	const partial = record.entry.mode === "output" ? record.stdout.slice(record.stdout.lastIndexOf("\n") + 1) : "";
	const parts = [
		record.entry.mode === "exit" && record.stdout && `stdout:\n${diagnosticTail(record.stdout)}`,
		partial && `partial stdout (unterminated):\n${appendBoundedLine("", partial)}`,
		record.stderr && `stderr:\n${diagnosticTail(record.stderr)}`,
	].filter(Boolean);
	if (!parts.length) return record.text;
	const diagnostics = `\n${parts.join("\n")}`;
	const note = `\n${MONITOR_LINGERING_NOTE}`;
	const suffix = record.text.endsWith(diagnostics) ? "" : note;
	if (!record.text.endsWith(diagnostics + suffix)) return record.text;
	return record.text.slice(0, -(diagnostics.length + suffix.length)) + (partial ? "\npartial stdout (unterminated)" : "") + suffix;
}

export function renderProcessLog(record: MonitorLogRecord, full = false): string {
	const limit = full ? 16_384 : PREVIEW_LIMIT;
	const tail = (text: string, stream = false) => {
		const safe = neutralizeMonitorUnicode(stripTerminalControls(text));
		if (!safe) return "(no output)";
		if (!full && stream && safe.length > PREVIEW_LIMIT) {
			const partial = record.truncated && text.length === MONITOR_LOG_MAX_STREAM_CHARS;
			const compact = compactLog(text);
			const short = compact === text ? safe : neutralizeMonitorUnicode(stripTerminalControls(compact));
			return previewStream(short, compact, partial);
		}
		return safe.length > limit ? DISPLAY_OMISSION + safe.slice(-limit) : safe;
	};
	return [
		`${compactInlineText(record.entry.id)} (${compactInlineText(record.entry.label)}) — ${record.outcome}`,
		...(record.truncated ? ["Log capture is bounded; older output was truncated."] : []),
		...(record.storageWarning ? [compactInlineText(record.storageWarning, { maxChars: 400 })] : []),
		fenceUntrusted(`${tail(semanticText(record))}\nstdout:\n${tail(record.stdout, true)}\nstderr:\n${tail(record.stderr, true)}`),
	].join("\n");
}
