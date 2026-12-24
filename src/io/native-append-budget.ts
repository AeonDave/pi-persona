import { dirname } from "node:path";
import { fileClaimRefusal, waitForFileClaim } from "./file-claim.ts";
import { scanNativeCustomEntries, type NativeHistoryCursor } from "./native-history.ts";
import { nativeSessionStorage, regularPath } from "./session-storage.ts";

export type NativeAppendBudgetOptions = { customType: string; rolling: true } | {
	customType: string;
	maxEntries: number;
	maxBytes: number;
	cost(data: unknown): number;
};

/** Validate and serialize appends across Pi supervisors. Only fixed-size archives
 * charge lifetime totals; a rolling archive needs the same owner and tail checks. */
export class NativeAppendBudget {
	private readonly sessionFile: string;
	private readonly sessionId: string;
	private readonly options: NativeAppendBudgetOptions;
	private readonly types: ReadonlySet<string>;
	private cursor: NativeHistoryCursor | undefined;
	private count = 0;
	private bytes = 0;
	/** Set by a timed-out claim: a leftover marker must not cost every later append the long wait. */
	private refused = false;

	constructor(sessionFile: string, sessionId: string, options: NativeAppendBudgetOptions) {
		this.sessionFile = sessionFile;
		this.sessionId = sessionId;
		this.options = options;
		this.types = new Set("rolling" in options ? [] : [options.customType]);
	}

	/** Account for every entry between the saved cursor and the file's current end. */
	private readThroughEnd(file: string): void {
		let count = this.count;
		let bytes = this.bytes;
		const cursor = scanNativeCustomEntries(file, this.sessionId, this.types, ({ data }) => {
			if ("rolling" in this.options) return;
			const size = this.options.cost(data);
			if (!Number.isSafeInteger(size) || size < 0) throw new Error("Native archive entry size is unavailable");
			count++;
			bytes = Math.min(this.options.maxBytes + 1, bytes + size);
		}, this.cursor);
		this.cursor = cursor;
		this.count = count;
		this.bytes = bytes;
	}

	/** False means the transaction did not append because the owning file's quota was reached. */
	append(cost: number, write: () => void): boolean {
		const storage = nativeSessionStorage(this.sessionFile, this.sessionId);
		if (!storage || !regularPath(dirname(storage.file))) throw new Error("Native archive storage directory is unsafe");
		// An activation's first read covers the whole file. Do it before taking the claim, so a
		// peer window waits only for the tail read.
		if (!this.cursor) {
			try { this.readThroughEnd(storage.file); }
			catch { /* a peer's append in flight: read it whole under the claim instead */ }
		}
		// Windows closed together archive their stopped runs together and can refuse each other for several rounds.
		const claim = `archive-${storage.owner}-${this.options.customType}`;
		const release = waitForFileClaim(dirname(storage.file), claim, this.refused ? 50 : 1000);
		if (!release) {
			this.refused = true;
			throw fileClaimRefusal("This session is appending another archive entry", dirname(storage.file), claim);
		}
		this.refused = false;
		try {
			this.readThroughEnd(storage.file);
			const { count, bytes } = this;
			if (!("rolling" in this.options) && (count >= this.options.maxEntries || bytes + cost > this.options.maxBytes)) return false;
			// Publish the cursor only through pre-append EOF. A callback that throws after
			// writing is accounted for from the physical record on the next transaction.
			write();
			return true;
		} finally { release(); }
	}
}
