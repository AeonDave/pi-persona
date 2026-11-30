interface NativeReadPage {
	text: string;
	visible: string;
	moreLines: number;
}

/** Only the final policy-filtered native result may contribute text. Pi describes automatic
 * truncation in details and displays the selected complete lines followed by a paging notice. */
export function readPage(result: unknown, remainingBytes: number, offset: number, limit?: number): NativeReadPage | undefined {
	if (!result || typeof result !== "object" || !("content" in result) || !Array.isArray(result.content)
		|| result.content.length !== 1 || !("structuredContent" in result)) return;
	const [block] = result.content as unknown[];
	if (!block || typeof block !== "object" || !("type" in block) || block.type !== "text"
		|| !("text" in block) || typeof block.text !== "string" || result.structuredContent !== block.text
		|| block.text.includes("\uFFFD") || block.text.includes("\0")) return;
	const visible = block.text;
	const details = "details" in result ? result.details : undefined;
	if (details === undefined) {
		// A user-limited read has no truncation details. Pi appends this notice only
		// after returning all the requested lines. Check both the count and next offset.
		if (limit !== undefined) {
			const notice = /\n\n\[([1-9]\d*) more lines in file\. Use offset=(\d+) to continue\.\]$/.exec(visible);
			if (notice && Number(notice[2]) === offset + limit) {
				const content = visible.slice(0, notice.index);
				if (content.split("\n").length === limit && Buffer.byteLength(content) + 1 <= remainingBytes) {
					return { text: content + "\n", visible, moreLines: limit };
				}
			}
			if (visible.split("\n").length > limit) return;
		}
		if (Buffer.byteLength(visible) === remainingBytes) return { text: visible, visible, moreLines: 0 };
		return;
	}
	if (!details || typeof details !== "object" || !("truncation" in details)) return;
	const page = details.truncation;
	if (!page || typeof page !== "object" || !("truncated" in page) || page.truncated !== true
		|| !("firstLineExceedsLimit" in page) || page.firstLineExceedsLimit !== false
		|| !("totalBytes" in page) || typeof page.totalBytes !== "number" || page.totalBytes > remainingBytes
		|| (limit === undefined && page.totalBytes !== remainingBytes)
		|| !("content" in page) || typeof page.content !== "string"
		|| !("outputLines" in page) || page.outputLines !== page.content.split("\n").length
		|| !visible.startsWith(page.content + "\n\n[")) return;
	// Offsets skip the line separator between pages, including the LF of a CRLF pair.
	const text = page.content + "\n";
	if (Buffer.byteLength(text) > remainingBytes) return;
	return { text, visible, moreLines: page.outputLines };
}
