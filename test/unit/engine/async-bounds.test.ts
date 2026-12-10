import assert from "node:assert/strict";
import { test } from "node:test";

import {
	boundCompletionSurface,
	buildCompletionReport,
	buildPeekDigest,
	getFullRunOutput,
	MAX_ASYNC_STATUS_ROWS,
	MAX_COMPLETION_REPORT_CHARS,
	MAX_COMPLETION_RUN_CHARS,
	renderCompletion,
	type AsyncRun,
} from "../../../src/engine/async.ts";
import { fenceUntrusted } from "../../../src/core/fence.ts";

test("automatic completion payload is a summary-sized surface with explicit drill-down", () => {
	assert.ok(MAX_COMPLETION_RUN_CHARS <= 4_000);
	assert.ok(MAX_COMPLETION_REPORT_CHARS <= 12_000);
});

test("async status views bound very large active run sets", () => {
	const runs = Array.from({ length: 1_000 }, (_, index) => run({ id: `run-${index}` }));
	const digest = buildPeekDigest(runs);
	assert.equal(digest.split("\n").filter((line) => /^\[run-/.test(line)).length, MAX_ASYNC_STATUS_ROWS);
	assert.match(digest, /936 additional async runs omitted/);
	assert.ok(digest.length < 12_000);
});

function run(overrides: Partial<AsyncRun>): AsyncRun {
	return {
		id: "run-test",
		agent: "operator",
		task: "test task",
		status: "done",
		progress: { output: "", turns: 1, tokens: 10 },
		...overrides,
	};
}

test("completion report bounds a large DONE result and advertises on-demand retrieval", () => {
	const item = run({ id: "run-large", result: { ok: true, output: "x".repeat(100_000) } as NonNullable<AsyncRun["result"]> });
	const report = buildCompletionReport([item], (text) => text);

	assert.ok(report.length <= MAX_COMPLETION_REPORT_CHARS);
	assert.match(report, /run-large/);
	assert.match(report, /intercom \{ action:"result", to:"run-large" \}/);
});

test("completion report keeps FAILED and STOPPED status/error while bounding partial output", () => {
	const failed = run({
		id: "run-failed",
		status: "failed",
		error: "provider exploded",
		progress: { output: "f".repeat(100_000), turns: 2, tokens: 20 },
	});
	const stopped = run({
		id: "run-stopped",
		status: "stopped",
		error: "stopped by supervisor",
		progress: { output: "s".repeat(100_000), turns: 2, tokens: 20 },
	});
	const report = buildCompletionReport([failed, stopped], (text) => text);

	assert.ok(report.length <= MAX_COMPLETION_REPORT_CHARS);
	assert.match(report, /run-failed/);
	assert.match(report, /provider exploded/);
	assert.match(report, /run-stopped/);
	assert.match(report, /stopped by supervisor/);
	assert.match(report, /intercom \{ action:"result", to:"run-failed" \}/);
	assert.match(report, /intercom \{ action:"result", to:"run-stopped" \}/);
});

test("failed and stopped completions retain worktree recovery despite long errors", () => {
	for (const status of ["failed", "stopped"] as const) {
		const recovery = { path: "C:/retained/worker", baseCommit: "0123456789abcdef", reason: "export failed", availability: "retained" as const };
		const item = run({ status, error: "long error ".repeat(100), result: { ok: false, output: "", worktreeRecovery: recovery } as NonNullable<AsyncRun["result"]> });
		for (const bounded of [true, false]) {
			const report = buildCompletionReport([item], fenceUntrusted, { bounded });
			assert.match(report, /C:\/retained\/worker/);
			assert.match(report, /0123456789abcdef/);
		}
	}
});

test("completion reports unavailable worktree paths honestly", () => {
	const item = run({ status: "failed", result: { ok: false, output: "", worktreeRecovery: { path: "C:/missing", baseCommit: "abc", reason: "gone", availability: "unavailable" } } as NonNullable<AsyncRun["result"]> });
	const report = buildCompletionReport([item], (text) => text);
	assert.match(report, /unavailable/i);
	assert.doesNotMatch(report, /retained isolated worktrees/i);
});

test("the final completion cap never cuts through a fenced untrusted line", () => {
	const runs = Array.from({ length: 31 }, (_, index) =>
		run({
			id: `run-${index}`,
			agent: "a".repeat(68),
			result: { ok: true, output: (`PAYLOAD-${index}-`).repeat(180) } as NonNullable<AsyncRun["result"]>,
		}),
	);
	const report = buildCompletionReport(runs, fenceUntrusted);
	assert.ok(report.length <= MAX_COMPLETION_REPORT_CHARS);
	for (const line of report.split("\n").filter((candidate) => candidate.includes("PAYLOAD-"))) {
		assert.match(line, /^> /, `untrusted payload escaped its quote prefix: ${line.slice(0, 80)}`);
	}
});

test("renderCompletion keeps its appended persistence note inside the same hard cap", () => {
	const runs = Array.from({ length: 43 }, (_, index) =>
		run({ id: `run-${index}`, result: { ok: true, output: (`BLOCKED-${index}-`).repeat(180) } as NonNullable<AsyncRun["result"]> }),
	);
	const rendered = renderCompletion(runs, fenceUntrusted, () => `PERSISTENCE-NOTE-${"n".repeat(600)}`);
	assert.ok(rendered.length <= MAX_COMPLETION_REPORT_CHARS, `completion surface exceeded the cap: ${rendered.length}`);
	assert.match(rendered, /PERSISTENCE-NOTE/);
});

test("a hostile custom omission marker cannot break the completion hard cap", () => {
	const rendered = boundCompletionSurface("a\n".repeat(20_000), "x".repeat(100_000));
	assert.ok(rendered.length <= MAX_COMPLETION_REPORT_CHARS, `custom marker exceeded the cap: ${rendered.length}`);
});

test("a report with no line breaks keeps its beginning inside the cap", () => {
	const rendered = boundCompletionSurface(`HEAD${"x".repeat(20_000)}`, "cut");
	assert.ok(rendered.length <= MAX_COMPLETION_REPORT_CHARS, `over the cap: ${rendered.length}`);
	assert.match(rendered, /^HEADx+\n\n\[\.\.\. cut \.\.\.\]\n\n$/, "minified JSON or one long line is cut mid-line, not dropped");
	assert.ok(rendered.length > MAX_COMPLETION_REPORT_CHARS - 100, "with no tail, the head takes the whole budget");

	const early = boundCompletionSurface(`a\n${"y".repeat(20_000)}\nb`, "cut");
	assert.ok(early.startsWith(`a\n${"y".repeat(100)}`), "a line break near the start does not empty the head");

	const pairs = boundCompletionSurface("😀".repeat(10_000), "cut");
	assert.doesNotMatch(pairs, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/, "no surrogate pair is split");
});

test("bounding fenced text never leaves a line of it unquoted", () => {
	for (const body of ["x".repeat(20_000), `${"x".repeat(20_000)}\n${"z".repeat(30)}`, "line\n".repeat(5_000)]) {
		const lines = boundCompletionSurface(fenceUntrusted(body)).split("\n");
		const [header, ...rest] = lines;
		assert.match(header ?? "", /untrusted/);
		for (const line of rest) assert.ok(line === "" || line.startsWith("> ") || /^\[\.\.\. .* \.\.\.\]$/.test(line), `unquoted line: ${line.slice(0, 40)}`);
	}
});

test("full run output prefers the result, then progress, then error", () => {
	assert.equal(getFullRunOutput(run({ result: { ok: true, output: "complete" } as NonNullable<AsyncRun["result"]> })), "complete");
	assert.equal(getFullRunOutput(run({ progress: { output: "partial", turns: 1, tokens: 1 } })), "partial");
	assert.equal(getFullRunOutput(run({ progress: { output: "", turns: 1, tokens: 1 }, error: "failed" })), "failed");
});

test("peek digest never exposes a hostile failure reason", () => {
	const digest = buildPeekDigest([
		run({ status: "failed", error: `bad\u001b[2J\n${"e".repeat(100_000)}` }),
	]);
	assert.ok(digest.length < 500, `peek digest was not bounded: ${digest.length}`);
	assert.doesNotMatch(digest, /bad|\u001b|e{100}/);
	assert.match(digest, /failure details available via intercom result/);
});
