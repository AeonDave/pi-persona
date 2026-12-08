import assert from "node:assert/strict";
import { test } from "node:test";

import { HostStop, runScript, type HostFunction } from "../../../src/flow/sandbox.ts";

const later = <T>(value: T, ms = 5): Promise<T> => new Promise((resolve) => setTimeout(() => resolve(value), ms));
const worker: HostFunction = async (task) => later({ ok: true, output: `did ${(task as { task: string }).task}` });

test("a script awaits host functions, fans out, loops and returns a JSON value", async () => {
	let live = 0, peak = 0;
	const agent: HostFunction = async (task) => {
		live++; peak = Math.max(peak, live);
		const result = await worker(task);
		live--;
		return result;
	};
	const run = await runScript(`
		const found = await Promise.all(args.areas.map((area) => agent({ task: "scan " + area })));
		const out = [];
		for (const item of found) if (item.ok) out.push((await agent({ task: "check " + item.output })).output);
		return { count: out.length, last: out.at(-1) };
	`, { host: { agent }, args: { areas: ["a", "b", "c"] } });
	assert.deepEqual(run, { ok: true, value: { count: 3, last: "did check did scan c" } });
	assert.equal(peak, 3, "Promise.all starts the workers together");
});

test("a script without a return value yields null, and line numbers match the source", async () => {
	assert.deepEqual(await runScript(`await log("x");`, { host: { log: async () => null } }), { ok: true, value: null });
	const failed = await runScript(`const a = 1;\nconst b = 2;\nthrow new Error("boom at three");`, { host: {} });
	assert.deepEqual(failed, { ok: false, error: "Error: boom at three (line 3)" });
	const syntax = await runScript(`const a = 1;\nconst = 2;`, { host: {} });
	assert.deepEqual(syntax, { ok: false, error: "SyntaxError: variable name expected (line 2)" });
});

test("a host failure is a catchable rejection, and a host stop ends the script whatever it catches", async () => {
	const failing: HostFunction = async () => { throw new Error("worker pool is gone"); };
	assert.deepEqual(
		await runScript(`try { await agent({}); } catch (error) { return error.message; }`, { host: { agent: failing } }),
		{ ok: true, value: "worker pool is gone" },
	);
	const stopping: HostFunction = async () => { throw new HostStop("delegate: agent \"scout\" requires a complete brief"); };
	const stopped = await runScript(`for (;;) { try { await agent({}); } catch {} }`, { host: { agent: stopping } });
	assert.deepEqual(stopped, { ok: false, error: "delegate: agent \"scout\" requires a complete brief" });
});

test("computation without an await is interrupted, before and after a host call", async () => {
	const limits = { sliceMs: 100 };
	const started = performance.now();
	const first = await runScript(`while (true) {}`, { host: {}, limits });
	assert.equal(first.ok, false);
	assert.match(first.ok ? "" : first.error, /100 ms without awaiting/);
	assert.ok(performance.now() - started < 2_000);
	const second = await runScript(`await agent({ task: "x" }); for (;;) {}`, { host: { agent: worker }, limits });
	assert.match(second.ok ? "" : second.error, /100 ms without awaiting/);
	const microtasks = await runScript(`for (;;) await null;`, { host: {}, limits });
	assert.match(microtasks.ok ? "" : microtasks.error, /100 ms without awaiting/);
});

test("memory is capped and the host survives", async () => {
	const run = await runScript(`const hoard = []; for (;;) hoard.push("x".repeat(1 << 20));`, { host: {}, limits: { memoryBytes: 8 * 1024 * 1024 } });
	assert.equal(run.ok, false);
	assert.match(run.ok ? "" : run.error, /memory/i);
	assert.deepEqual(await runScript(`return 1 + 1;`, { host: {} }), { ok: true, value: 2 });
});

test("the guest has no host globals and only JSON crosses the boundary", async () => {
	const run = await runScript(`return [typeof process, typeof require, typeof fetch, typeof setTimeout, typeof __call];`, { host: {} });
	assert.deepEqual(run, { ok: true, value: ["undefined", "undefined", "undefined", "undefined", "undefined"] });
	const big = await runScript(`return 10n;`, { host: {} });
	assert.equal(big.ok, false);
	let received: unknown;
	const echo: HostFunction = async (value) => { received = value; return { fn: () => 1, when: new Date(0), n: 1 }; };
	const crossed = await runScript(`return await echo({ fn() {}, n: 1, nested: [undefined] });`, { host: { echo } });
	assert.deepEqual(received, { n: 1, nested: [null] });
	assert.deepEqual(crossed, { ok: true, value: { when: "1970-01-01T00:00:00.000Z", n: 1 } });
});

test("host names and args reach the script as data, never as code", async () => {
	const echo: HostFunction = async (value) => value;
	// Spliced into a declaration, this name would run its own assignment in the guest.
	const hostile = "x = (globalThis.leaked = true), y";
	const run = await runScript(
		`return [typeof leaked, typeof __boot, await globalThis["plain-name"](1), await globalThis[args.hostile](args.quote)];`,
		{ host: { "plain-name": echo, [hostile]: echo }, args: { hostile, quote: " \"); leaked = 1; (\"" } },
	);
	assert.deepEqual(run, { ok: true, value: ["undefined", "undefined", 1, " \"); leaked = 1; (\""] });
	// A script cannot replace a host function, and `args` JSON cannot carry is absent.
	const kept = await runScript(`echo = 1; return [await echo(2), Object.keys(globalThis).includes("echo"), typeof args];`, { host: { echo }, args: () => 1 });
	assert.deepEqual(kept, { ok: true, value: [2, false, "undefined"] });
	const circular: Record<string, unknown> = {};
	circular.self = circular;
	const refused = await runScript(`return 1;`, { host: {}, args: circular });
	assert.match(refused.ok ? "" : refused.error, /^TypeError: Converting circular structure/);
});

test("an oversized script or result is refused", async () => {
	const long = await runScript(`return 1; // ${"x".repeat(200)}`, { host: {}, limits: { sourceBytes: 100 } });
	assert.match(long.ok ? "" : long.error, /100 bytes/);
	const wide = await runScript(`return "x".repeat(5000);`, { host: {}, limits: { resultBytes: 1000 } });
	assert.match(wide.ok ? "" : wide.error, /1000 bytes/);
});

test("a stop ends the script, and a host call that settles afterwards touches nothing", async () => {
	const controller = new AbortController();
	let release: (value: unknown) => void = () => {};
	const agent: HostFunction = () => new Promise((resolve) => { release = resolve; });
	const pending = runScript(`await agent({ task: "slow" }); return "finished";`, { host: { agent }, signal: controller.signal });
	await later(undefined, 20);
	controller.abort();
	assert.deepEqual(await pending, { ok: false, error: "stopped" });
	release({ ok: true });
	await later(undefined, 20); // an unhandled throw here would fail the test process
	const already = new AbortController();
	already.abort();
	assert.deepEqual(await runScript(`return 1;`, { host: {}, signal: already.signal }), { ok: false, error: "stopped" });
});

test("a host call the script never awaited settles after the script returned without re-entering it", async () => {
	let release: (value: unknown) => void = () => {};
	const agent: HostFunction = () => new Promise((resolve) => { release = resolve; });
	assert.deepEqual(await runScript(`agent({ task: "orphan" }); return "done";`, { host: { agent } }), { ok: true, value: "done" });
	release({ ok: true });
	await later(undefined, 20);
});

test("a stop that arrives while the sandbox starts ends the script before it runs", async () => {
	let calls = 0;
	const stop = new AbortController();
	const running = runScript(`await work(1); return "finished";`, { host: { work: async () => { calls++; return null; } }, signal: stop.signal });
	stop.abort();
	assert.deepEqual(await running, { ok: false, error: "stopped" });
	assert.equal(calls, 0);
});

test("a script that waits for something nothing will settle is ended", async () => {
	const waiting = { ok: false, error: "the script is waiting and nothing it started is still running" };
	assert.deepEqual(await runScript(`await new Promise(() => {});`, { host: {} }), waiting);
	assert.deepEqual(await runScript(`await work(1); await new Promise(() => {});`, { host: { work: async () => later(null) } }), waiting);
	// A slow host call is still running: that wait is the script's ordinary one.
	assert.deepEqual(await runScript(`return await work(1);`, { host: { work: async () => later("slow", 60) } }), { ok: true, value: "slow" });
});

test("only the host's own functions can be called", async () => {
	const run = await runScript(`return await call("toString", "1").then(() => "ran", (error) => String(error));`, { host: { work: async () => null } });
	assert.deepEqual(run, { ok: true, value: "Error: toString is not a host function" });
});

test("a host value that is not JSON is a catchable failure, not a hang", async () => {
	const circular: Record<string, unknown> = {};
	circular.self = circular;
	const host = { big: async () => 10n, loop: async () => circular };
	const run = await runScript(`
		const seen = [];
		for (const call of [big, loop]) seen.push(await call(1).then(() => "value", (error) => String(error).slice(0, 24)));
		return seen;
	`, { host });
	assert.deepEqual(run, { ok: true, value: ["Error: Do not know how t", "Error: Converting circul"] });
});
