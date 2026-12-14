/** Real ledger writer for the cross-process race tests. Inputs are data, not JS. */
import { existsSync, openSync, writeFileSync } from "node:fs";
import { commitLedgerEvent } from "../../src/exocom/ledger.ts";

const [ledger, payload] = process.argv.slice(2);
const contended = `${ledger}.contended`;
const result = commitLedgerEvent(ledger, JSON.parse(payload), {
	io: {
		openLock(path, flags, mode) {
			try { return openSync(path, flags, mode); }
			catch (error) {
				if (error.code === "EEXIST") writeFileSync(contended, "seen");
				throw error;
			}
		},
	},
	// Either writer can win. Hold the first real transaction until its peer
	// has attempted the exclusive open, regardless of process startup order.
	prune() {
		const deadline = performance.now() + 5_000;
		const signal = new Int32Array(new SharedArrayBuffer(4));
		while (!existsSync(contended)) {
			if (performance.now() >= deadline) throw new Error("peer did not contend for the ledger lock");
			Atomics.wait(signal, 0, 0, 5);
		}
	},
});
console.log(JSON.stringify(result));
