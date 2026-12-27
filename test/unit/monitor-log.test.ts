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

const status = "process exited with exit code 1";
const summary = "Build finished: 1 failed, 249 passed\n";
const omission = "…[display truncated; use result with full=true for the retained capture]\n";
const progress = Array.from({ length: 250 }, (_, i) => `checking build unit ${i}: artifact cached\n`);
const streamRecord = (stdout: string, stderr = "") => record({ text: status, stdout, stderr });

function streamOutput(stdout: string, stderr = "(no output)"): string {
	return `watch-1 (build) — exit\n${fenceUntrusted(`${status}\nstdout:\n${stdout}\nstderr:\n${stderr}`)}`;
}

for (const [family, diagnostic, position] of [
	["compiler", "src/main.c:27:13: fatal error: missing header.h", 0],
	["TypeScript", String.raw`D:\work\src\main.ts(12,5): error TS2322: Type mismatch`, 30],
	["pretty TypeScript", "src/main.ts:12:5 - error TS2322: Type mismatch", 35],
	["Rust", "error[E0308]: mismatched types", 50],
	["pytest", "E       AssertionError: unexpected result", 55],
	["TAP", "not ok 7 - rejects an invalid input", 60],
	["Go", "--- FAIL: TestBuild (0.01s)", 70],
] as const) {
	test(`preview retains the first ${family} failure with context and final summary`, () => {
		const stdout = [...progress.slice(0, position), "before failure\n", `${diagnostic}\n`, "  immediate detail\n",
			...progress.slice(position, 125), "error[E0001]: later failure outside the tail\n", ...progress.slice(125), summary].join("");
		const saved = streamRecord(stdout, "separate stderr\n");
		const preview = renderProcessLog(saved);
		assert.ok(preview.includes(`> before failure\n> ${diagnostic}\n>   immediate detail`));
		assert.ok(preview.includes(`> ${summary}> \n> stderr:\n> separate stderr`));
		assert.ok(preview.includes(`> ${status}`));
		assert.match(preview, /^watch-1 \(build\) — exit/);
		assert.ok(preview.includes(`> ${omission}`));
		assert.equal(count(preview, diagnostic), 1);
		assert.ok(preview.length <= streamOutput(omission + stdout.slice(-4000), "separate stderr\n").length);
		assert.equal(renderProcessLog(saved, true), streamOutput(stdout, "separate stderr\n"));
	});
}

test("preview keeps a TAP failure at the old stdout tail boundary alongside the first Rust diagnostic", () => {
	const first = "error[E0308]: expected negative fixture [FIRST]";
	const last = "not ok 7 - queue flush [LAST]";
	const after = progress.slice(0, 95).join("") + summary;
	const oldTail = `${last}\n${"padding ".padEnd(4000 - last.length - after.length - 2, "x")}\n${after}`;
	assert.equal(oldTail.length, 4000);
	const stdout = `checking fixture\n${first}\nfixture check passed\n${progress.slice(0, 175).join("")}${oldTail}`;
	const saved = streamRecord(stdout, "separate stderr\n");
	const preview = renderProcessLog(saved);
	for (const line of [first, last, summary.trimEnd(), status]) {
		assert.equal(count(preview, `> ${line}\n`), 1, line);
	}
	assert.ok(preview.includes(`> ${omission}`));
	assert.match(preview, /retained output omitted/);
	assert.ok(preview.split("> stdout:\n")[1]!.split("\n> stderr:\n")[0]!.length <= 4000);
	assert.equal(renderProcessLog(saved, true), streamOutput(stdout, "separate stderr\n"));
	// One more character puts the old cut inside the TAP line; don't promote that partial row.
	const outside = renderProcessLog(streamRecord(stdout + "\n"));
	assert.ok(outside.includes(`> ${first}\n`));
	assert.ok(!outside.includes(`> ${last}\n`));
});

test("a displaced Go failure retains the indented error detail, not just its test name", () => {
	const first = "fixture.ts(8,3): error TS2345: expected negative test [FIXTURE]";
	const failure = "--- FAIL: TestBuild (0.01s)\n    queue_test.go:51: missing config [FINAL]";
	const after = progress.slice(0, 94).join("") + summary;
	const stdout = `${first}\n${progress.slice(0, 150).join("")}${failure}\n${after}`;
	assert.ok(stdout.slice(-4000).includes(failure));
	const saved = streamRecord(stdout);
	const preview = renderProcessLog(saved);
	assert.ok(preview.includes(first));
	assert.ok(preview.includes(failure.replace("\n", "\n> ")));
	assert.equal(count(preview, "[FINAL]"), 1);
	assert.ok(preview.includes(summary));
	assert.equal(renderProcessLog(saved, true), streamOutput(stdout));
});

test("adjacent long stderr diagnostics take priority over context without duplication or broken surrogate pairs", () => {
	const first = `error[E0308]: first [FIRST] ${"📦".repeat(700)}`;
	const last = `not ok 7 - later [LAST] ${"📦".repeat(790)} diagnostic end`;
	const context = "adjacent context ".padEnd(190, "c");
	const after = progress.slice(0, 57).join("") + summary;
	const stderr = `${context}\n${first}\n${last}\n${after}`;
	assert.ok(stderr.length > 4000 && stderr.slice(-4000).includes(last));
	const saved = streamRecord("independent stdout\n", stderr);
	const preview = renderProcessLog(saved);
	assert.equal(count(preview, `> ${first}\n`), 1, "the first line fits once context is dropped");
	assert.equal(count(preview, `> ${last}\n`), 1);
	assert.equal(count(preview, `> ${summary}`), 1);
	assert.ok(preview.includes(`> ${status}\n`));
	assert.ok(preview.includes(`> ${omission}`));
	assert.match(preview, /retained output omitted/);
	assert.doesNotMatch(preview, /[\ud800-\udfff]/u);
	assert.ok(preview.split("\n> stderr:\n")[1]!.length <= 4000);
	assert.equal(renderProcessLog(saved, true), streamOutput("independent stdout\n", stderr));
});

test("preview folds only profitable exact adjacent complete lines, with an explicit omission count", () => {
	const line = "waiting for compiler worker";
	const stdout = `${line}\n\n\n${`${line}\n`.repeat(220)}${line}!\n${line}\n${line}\n${line}`;
	const stderr = `${line}\n${line}\n`;
	const saved = streamRecord(stdout, stderr);
	const preview = renderProcessLog(saved);
	assert.equal(preview, streamOutput(omission + `${line}\n\n\n${line}\n…[219 identical lines omitted]\n${line}!\n${line}\n${line}\n${line}`, stderr));
	assert.equal(renderProcessLog(saved, true), streamOutput(stdout, stderr));
	assert.equal(saved.stdout, stdout);
});

test("short output and long source, JSON, or prose with inline error keywords keep their old previews", () => {
	const short = "error[E0308]: short output\n" + "waiting for compiler worker\n".repeat(10);
	assert.equal(renderProcessLog(streamRecord(short)), streamOutput(short));
	for (const stdout of [
		"[\n" + '  {"state":"waiting"},\n'.repeat(240) + '  {"state":"done"}\n]\n',
		"export const entries = [\n" + "  makeEntry(),\n".repeat(300) + "];\n",
		'const message = "src/main.ts:7:2: error TS2322: mismatch";\n' + progress.map((_, i) => `export const value${i} = ${i};\n`).join(""),
		'{"headline":"not ok 1 - wrong", "data": [\n' + progress.slice(0, 100).map((_, i) => `  {"id":${i},"status":"FAILED tests/test_build.py::test_error"}${i < 99 ? "," : ""}\n`).join("") + "]}\n",
		"Reporter says error[E0308]: mismatch, and reports --- FAIL: TestBuild (0.01s)\n" + progress.join(""),
	]) {
		assert.equal(renderProcessLog(streamRecord(stdout)), streamOutput(omission + stdout.slice(-4000)));
	}
});

test("a possibly partial retained first line does not displace a complete diagnostic on stderr", () => {
	const ambiguous = "error[E0001]: may start mid-line\n";
	const diagnostic = "error[E0308]: real retained diagnostic\n";
	const suffix = "\n" + progress.join("") + summary;
	const stderr = ambiguous + diagnostic + "x".repeat(16_384 - ambiguous.length - diagnostic.length - suffix.length) + suffix;
	const saved = { ...streamRecord("independent stdout\n", stderr), truncated: true };
	const preview = renderProcessLog(saved);
	assert.ok(preview.includes(`> ${diagnostic}`));
	assert.ok(!preview.includes(`> ${ambiguous}`));
	assert.ok(preview.includes(`> ${summary}`));
	assert.match(preview, /older output was truncated/);
	assert.ok(preview.includes("> stdout:\n> independent stdout\n> \n> stderr:"));
	assert.ok(renderProcessLog(saved, true).includes(`> ${ambiguous}> ${diagnostic}`));
});

test("progress compacts only the preview; retained capture and process status stay intact", () => {
	const raw = Array.from({ length: 400 }, (_, i) => `Calc line ${i + 1} of 400`).join("\r") + "\nfailed at link\n";
	const saved = streamRecord(raw);
	const preview = renderProcessLog(saved);
	assert.match(preview, /398 progress frames omitted/);
	assert.match(preview, /full=true/);
	assert.ok(preview.includes(status) && preview.includes("failed at link"));
	assert.equal(renderProcessLog(saved, true), streamOutput(raw.replaceAll("\r", "\n")));
});

test("a compact pass group never expands a dense stream past the fenced preview budget", () => {
	const stdout = "\n".repeat(3800) + "test crate::tests::works ... ok\n".repeat(300) + "done";
	const saved = streamRecord(stdout);
	const preview = renderProcessLog(saved);
	assert.ok(preview.length <= streamOutput(omission + stdout.slice(-4000)).length);
	assert.ok(preview.includes("done"));
	assert.equal(renderProcessLog(saved, true), streamOutput(stdout));
});

test("preview cuts do not split surrogate pairs", () => {
	const plain = "prefix📦" + "x".repeat(3999);
	assert.equal(renderProcessLog(streamRecord(plain)), streamOutput(omission + "x".repeat(3999)));
	const diagnostic = "error[E0308]: " + "📦".repeat(2000);
	const preview = renderProcessLog(streamRecord(diagnostic + "\n" + progress.join("") + summary));
	assert.ok(preview.includes("error[E0308]: 📦"));
	assert.ok(preview.includes(summary.trimEnd()));
	assert.doesNotMatch(preview, /[\ud800-\udfff]/u);
});
