import { test } from "node:test";
import assert from "node:assert/strict";
import { compactLog, foldProgress } from "../../../src/core/progress.ts";

const updates = Array.from({ length: 101 }, (_, i) => `(Reading database ... ${i}%)`);
const line = updates.join("\r");

test("passing groups never consume failure, skip, summary, final partial line or structured output", () => {
	const node = Array.from({ length: 60 }, (_, i) => `✔ case ${i} (1.2ms)\n`).join("");
	const cargo = "test crate::tests::works ... ok\n".repeat(12);
	const rest = "✖ fail (1ms)\n﹣ skip (0ms) # SKIP\nℹ pass 60\n";
	const input = node + rest + cargo + "test crate::tests::last ... ok";
	const preview = compactLog(input);
	assert.ok(preview.includes(rest));
	assert.match(preview, /58 passing test lines omitted/);
	assert.match(preview, /10 passing test lines omitted/);
	assert.ok(preview.endsWith("test crate::tests::last ... ok"));
	assert.equal(compactLog("test suite ... ok\n".repeat(9)), "test suite ... ok\n".repeat(9));
	assert.equal(compactLog(JSON.stringify({ value: input })), JSON.stringify({ value: input }));
});

test("numeric redraws retain the endpoints, exact omitted count and final status", () => {
	const full = "building\n" + line + "\r\nerror: failed to link\n";
	const preview = foldProgress(full);
	assert.equal(preview, "building\n(Reading database ... 0%)\n…[99 progress frames omitted]\n(Reading database ... 100%)\r\nerror: failed to link\n");
	assert.equal(foldProgress(preview), preview);
	const steps = Array.from({ length: 450 }, (_, i) => `Calc line ${i + 1} of 450`).join("\r");
	assert.match(foldProgress(steps), /^Calc line 1 of 450\n…\[448 progress frames omitted\]\nCalc line 450 of 450$/);
});

test("package-manager redraws preserve the introduction and final message, including errors", () => {
	const prefix = "(Reading database ... ";
	const messages = Array.from({ length: 20 }, (_, i) => prefix + (i + 1) * 5 + "%");
	const line = [prefix, ...messages, "installation failed"].join("\r");
	const compressed = foldProgress(line);
	assert.match(compressed, /18 progress frames omitted/);
	assert.ok(compressed.startsWith(prefix + "\r" + messages[0]));
	assert.ok(compressed.endsWith(messages.at(-1) + "\rinstallation failed"));
	const steps = Array.from({ length: 97 }, (_, i) => `i = ${i} / 96`).join("\r");
	assert.match(foldProgress(steps), /^i = 0 \/ 96\n…\[95 progress frames omitted\]\ni = 96 \/ 96$/);
});

test("non-progress CRs, diagnostic interruptions, resets, value changes and CRLF stay exact", () => {
	for (const text of [
		Array.from({ length: 95 }, (_, i) => `Permission denied for item ${3 * i} of 500`).join("\r"),
		Array.from({ length: 95 }, (_, i) => `Lost data at ${i}%`).join("\r"),
		line.replace("44%", "21%"), line.replace("42%", "warning: reconfigured"),
		line.replace("61%", "61% FAILED"), line.replace("50%", "51%"), line.replace("100%", "101%"),
		updates.join("\r\n"), line.replaceAll("%", ""), "x\r".repeat(12_000), JSON.stringify({ steps: line }),
		Array.from({ length: 101 }, (_, i) => `Error: incorrect test ${i}%`).join("\r"),
	]) assert.equal(foldProgress(text), text);
});
