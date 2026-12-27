// Recognize only standalone passing rows from cargo test and node --test (spec).
// Preserve other lines verbatim, including startup, skips, failures and summaries.
function passingRow(line: string): boolean {
	return /^(?:test [\w:.-]+ \.\.\. ok|✔ [^\r\n]+ \(\d+(?:\.\d+)?ms\))\r?$/.test(line);
}

/** For bounded presentation only. Keep both ends of a run and every non-pass line.
 * Never drop the last unterminated line, even if it happens to look complete. */
export function compactLog(text: string): string {
	const progress = foldProgress(text);
	if (!progress.includes(" ... ok") && !progress.includes("✔ ")) return progress;
	const lines = progress.split("\n");
	const out: string[] = [];
	for (let i = 0; i < lines.length;) {
		const start = i;
		while (i < lines.length - 1 && passingRow(lines[i]!)) i++;
		if (i === start) out.push(lines[i++]!);
		else if (i - start < 10) out.push(...lines.slice(start, i));
		else out.push(lines[start]!, `…[${i - start - 2} passing test lines omitted]`, lines[i - 1]!);
	}
	return out.join("\n");
}

function progressFrame(frame: string) {
	// Unknown counters may be numbered diagnostics. Require a known progress label,
	// and reject other changing fields (e.g. per-line sample counts or rates).
	return /^(\(Reading database \.\.\. |(?:Progress|Loading|Downloading|Building|Calc line)[: ]+|i = ) *(\d{1,8})(%\)?| (?:of|\/) +(\d{1,8}))$/i.exec(frame);
}

/** One monotonic CR sequence per line. Preserve optional intro and final text;
 * a non-frame in the middle vetoes folding. Caller must retain the original. */
export function foldProgress(text: string): string {
	if (text.length < 512 || !text.includes("\r")) return text;
	return text.replace(/[^\n]+/g, line => {
		if (line.length < 512 || !line.includes("\r")) return line;
		const frames = line.split("\r");
		const first = progressFrame(frames[0]!) ? 0 : 1;
		let last = frames.length - (frames.at(-1) === "" ? 2 : 1);
		if (!progressFrame(frames[last]!)) last--;
		if (last - first < 4) return line;
		let prefix = "", suffix = "", previous = -1;
		for (let i = first; i <= last; i++) {
			const match = progressFrame(frames[i]!);
			if (!match) return line;
			const current = Number(match[2]);
			if (current <= previous || current > Number(match[4] ?? 100)) return line;
			if (i !== first && (prefix !== match[1] || suffix !== match[3])) return line;
			prefix = match[1]!;
			suffix = match[3]!;
			previous = current;
		}
		return frames.slice(0, first + 1).join("\r") + `\n…[${last - first - 1} progress frames omitted]\n` + frames.slice(last).join("\r");
	});
}
