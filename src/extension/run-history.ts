import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { dirname } from "node:path";
import { findStoredRuns, RUNS_ENTRY_CUSTOM_TYPE, type RunsEntry } from "../core/session-runs.ts";
import { fileClaimRefusal, waitForFileClaim } from "../io/file-claim.ts";
import { scanNativeCustomEntries, type NativeCustomEntry, type NativeHistoryCursor } from "../io/native-history.ts";
import { nativeSessionStorage } from "../io/session-storage.ts";

const RUN_HISTORY_TYPES = new Set([RUNS_ENTRY_CUSTOM_TYPE]);

/** Serialize restore acknowledgements and shutdown loss with other live owners of the same file. */
export function withCurrentRunHistory(manager: ExtensionContext["sessionManager"], update: (stored: RunsEntry | undefined) => void): void {
	const sessionId = manager.getSessionId();
	const storage = nativeSessionStorage(manager.getSessionFile(), sessionId);
	if (!storage) {
		update(findStoredRuns(manager.getEntries(), sessionId));
		return;
	}
	let entries: NativeCustomEntry[] = [];
	const collect = (entry: NativeCustomEntry): void => { entries.push(entry); };
	// Read the whole file before taking the claim, so a peer window waits only for the tail read.
	let cursor: NativeHistoryCursor | undefined;
	try { cursor = scanNativeCustomEntries(storage.file, sessionId, RUN_HISTORY_TYPES, collect); }
	catch { entries = []; } // a peer's append in flight: read it whole under the claim instead
	// Windows closed together reach this claim together and can refuse each other for several rounds.
	const claim = `restore-${storage.owner}`;
	const release = waitForFileClaim(dirname(storage.file), claim, 1000);
	if (!release) throw fileClaimRefusal("Another activation is updating the owning session's run history", dirname(storage.file), claim);
	try {
		try { cursor = scanNativeCustomEntries(storage.file, sessionId, RUN_HISTORY_TYPES, collect, cursor); }
		catch (error) {
			if (!cursor) throw error;
			// The file was replaced after the pre-read: read the new one whole, as without a pre-read.
			entries = [];
			cursor = scanNativeCustomEntries(storage.file, sessionId, RUN_HISTORY_TYPES, collect);
		}
		update(findStoredRuns(cursor ? entries : manager.getEntries(), sessionId));
	} finally { release(); }
}
