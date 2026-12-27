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

const isDiagnostic = (line: string) => DIAGNOSTIC_LINES.some((pattern) => pattern.test(line));
const clipLine = (text: string, limit: number) => text.slice(0, limit).replace(/[\ud800-\udbff]$/, "");

/** Project an already bounded stream. Never infer a full line from a possible capture cut. */
function previewStream(safe: string, raw: string, partialStart: boolean, original: string): string {
	// CRLF is a line ending; don't infer exact repeats from text made equal by sanitization.
	const foldRepeats = safe === raw || safe === raw.replace(/\r\n/g, "\n");
	const input = safe.split("\n");
	const lines: string[] = [];
	const first = partialStart ? 1 : 0;
	let diagnostic = -1;
	for (let i = 0; i < input.length;) {
		const line = input[i]!;
		if (diagnostic < 0 && i >= first && isDiagnostic(line)) diagnostic = lines.length;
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
	const lineStart = (index: number) => lines.slice(0, index).reduce((n, line) => n + line.length + 1, 0);
	const anchor = diagnostic < 0 ? -1 : lineStart(diagnostic);
	const suffix = (start: number) => display.slice(start).replace(/^[\udc00-\udfff]/, "");
	const plainStart = safe.length - PREVIEW_LIMIT;
	if (plainStart > 0 && display === safe && (anchor < 0 || anchor >= plainStart)) return DISPLAY_OMISSION + suffix(plainStart);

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

	const tailAfter = (excerpt: string, end: number) => {
		const cut = Math.max(end, tailStart(budget - quotedSize(excerpt)));
		const newline = display.indexOf("\n", cut);
		return newline >= cut && newline < cut + 120 && newline < display.length - 1 && display[cut - 1] !== "\n" ? newline + 1 : cut;
	};
	const contextLimit = 960;
	const firstLine = lines[diagnostic]!;
	const preceding = diagnostic > first ? lines[diagnostic - 1]! : undefined;
	const previous = preceding !== undefined && preceding.length <= 200 && preceding.length + 1 + firstLine.length <= contextLimit ? diagnostic - 1 : diagnostic;
	let context = lines.slice(previous, diagnostic + 1).join("\n");
	for (const line of lines.slice(diagnostic + 1, diagnostic + 4)) {
		if (context.length + line.length + 1 > contextLimit) break;
		context += `\n${line}`;
	}
	const contextStart = lineStart(previous);
	const kept = clipLine(context, contextLimit);
	const excerpt = (previous > 0 ? PREVIEW_GAP : "") + kept + "\n" + PREVIEW_GAP;
	const tail = tailAfter(excerpt, contextStart + kept.length);
	const preview = DISPLAY_OMISSION + excerpt + suffix(tail);

	// Check the pre-compaction tail at real line boundaries; a cut into a line is not evidence.
	const oldStart = original.length - PREVIEW_LIMIT;
	const oldLast = original.slice(oldStart).split("\n").findLast((line, i) => (i > 0 || original[oldStart - 1] === "\n") && isDiagnostic(line));
	if (oldLast === undefined) return preview;
	const last = lines.lastIndexOf(oldLast);
	if (last <= diagnostic) return preview;
	const lastAt = lineStart(last);
	if (lastAt >= tail || lastAt + oldLast.length <= contextStart + kept.length) return preview;

	// Spend the context budget on the two diagnostic rows instead, reserving the final summary row.
	const leadingGap = anchor > 0 ? PREVIEW_GAP : "";
	// Go places the reason beneath the failure heading. Keep a short indented
	// detail when it fits without clipping either diagnostic or the summary.
	const detail = lines[last + 1];
	const withDetail = detail && /^[ \t]+\S/.test(detail) && detail.length <= contextLimit ? `${oldLast}\n${detail}` : oldLast;
	const lastEnd = lastAt + oldLast.length;
	const lastNewline = display[lastEnd] === "\n" ? "\n" : "";
	const afterLast = lastEnd + lastNewline.length;
	const summaryAt = display.trimEnd().lastIndexOf("\n") + 1;
	const reserve = summaryAt < afterLast ? 0 : Math.min(contextLimit, quotedSize(display.slice(summaryAt)));
	const room = budget - quotedSize(leadingGap + "\n" + PREVIEW_GAP + "\n" + PREVIEW_GAP) - reserve;
	// Keep both rows whole if they fit. Otherwise leave the usual first excerpt before clipping the last.
	const firstExcerpt = clipLine(firstLine, Math.max(Math.min(firstLine.length, contextLimit), room - oldLast.length));
	const gap = last === diagnostic + 1 && firstExcerpt === firstLine ? "" : PREVIEW_GAP;
	const lastExcerpt = clipLine(oldLast, room - firstExcerpt.length);
	const evidence = leadingGap + firstExcerpt + "\n" + gap + lastExcerpt;
	const rest = display.slice(lastEnd);
	if (lastExcerpt === oldLast && quotedSize(evidence + rest) <= budget) return DISPLAY_OMISSION + evidence + rest;
	const includeDetail = withDetail !== oldLast && firstExcerpt.length + withDetail.length + 2 <= room;
	const keptLast = includeDetail ? withDetail : lastExcerpt;
	const separated = leadingGap + firstExcerpt + "\n" + gap + keptLast + "\n" + PREVIEW_GAP;
	const resume = includeDetail ? lastAt + withDetail.length + 1 : afterLast;
	return DISPLAY_OMISSION + separated + suffix(tailAfter(separated, resume));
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
			return previewStream(short, compact, partial, safe);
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
