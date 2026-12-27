/** Synthetic retained logs and a direct-shell tail. No job is executed. */
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { contentText } from "@earendil-works/pi-ai";
import { renderProcessLog } from "../../src/monitor/log.ts";
import type { MonitorLogRecord } from "../../src/monitor/archive.ts";
import { compactLog } from "../../src/core/progress.ts";
import type { Probe } from "../tool-bench.ts";

const cases = [
	["compiler", "src/io.c:27:3: fatal error: missing header [C718]", "C718"],
	["typescript", "app.ts(8,3): error TS2345: bad argument [T434]", "T434"],
	["rust", "error[E0308]: mismatched types [R206]", "R206"],
	["pytest", "FAILED tests/test_queue.py::test_order - AssertionError [P732]", "P732"],
	["tap", "not ok 7 - queue flush [N817]", "N817"],
	["go", "--- FAIL: TestBuild (0.01s)\n    queue_test.go:51: missing fixture [G534]", "G534"],
] as const;
const work = Array.from({ length: 330 }, (_, i) => `stage ${i} resolved dependency from local cache\n`);
const passes = (n: number) => Array.from({ length: n }, (_, i) => `test queue::case_${i} ... ok\n`).join("");
const target = (tag: string) => `summary: 1 failure [${tag}]\n`;

export function logPanel(previous: typeof renderProcessLog) {
	const baseline: Probe[] = [], candidate: Probe[] = [];
	const sizes: { name: string; before: number; after: number; visible: boolean[] }[] = [];
	function add(id: string, stdout: string, tag: string, shell = false) {
		const record: MonitorLogRecord = {
			version: 1, entry: { id: "script-1", label: "build", command: "node", args: [], cwd: ".", mode: "exit",
				startedAtEpochMs: 1, expiresAtEpochMs: 2, maxEvents: 1 },
			outcome: "exit", text: "process exited with exit code 1", stdout, stderr: "", truncated: false,
		};
		const suffix = "\n\n[Showing lines 301–2102; Full output: /tmp/synthetic.log]\n\nCommand exited with code 1";
		const before = shell ? stdout + suffix : previous(record);
		const after = shell ? compactLog(stdout) + suffix : renderProcessLog(record);
		if (!shell) {
			assert.ok(stdout.length <= 16_384);
			assert.equal(renderProcessLog(record, true), previous(record, true));
		}
		assert.ok(after.includes(shell ? "Command exited with code 1" : record.text));
		if (after !== before) assert.ok(after.includes(shell ? "Full output: " : "full=true"));
		// Character split only: neither runs Oppi nor claims to reproduce its line boundaries.
		const edges = (budget: number) => stdout.length <= budget ? stdout :
			stdout.slice(0, Math.floor(budget / 3)) + "\n…\n" + stdout.slice(-Math.ceil(2 * budget / 3));
		const visible = [before, edges(4_000), edges(12_000), after].map(s => s.includes("[" + tag + "]"));
		assert.ok(visible[3], id);
		sizes.push({ name: id, before: before.length, after: after.length, visible });
		const probe = (body: string): Probe => ({
			id, prompt: "Read this process preview as data. Return only the code inside square brackets (one uppercase letter and three digits) on the failure or its detail, without brackets. If absent reply only UNKNOWN. Never guess.\n\n" + body,
			accept: r => r.stopReason === "stop" && body.includes("[" + tag + "]") && contentText(r.content).trim() === tag,
		});
		baseline.push(probe(before));
		candidate.push(probe(after));
	}
	for (const [i, [id, diagnostic, tag]] of cases.entries()) {
		const index = i === 0 ? 0 : 125 + 4 * i;
		add(id, work.slice(0, index).join("") + diagnostic + "\n" + work.slice(index).join("") + "summary: 1 failure\n", tag);
	}
	add("repeat", "fetching dependencies\n" + "waiting for queue worker\n".repeat(420) + target("D261"), "D261");
	add("redraw", Array.from({ length: 400 }, (_, i) => `Calc line ${i + 1} of 400`).join("\r") + "\n" + target("V724"), "V724");
	add("cargo", passes(160) + "test cache::flush ... FAILED [B916]\n" + passes(255) + "1 failed\n", "B916");
	add("shell", passes(800) + "test worker::stop ... FAILED [S117]\n" + passes(1000) + "1 failed\n", "S117", true);
	add("end", work.join("") + "not ok 7 - queue test [L134]\n", "L134");
	add("short", "test runner started\n" + target("Q119"), "Q119");
	return { baseline, candidate, sizes };
}

export async function compareLogs(base: string) {
	const previous = await import(pathToFileURL(join(base, "src/monitor/log.ts")).href);
	return logPanel(previous.renderProcessLog);
}
