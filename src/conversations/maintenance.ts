import { constants } from "node:fs";
import { open, readdir, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { regularPath } from "../io/session-storage.ts";
import { ConversationStore } from "./store.ts";

type Session = { getSessionFile(): string | undefined; getSessionId(): string; getEntries(): readonly unknown[] };
const DAY_MS = 24 * 60 * 60 * 1000;

/** Discovery is a hint only: the store derives the owner directory and verifies the native
 * header again before cleanup. Never open a peer session via Pi (it can repair the file). */
async function sessionId(file: string): Promise<string | undefined> {
	const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
	try {
		const stat = await handle.stat();
		if (!stat.isFile() || stat.nlink !== 1) return;
		const { buffer, bytesRead } = await handle.read(Buffer.allocUnsafe(64 * 1024));
		const end = buffer.subarray(0, bytesRead).indexOf(10);
		if (end < 0) return;
		const header = JSON.parse(buffer.toString("utf8", 0, end));
		return header?.type === "session" && typeof header.id === "string" ? header.id : undefined;
	} finally { await handle.close(); }
}

/** Current session first, then its siblings and Pi's other workspace directories in this
 * profile. No recursion through projects, no paths from transcript contents. */
export async function sweepConversations(agentDir: string, current?: Session, signal = new AbortController().signal): Promise<void> {
	if (signal.aborted) return;
	const directories = new Set<string>();
	let active: string | undefined;
	const clean = async (file: string, id: string, manager?: Session) => {
		const store = new ConversationStore({ sessionFile: file, sessionId: id, entries: () => manager?.getEntries() ?? [],
			append: () => { throw new Error("Maintenance cannot write to a supervisor session"); } });
		await store.sweep(signal, !!manager);
	};
	try {
		const file = current?.getSessionFile();
		if (file && current) {
			directories.add(await realpath(dirname(file)));
			active = await realpath(file);
			await clean(file, current.getSessionId(), current);
		}
	} catch { /* New, unavailable or changing session. Still check independent owners. */ }
	if (signal.aborted) return;
	try {
		const root = await realpath(join(agentDir, "sessions"));
		for (const entry of await readdir(root, { withFileTypes: true })) {
			if (entry.isDirectory()) directories.add(join(root, entry.name));
		}
	} catch { /* The active session may be in a custom directory instead. */ }
	for (const dir of directories) {
		if (signal.aborted) break;
		try {
			const workers = join(dir, "persona-workers");
			if (!regularPath(workers) || !(await readdir(workers, { withFileTypes: true })).some(e => e.isDirectory() && /^[a-f0-9]{64}$/.test(e.name))) continue;
			for (const entry of await readdir(dir, { withFileTypes: true })) {
				if (signal.aborted) return;
				if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
				const file = join(dir, entry.name);
				if (file === active) continue;
				try {
					// Pi's native <timestamp>_<sessionId>.jsonl avoids opening every parent on
					// every activation. Nonstandard names need a bounded header read instead.
					const id = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z_(.+)\.jsonl$/.exec(entry.name)?.[1] ?? await sessionId(file);
					if (id && !signal.aborted) await clean(file, id);
				} catch { /* One unsafe or unreadable owner cannot block the rest. */ }
			}
		} catch { /* Missing worker directory or inaccessible workspace. */ }
	}
}

/** Owned by one supervisor activation. No model wake, background service or startup wait. */
export function startConversationMaintenance(agentDir: string, manager: Session): () => ReadonlySet<Promise<void>> {
	const controller = new AbortController();
	const running = new Set<Promise<void>>();
	const sweep = () => {
		if (running.size || controller.signal.aborted) return;
		const job = sweepConversations(agentDir, manager, controller.signal).finally(() => running.delete(job));
		running.add(job);
	};
	sweep();
	const timer = setInterval(sweep, DAY_MS);
	timer.unref();
	return () => {
		clearInterval(timer);
		controller.abort();
		return running;
	};
}
