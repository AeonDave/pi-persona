import { createHash } from "node:crypto";
import { constants, lstatSync } from "node:fs";
import { open } from "node:fs/promises";
import { setImmediate } from "node:timers/promises";
import { WorkerChat, type WorkerChatSnapshot } from "../core/worker-chat.ts";
import { regularPath } from "../io/session-storage.ts";

/** Called under the lineage lock with the store-derived pathname and settlement digest.
 * Read exactly the statted size through one descriptor. An append cannot grow the buffer. */
export async function savedWorkerChat(file: string, digest: string, maxBytes: number, signal: AbortSignal): Promise<WorkerChatSnapshot> {
	signal.throwIfAborted();
	if (!regularPath(file)) throw new Error("Unsafe transcript path");
	const named = lstatSync(file);
	if (!named.isFile() || named.nlink !== 1 || named.size < 1 || named.size > maxBytes) throw new Error("Invalid transcript file");
	const descriptor = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
	let bytes: Buffer;
	try {
		const stat = await descriptor.stat();
		if (!regularPath(file) || !stat.isFile() || stat.nlink !== 1 || stat.dev !== named.dev || stat.ino !== named.ino || stat.size !== named.size) throw new Error("Transcript changed");
		bytes = Buffer.allocUnsafe(stat.size);
		let offset = 0;
		while (offset < bytes.length) {
			signal.throwIfAborted();
			const { bytesRead } = await descriptor.read(bytes, offset, Math.min(256 * 1024, bytes.length - offset), offset);
			if (!bytesRead) throw new Error("Incomplete transcript");
			offset += bytesRead;
		}
		const after = await descriptor.stat();
		if (after.nlink !== 1 || after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || createHash("sha256").update(bytes).digest("hex") !== digest) throw new Error("Transcript changed");
	} finally { await descriptor.close(); }

	// The native manager reopens the final entry as its leaf. Index only offsets and
	// parents, including non-message entries, so off-branch payloads never enter the view.
	const entries = new Map<string, { parent: string | null; start: number; end: number }>();
	let leaf: string | null = null, header = false, lines = 0;
	for (let start = 0; start < bytes.length;) {
		if (++lines % 256 === 0) await setImmediate();
		signal.throwIfAborted();
		const newline = bytes.indexOf(10, start);
		const end = newline < 0 ? bytes.length : newline;
		const line = bytes.toString("utf8", start, end).trim();
		if (line) {
			const entry = JSON.parse(line);
			if (!header) {
				if (entry?.type !== "session" || typeof entry.id !== "string") throw new Error("Invalid native session header");
				header = true;
			} else {
				if (!entry || entry.type === "session" || typeof entry.type !== "string" || typeof entry.id !== "string" || !entry.id ||
					entries.has(entry.id) || (entry.parentId !== null && !entries.has(entry.parentId))) throw new Error("Invalid native session branch");
				entries.set(entry.id, { parent: entry.parentId, start, end });
				leaf = entry.id;
			}
		}
		start = end + 1;
	}
	const branch = [];
	while (leaf !== null) {
		const entry = entries.get(leaf)!;
		branch.push(entry);
		leaf = entry.parent;
	}
	const chat = new WorkerChat();
	for (let i = branch.length - 1; i >= 0; i--) {
		if (i % 256 === 0) await setImmediate();
		signal.throwIfAborted();
		const { start, end } = branch[i]!;
		const entry = JSON.parse(bytes.toString("utf8", start, end));
		if (entry.type === "message") chat.observe({ type: "message_end", message: entry.message });
	}
	chat.settle();
	const snapshot = chat.snapshot();
	if (!snapshot.blocks.length) throw new Error("No saved worker messages");
	return snapshot;
}
