import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { scanSessions } from "../../scripts/tool-census.ts";
import { tempDir } from "../setup/temp-dir.ts";

const before = "2026-12-27";
const timestamp = "2026-12-26T23:59:59.999Z";
const privateValue = "SYNTHETIC_PRIVATE_SENTINEL";
const cwd = `C:\\${privateValue}\\workspace`;
const header = { type: "session", timestamp, cwd };
const text = (value: string) => ({ type: "text", text: value });
const result = (toolName: string, content: unknown[] = [], extra = {}, time = timestamp) => ({
	type: "message", timestamp: time,
	message: { role: "toolResult", toolName, content, isError: false, toolCallId: privateValue, ...extra },
});
const nested = (calls: unknown[], isError = false) => result("codemode", [], { details: { calls }, isError });
const call = (name: string, id: string, path: string) => ({ type: "toolCall", name, id, arguments: { path } });
const step = (...content: unknown[]) => ({ type: "message", timestamp, message: { role: "assistant", content } });
const fixture = () => tempDir("pi-persona-tool-census-");
function writeSession(dir: string, name: string, ...records: unknown[]): void {
	writeFileSync(join(dir, name), [header, ...records].map((row) => typeof row === "string" ? row : JSON.stringify(row)).join("\r\n") + "\r\n");
}

function cli(...args: string[]) {
	const child = spawnSync(process.execPath, ["--import", "tsx", "--import", "./test/setup/hermetic-env.ts",
		"scripts/tool-census.ts", ...args], { encoding: "utf8" });
	assert.ifError(child.error);
	assert.equal(child.signal, null);
	return child;
}

test("CLI reads only explicit directories and emits fixed aggregates, not session data", () => {
	const first = fixture();
	const second = fixture();
	mkdirSync(join(first, "sub.jsonl"));
	writeSession(join(first, "sub.jsonl"), "deep.jsonl", result("read"));
	writeSession(first, "not-a-session.txt", result("read"));
	writeSession(first, `${privateValue}.jsonl`, result("read", [text("😀"), text("x".repeat(11_998)), { type: "image", data: privateValue }]),
		result("read", [text("x".repeat(12_001))], { isError: true }),
		result("read", [text(privateValue)], {}, "2026-12-27T00:00:00.000Z"),
		result("read", [], {}, "2026-12-26T23:00:00-01:00"));
	writeSession(second, "two.jsonl", result(privateValue, [text(privateValue)]), result("__proto__"),
		`{BROKEN ${privateValue}`, null, result("bash", [], {}, "2026-02-31T00:00:00.000Z"), result("bash", [text("late in file")]),
		{ type: "custom", timestamp, model: privateValue });

	const child = cli("--before", before, first, second, first);
	assert.equal(child.status, 0);
	assert.equal(child.stderr, "");
	for (const secret of [privateValue, first, second, "__proto__", "late in file"]) {
		assert.ok(!child.stdout.includes(secret));
	}
	const report = JSON.parse(child.stdout);
	assert.equal(report.files, 2);
	assert.equal(report.invalidRecords, 3);
	assert.deepEqual(report.outer.read, { results: 2, errors: 1, textChars: 24_001, over12000: 1 });
	assert.deepEqual(report.outer.bash, { results: 1, errors: 0, textChars: 12, over12000: 0 });
	assert.deepEqual(report.outer.other, { results: 2, errors: 0, textChars: privateValue.length, over12000: 0 });
	for (const name of ["script", "monitor", "intercom", "codemode"]) assert.equal(report.outer[name].results, 0);
});

test("CLI rejects invalid arguments and reports I/O failures without echoing paths", () => {
	for (const [args, status, error] of [
		[["--before", before], 2, "usage"],
		[["--before", "2026-02-31", privateValue], 2, "usage"],
		[["--before", before, join(fixture(), privateValue)], 1, "scan_failed"],
	] as const) {
		const child = cli(...args);
		assert.equal(child.status, status);
		assert.equal(child.stdout, "");
		assert.ok(!child.stderr.includes(privateValue));
		assert.equal(JSON.parse(child.stderr).error, error);
	}
});

test("codemode counts nested outcomes and distinguishes mixed mutations from errors", async () => {
	const dir = fixture();
	writeSession(dir, "batch.jsonl",
		nested([{ name: "edit", status: "error" }, { name: "write", status: "ok" }, { name: "read", status: "ok" }]),
		nested([{ name: "edit", status: "error" }, { name: "read", status: "ok" }, { name: "write", status: "cancelled" }]),
		nested([{ name: "write", status: "error" }, { name: "edit", status: "ok" }], true),
		nested([{ name: privateValue, status: "error" }, { name: "edit", status: "running" }, null]),
		nested([{ name: "write", status: "cancelled" }]),
		result("read", [], { details: { calls: [{ name: "edit", status: "ok" }] } }));
	const report = await scanSessions([dir], before);
	assert.equal(report.invalidRecords, 1);
	assert.equal(report.outer.codemode.results, 5);
	assert.equal(report.outer.codemode.errors, 1);
	assert.deepEqual(report.nested.edit, { calls: 3, errors: 2, cancelled: 0 });
	assert.deepEqual(report.nested.write, { calls: 4, errors: 1, cancelled: 2 });
	assert.deepEqual(report.nested.other, { calls: 1, errors: 1, cancelled: 0 });
	assert.deepEqual(report.codemode, { okWithMixedMutations: 1, okWithMutationErrorButNoMutationSuccess: 1 });
});

test("checkpoints compare the action and optional models, with successful handoffs resetting the comparison", async () => {
	const dir = fixture();
	const prefix = "⟢ pi-persona · delegation checkpoint\n";
	const note = (trigger: number, model = privateValue) => `${prefix}  Trigger: ${trigger}\n  Action: delegate to ${privateValue}\n  Model candidates (your provider; account support may vary): ${model}\n  Keep local: quick checks.`;
	const first = note(1);
	const second = note(22);
	const changed = note(3, "different");
	const incomparable = `${prefix}  Trigger: no action`;
	const visible = (s: string) => result("bash", [text(s)]);
	writeSession(dir, "first.jsonl", visible(first), result("delegate", [], { isError: true }),
		visible(second), result("flow"), visible(first),
		nested([{ name: "delegate", status: "ok" }], true), visible(first),
		nested([{ name: "council", status: "cancelled" }]), visible(second),
		visible(changed), visible(incomparable), visible(changed), result("bash", [text(`wrapped\n${first}`), text(prefix.trimEnd())]));
	writeSession(dir, "second.jsonl", visible(changed));
	const report = await scanSessions([dir], before);
	assert.deepEqual(report.checkpoints, {
		blocks: 9, textChars: first.length * 3 + second.length * 2 + changed.length * 3 + incomparable.length,
		repeatedWithoutHandoff: 2,
	});
	assert.ok(!JSON.stringify(report).includes(privateValue));
});

test("projection only charges repeated full hints within one context and successful script wrappers", async () => {
	const dir = fixture();
	const hints = "  Action: hand remaining independent breadth to a leg — scout\n  Model candidates (your provider; account support may vary): test";
	const note = result("bash", [text("⟢ pi-persona · delegation checkpoint\n" + hints)]);
	const calls = [{ name: "edit", status: "error" }];
	writeSession(dir, "one.jsonl", note, note, { type: "compaction", timestamp }, note, nested(calls), nested(calls, true));
	const { projection } = await scanSessions([dir], before);
	assert.equal(projection.compactable, 1);
	assert.equal(projection.removedChars, hints.length - "  Action: delegate independent work using the current roster and provider, then supervise.".length);
	assert.equal(projection.mutationNoticeChars, "[pi-persona] edit/write issues (1-based start order, 1 total): #1 edit error. Verify affected files; other changes may have landed.".length);
});

test("successful direct edits pair by tool call ID and count reads in just the next assistant step", async () => {
	const dir = fixture();
	const toolResult = (name: string, id: string, isError = false) => result(name, [], { toolCallId: id, isError });
	const a = `src/${privateValue}.ts`;
	writeSession(dir, "edit.jsonl",
		step(call("edit", "a", a), call("edit", "b", "b.ts"), call("edit", "bad", "bad.ts"), call("edit", "late", "late.ts")),
		toolResult("edit", "a"), toolResult("edit", "b"), toolResult("edit", "bad", true), toolResult("edit", "late"),
		step(call("read", "read-a", `${cwd}\\src\\.\\${privateValue}.ts`), call("read", "read-a-twice", a),
			call("read", "read-b", "b.ts"), call("read", "read-bad", "bad.ts"), call("read", "not-paired", "late.ts")),
		toolResult("read", "read-a"), toolResult("read", "read-a-twice"), toolResult("read", "read-b", true),
		toolResult("read", "read-bad"), toolResult("read", "wrong-id"), toolResult("bash", "not-paired"),
		step(call("read", "read-late", "late.ts"), call("edit", "cross-file", a)), toolResult("read", "read-late"), toolResult("edit", "cross-file"));
	writeSession(dir, "next.jsonl", step(call("read", "read-a", a)), toolResult("read", "read-a"));
	const report = await scanSessions([dir], before);
	assert.deepEqual(report.directEdits, { successfulPaired: 4, withNextStepRead: 2, withSuccessfulNextStepRead: 1 });
});

test("nested edit/read pairs require a complete path and a successful next-step result", async () => {
	const dir = fixture();
	const edit = (args: unknown) => ({ name: "edit", status: "ok", args });
	const read = (file: string) => ({ name: "read", args: JSON.stringify({ path: file }), status: "ok" });
	const long = JSON.stringify({ path: "a.ts", edits: ["a".repeat(300)] }).slice(0, 197) + "...";
	writeSession(dir, "nested.jsonl",
		step(), nested([edit(long), edit('{"path":"incomplete...'), edit({ path: "b.ts" }), read("b.ts")]),
		step(), nested([read("a.ts"), read("a.ts"), { ...read("b.ts"), status: "error" }]),
		step(), nested([read("b.ts")]));
	const report = await scanSessions([dir], before);
	assert.deepEqual(report.nestedEdits, { successfulWithPath: 2, successfulWithoutPath: 1, withSuccessfulNextStepRead: 1 });
});

test("shell error excerpts never turn missing status or a truncated diagnostic into success", async () => {
	const dir = fixture();
	const shell = (error?: string) => ({ name: "powershell", status: "error", error });
	const output = "test output\nCommand exited with code 2";
	writeSession(dir, "errors.jsonl", nested([shell(output), shell("Command timed out after 5 seconds"),
		shell("Command exited with code 1\n" + privateValue + "..."), shell(), shell(privateValue)]),
		nested([shell(output)], true), nested([{ name: "bash", status: "error", error: "Command aborted" }]));
	const report = await scanSessions([dir], before);
	assert.deepEqual(report.completedShellErrors.powershell, { exitMarker: 1, interruptionMarker: 1, unknown: 3 });
	assert.deepEqual(report.completedShellErrors.bash, { exitMarker: 0, interruptionMarker: 1, unknown: 0 });
	assert.ok(!JSON.stringify(report).includes(privateValue));
});

test("OpenAI input buckets are disjoint, unknown usage isn't a zero-cache observation", async () => {
	const dir = fixture();
	const assistant = (provider: string, usage: unknown) => ({ type: "message", timestamp, message: { role: "assistant", provider, usage, content: [] } });
	const usage = { input: 20, cacheRead: 80, cacheWrite: 5 };
	writeSession(dir, "cost.jsonl", assistant("openai", usage), assistant("openai", { ...usage, cacheRead: 0 }),
		assistant("openai", { input: 3 }), assistant("openai", { ...usage, input: -1 }), assistant("openai", undefined), assistant(privateValue, usage));
	const report = await scanSessions([dir], before);
	assert.deepEqual(report.openaiInput, { metered: 2, unknown: 3, input: 40, cacheRead: 80, cacheWrite: 10, zeroCacheRead: 1 });
});
