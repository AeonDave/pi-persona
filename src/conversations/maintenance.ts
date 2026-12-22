import { constants } from "node:fs";
import { lstat, open, readdir, realpath, rm, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { CHILD_PROMPT_PREFIX } from "../engine/child.ts";
import { processState } from "../io/process-state.ts";
import { nativeSessionStorage, regularPath } from "../io/session-storage.ts";
import { CONVERSATION_RETENTION_MS, ConversationStore, lockState, retainsCheckout, transcriptKey } from "./store.ts";

type Session = { getSessionFile(): string | undefined; getSessionId(): string; getEntries(): readonly unknown[] };
const DAY_MS = 24 * 60 * 60 * 1000;
const OWNER = /^[a-f0-9]{64}$/;
const ID = "[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}";
/** Everything but transcripts that Persona writes in an owner directory, crash debris included. */
const OWNED = new RegExp(`^(?:run-ordinal|admission\\.lock|(?:${ID}|admission)\\.lock\\.${ID}\\.tmp|run-ordinal-${ID}\\.tmp|(?:run-ordinal|(?:${ID}|admission)\\.reclaim)\\.claim-\\d+-${ID})$`, "i");

/** Discovery is a hint only: the store derives the owner directory and verifies the native
 * header again before cleanup. Never open a peer session via Pi (it can repair the file). */
async function sessionHeader(file: string): Promise<{ id: string; cwd?: unknown } | undefined> {
	const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
	try {
		const stat = await handle.stat();
		if (!stat.isFile() || stat.nlink !== 1) return;
		const { buffer, bytesRead } = await handle.read(Buffer.allocUnsafe(64 * 1024));
		const line = buffer.toString("utf8", 0, buffer.subarray(0, bytesRead).lastIndexOf(10) + 1).split("\n").find(text => text.trim());
		if (!line) return;
		const header = JSON.parse(line);
		return header?.type === "session" && typeof header.id === "string" ? header : undefined;
	} catch (error) {
		if (error instanceof SyntaxError) return; // not a session
		throw error;
	} finally { await handle.close(); }
}

/** Pi's session picker unlinks the parent and announces nothing. The directory name is a
 * hash, so prove the absence from the other side: read every file that could be a parent,
 * and give up on this workspace if one cannot be identified. After seven quiet days the
 * conversations could not be resumed even if their parent were restored. */
async function sweepOrphans(dir: string, signal: AbortSignal): Promise<void> {
	const workers = join(dir, "persona-workers");
	const orphans = new Set((await readdir(workers, { withFileTypes: true })).filter(e => e.isDirectory() && OWNER.test(e.name)).map(e => e.name));
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		if (!orphans.size || signal.aborted) return;
		if (entry.isDirectory()) continue;
		const file = join(dir, entry.name);
		const header = await sessionHeader(file);
		if (header) orphans.delete(nativeSessionStorage(file, header.id)!.owner);
		else if (entry.name.endsWith(".jsonl")) return;
	}
	const cutoff = Date.now() - CONVERSATION_RETENTION_MS;
	for (const name of orphans) {
		if (signal.aborted) return;
		try { await removeOrphan(join(workers, name), cutoff); }
		catch { /* In use, or changed under this pass. Check again on the next one. */ }
	}
}

async function removeOrphan(owner: string, cutoff: number): Promise<void> {
	if ((await lstat(owner)).mtimeMs >= cutoff) return;
	const files = (await readdir(owner)).map(name => join(owner, name));
	for (const file of files) {
		const info = await lstat(file);
		if (!(transcriptKey(basename(file)) || OWNED.test(basename(file))) || !info.isFile() || info.nlink !== 1 || info.mtimeMs >= cutoff
			|| (file.endsWith(".lock") && lockState(file) !== "stale")) return;
	}
	let recoverable = false;
	for (const file of files) {
		// The worker's own header names its checkout. It is evidence to keep, never a path to delete.
		const cwd = file.endsWith(".jsonl") ? (await sessionHeader(file))?.cwd : undefined;
		if (typeof cwd === "string" && basename(cwd).startsWith("pi-persona-wt-") && retainsCheckout(cwd)) recoverable = true;
		else await unlink(file);
	}
	if (!recoverable) await rmdir(owner);
}

/** Exocom scopes nobody joined for a week, and what a killed process leaves behind: a handoff draft nobody opened
 * (valid for two minutes), the prompt of a child whose supervisor is dead, and the empty
 * directory of a removed checkout. */
export async function sweepLeftovers(agentDir: string): Promise<void> {
	const cutoff = Date.now() - DAY_MS;
	const remove = async (dir: string, names: string[]) => {
		for (const name of names) {
			const info = await lstat(join(dir, name));
			if (info.isFile() && info.mtimeMs < cutoff) await unlink(join(dir, name));
		}
	};
	try {
		const persona = join(agentDir, "persona");
		await remove(persona, (await readdir(persona)).filter(name => /^handoff-[a-f0-9]{64}\.json$/.test(name)));
	} catch { /* No Persona data yet, or a draft just claimed. */ }
	try {
		const scopes = join(agentDir, "persona", "exocom");
		for (const name of await readdir(scopes)) {
			if (!/^[a-f0-9]{24}$/.test(name)) continue;
			const scope = join(scopes, name);
			try {
				// A joined Pi refreshes its registry entry every 30 seconds, and nothing in a scope outlives a day.
				const paths = [scope, ...(await readdir(scope, { recursive: true })).map(path => join(scope, path))];
				const times = await Promise.all(paths.map(async path => (await lstat(path)).mtimeMs));
				if (Math.max(...times) < Date.now() - CONVERSATION_RETENTION_MS) await rm(scope, { recursive: true });
			} catch { /* A Pi just joined or left. */ }
		}
	} catch { /* Exocom was never used. */ }
	try {
		for (const entry of await readdir(tmpdir(), { withFileTypes: true })) {
			if (!entry.isDirectory()) continue;
			const dir = join(tmpdir(), entry.name);
			try {
				if (entry.name.startsWith("pi-persona-wt-")) {
					// Windows can keep the directory of a removed checkout. rmdir refuses one with any content.
					if ((await lstat(dir)).mtimeMs < cutoff) await rmdir(dir);
					continue;
				}
				const pid = entry.name.startsWith(CHILD_PROMPT_PREFIX) ? /^(\d+)-[A-Za-z0-9]{6}$/.exec(entry.name.slice(CHILD_PROMPT_PREFIX.length))?.[1] : undefined;
				if (!pid || processState(Number(pid)) !== "dead") continue;
				const names = await readdir(dir);
				if (names.some(name => name !== "prompt.md")) continue;
				await remove(dir, names);
				await rmdir(dir);
			} catch { /* Still in use, another user's, or already gone. */ }
		}
	} catch { /* Unreadable temporary directory. */ }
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
			if (!regularPath(workers) || !(await readdir(workers, { withFileTypes: true })).some(e => e.isDirectory() && OWNER.test(e.name))) continue;
			for (const entry of await readdir(dir, { withFileTypes: true })) {
				if (signal.aborted) return;
				if (!entry.isFile() || !entry.name.endsWith(".jsonl")) continue;
				const file = join(dir, entry.name);
				if (file === active) continue;
				try {
					// Pi's native <timestamp>_<sessionId>.jsonl avoids opening every parent on
					// every activation. Nonstandard names need a bounded header read instead.
					const id = /^\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z_(.+)\.jsonl$/.exec(entry.name)?.[1] ?? (await sessionHeader(file))?.id;
					if (id && !signal.aborted) await clean(file, id);
				} catch { /* One unsafe or unreadable owner cannot block the rest. */ }
			}
			await sweepOrphans(dir, signal);
		} catch { /* Missing worker directory or inaccessible workspace. */ }
	}
}

/** Owned by one supervisor activation. No model wake, background service or startup wait. */
export function startConversationMaintenance(agentDir: string, manager: Session): () => ReadonlySet<Promise<void>> {
	const controller = new AbortController();
	const running = new Set<Promise<void>>();
	const sweep = () => {
		if (running.size || controller.signal.aborted) return;
		const job = sweepConversations(agentDir, manager, controller.signal).then(() => controller.signal.aborted ? undefined : sweepLeftovers(agentDir)).finally(() => running.delete(job));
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
