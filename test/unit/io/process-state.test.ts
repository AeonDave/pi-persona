import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { test } from "node:test";
import { ownerState, PROCESS_STARTED_AT } from "../../../src/io/process-state.ts";

test("an id in use by a process created after the recorded owner started belongs to another process", async () => {
	const child = spawn(process.execPath, ["-e", "console.log(Math.round(performance.timeOrigin)); process.stdin.resume()"], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
	const startedAt = Number((await once(child.stdout!, "data"))[0]);
	try {
		assert.equal(ownerState(child.pid!, startedAt), "alive", "the owner itself, by the start it records");
		assert.equal(ownerState(child.pid!, startedAt + 60_000), "alive", "a start recorded late, or after a clock change, never evicts a live owner");
		assert.equal(ownerState(child.pid!, startedAt - 60_000), process.platform === "win32" ? "dead" : "alive",
			"Windows gave the id to a newer process; elsewhere the creation time is not certain, so the owner stays protected");
		assert.equal(ownerState(process.pid, PROCESS_STARTED_AT), "alive");
		assert.equal(ownerState(process.pid, PROCESS_STARTED_AT - 60_000), "dead", "this very process can receive the crashed one's id");
	} finally { child.stdin!.end(); await once(child, "exit"); }
	assert.equal(ownerState(child.pid!, startedAt), "dead");
	assert.equal(ownerState(0, startedAt), "unknown");
});
