/** One bounded, fenced read of a session-owned process log; never adds a wake. */
import { neutralizeMonitorUnicode } from "../core/monitor-output.ts";
import { appendBoundedLine, appendTail, MONITOR_LINGERING_NOTE, MONITOR_MAX_DIAGNOSTIC_CHARS } from "../core/monitor.ts";
import { fenceUntrusted, stripTerminalControls } from "../core/fence.ts";
import { compactInlineText } from "../ui/presentation.ts";
import type { MonitorLogRecord } from "./archive.ts";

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
	const limit = full ? 16_384 : 4_000;
	const tail = (text: string) => {
		const safe = neutralizeMonitorUnicode(stripTerminalControls(text));
		return safe.length > limit ? `…[display truncated; use result with full=true for the retained capture]\n${safe.slice(-limit)}` : safe || "(no output)";
	};
	return [
		`${compactInlineText(record.entry.id)} (${compactInlineText(record.entry.label)}) — ${record.outcome}`,
		...(record.truncated ? ["Log capture is bounded; older output was truncated."] : []),
		...(record.storageWarning ? [compactInlineText(record.storageWarning, { maxChars: 400 })] : []),
		fenceUntrusted(`${tail(semanticText(record))}\nstdout:\n${tail(record.stdout)}\nstderr:\n${tail(record.stderr)}`),
	].join("\n");
}
