import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { withCurrentRunHistory } from "../../../src/extension/run-history.ts";
import { nativeRunOrdinals } from "../../../src/extension/run-ordinals.ts";
import { NativeAppendBudget } from "../../../src/io/native-append-budget.ts";
import { nativeSessionStorage } from "../../../src/io/session-storage.ts";

const SESSION_ID = "claim-owner";

function sessionFixture() {
	const dir = realpathSync.native(mkdtempSync(join(tmpdir(), "persona-file-claim-")));
	const file = join(dir, "session.jsonl");
	writeFileSync(file, JSON.stringify({ type: "session", id: SESSION_ID }) + "\n");
	const { owner, directory } = nativeSessionStorage(file, SESSION_ID)!;
	// A crashed holder whose pid now belongs to a live, unrelated process: the parent runner.
	const plant = (where: string, name: string) => {
		const marker = join(where, `${name}.claim-${process.ppid}-${randomUUID()}`);
		writeFileSync(marker, "");
		return marker;
	};
	return { dir, file, owner, directory, plant, close: () => rmSync(dir, { recursive: true, force: true }) };
}

function assertNamesBlocker(run: () => unknown, marker: string): void {
	assert.throws(run, (error: Error) => error.message.includes(marker) && error.message.includes(`pid ${process.ppid}`));
}

test("a claim held under a live but unrelated pid names its marker and pid in each refusal", () => {
	const s = sessionFixture();
	try {
		const reserve = nativeRunOrdinals(s.file, SESSION_ID)!;
		assert.equal(reserve(1, 1), 1);
		assertNamesBlocker(() => reserve(2, 1), s.plant(s.directory, "run-ordinal"));

		const manager = { getSessionId: () => SESSION_ID, getSessionFile: () => s.file, getEntries: () => [] };
		assertNamesBlocker(() => withCurrentRunHistory(manager as never, () => {}), s.plant(dirname(s.file), `restore-${s.owner}`));

		const budget = new NativeAppendBudget(s.file, SESSION_ID, { customType: "test-entry", maxEntries: 10, maxBytes: 1000, cost: () => 1 });
		assertNamesBlocker(() => budget.append(1, () => {}), s.plant(dirname(s.file), `archive-${s.owner}-test-entry`));
	} finally { s.close(); }
});

test("after one claim timeout an activation's later archive appends stop waiting the long window", () => {
	const s = sessionFixture();
	try {
		s.plant(dirname(s.file), `archive-${s.owner}-test-entry`);
		const budget = new NativeAppendBudget(s.file, SESSION_ID, { customType: "test-entry", maxEntries: 10, maxBytes: 1000, cost: () => 1 });
		const elapsed = () => { const t0 = performance.now(); assert.throws(() => budget.append(1, () => {})); return performance.now() - t0; };
		assert.ok(elapsed() >= 900, "the first append waits out a peer window's transaction");
		// A shutdown archives every stopped run: each later refusal must not cost the long window again.
		for (let i = 0; i < 3; i++) assert.ok(elapsed() < 300, "later appends use the short wait");
	} finally { s.close(); }
});
