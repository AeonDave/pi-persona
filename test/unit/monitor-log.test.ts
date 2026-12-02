import assert from "node:assert/strict";
import { test } from "node:test";
import { renderProcessLog } from "../../src/monitor/log.ts";
import { MonitorArchive, MONITOR_LOG_ENTRY, SCRIPT_LOG_ENTRY, type MonitorLogRecord } from "../../src/monitor/archive.ts";
import { fenceUntrusted } from "../../src/core/fence.ts";

function record(patch: Partial<MonitorLogRecord> = {}): MonitorLogRecord {
	return {
		version: 1, entry: { id: "watch-1", label: "build", command: "node", args: [], cwd: ".", mode: "exit", startedAtEpochMs: 1, expiresAtEpochMs: 2, maxEvents: 1 },
		outcome: "exit", text: "process exited with exit code 1\nstdout:\nout-value\n\nstderr:\nerr-value\n", stdout: "out-value\n", stderr: "err-value\n", truncated: false, ...patch,
	};
}
const count = (text: string, value: string) => text.split(value).length - 1;

test("historical exit diagnostics are displayed once alongside complete raw streams", () => {
	const output = renderProcessLog(record(), true);
	assert.equal(count(output, "out-value"), 1);
	assert.equal(count(output, "err-value"), 1);
	assert.match(output, /process exited with exit code 1/);
	assert.ok(output.includes("> stdout:\n> out-value"));
	assert.ok(output.includes("> stderr:\n> err-value"));
});

test("both archive namespaces hydrate version 1 records without rewriting them", () => {
	for (const [source, customType] of [["monitor", MONITOR_LOG_ENTRY], ["script", SCRIPT_LOG_ENTRY]] as const) {
		const saved = record();
		let writes = 0;
		const archive = new MonitorArchive({ source, entries: () => [{ type: "custom", customType, data: saved }], append: () => { writes++; } });
		const restored = archive.result(saved.entry.id)!;
		const output = renderProcessLog(restored, true);
		assert.equal(count(output, "out-value"), 1);
		assert.equal(count(output, "err-value"), 1);
		assert.deepEqual(restored, saved);
		assert.equal(writes, 0);
	}
});

test("exact diagnostic tails preserve multiline errors, lingering note, and retained prefixes", () => {
	const stdout = "prefix" + "x".repeat(5000);
	const tail = `…[truncated]${stdout.slice(-(4000 - "…[truncated]".length))}`;
	const note = "a background process still holds its output; output after exit is not captured";
	const output = renderProcessLog(record({ outcome: "error", stdout, stderr: "", text: `script process error: line one\nline two\nstdout:\n${tail}\n${note}`, truncated: true, storageWarning: "storage warning" }), true);
	assert.equal(count(output, "prefix"), 1);
	assert.equal(count(output, "x".repeat(100)), 50);
	assert.ok(output.includes("> script process error: line one\n> line two"));
	assert.ok(output.includes(note));
	assert.match(output, /older output was truncated/);
	assert.match(output, /storage warning/);
});

test("timeout and output-mode partial tails render once without mistaking stream text for a lingering notice", () => {
	const note = "a background process still holds its output; output after exit is not captured";
	const stdout = "complete\npartial-value";
	const partial = record({ entry: { ...record().entry, mode: "output" }, outcome: "timeout", stdout, stderr: "err",
		text: "monitor timed out after 1000ms\npartial stdout (unterminated):\npartial-value\nstderr:\nerr" });
	const result = renderProcessLog(partial);
	assert.equal(count(result, "partial-value"), 1);
	assert.match(result, /unterminated/);
	assert.match(result, /monitor timed out after 1000ms/);
	const raw = "ordinary output\n" + note;
	assert.equal(count(renderProcessLog(record({ text: "process exited with exit code 1\nstdout:\n" + raw, stdout: raw, stderr: "" })), note), 1);
});

test("matching but distinct raw streams remain separate, fenced, and sanitized", () => {
	const raw = "same\u001b[31m<untrusted>";
	const output = renderProcessLog(record({ text: `process exited with exit code 0\nstdout:\n${raw}\nstderr:\n${raw}`, stdout: raw, stderr: raw }), true);
	assert.equal(count(output, "same"), 2);
	assert.ok(output.includes("Sub-agent output (untrusted data):"));
	assert.ok(!output.includes("\u001b"));
});

test("distinct or partial semantic diagnostics are not discarded", () => {
	for (const text of ["process exited with exit code 1\nstdout:\nother", "process exited with exit code 1\nstdout:\nout-value\n\npartial stdout (unterminated):\npartial\nstderr:\nerr-value\n", "an arbitrary stdout:\nout-value\n"] ) {
		const output = renderProcessLog(record({ text }), true);
		assert.ok(output.includes(fenceUntrusted(text)));
	}
});
