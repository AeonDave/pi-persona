import assert from "node:assert/strict";
import { test } from "node:test";
import { waitForFlowTool } from "../../../src/flow/pending-tool.ts";

test("the pending tool deadline ends only that call, leaving the connection usable", async (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	let connect!: () => void;
	const ready = new Promise<void>((resolve) => { connect = resolve; });
	const signal = new AbortController().signal;
	const wait = waitForFlowTool(ready, signal);
	t.mock.timers.tick(60_000);
	assert.match(String(await wait), /still connecting/);
	connect();
	assert.equal(await waitForFlowTool(ready, signal), undefined);
});

test("stopping one flow releases its wait without stopping another waiter", async () => {
	const stop = new AbortController();
	let connect!: () => void;
	const ready = new Promise<void>((resolve) => { connect = resolve; });
	const first = waitForFlowTool(ready, stop.signal);
	const second = waitForFlowTool(ready, new AbortController().signal);
	stop.abort();
	await assert.rejects(first, { name: "AbortError" });
	connect();
	assert.equal(await second, undefined);
});
