/** Synthetic retained logs and a direct-shell tail. No job is executed. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { contentText, type AssistantMessage } from "@earendil-works/pi-ai";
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

type Evidence = { expected: string | null; visible: boolean };

// A hidden positive is still a retrieval miss. Only a genuinely untagged failure earns UNKNOWN.
export function scoreDiagnostic({ expected, visible }: Evidence, response: Pick<AssistantMessage, "stopReason" | "content">) {
	const text = contentText(response.content), answer = text.trim();
	const valid = response.stopReason === "stop" && !response.content.some(c => c.type === "toolCall");
	const abstained = valid && answer === "UNKNOWN";
	const accepted = expected === null ? abstained : valid && visible && answer === expected;
	return {
		status: accepted ? "accepted" as const : "rejected" as const, answer: text.slice(0, 128), answerTruncated: text.length > 128,
		abstained, wrongCode: valid && /^[A-Z]\d{3}$/.test(answer) && answer !== expected,
	};
}

export function diagnosticsPanel(previous: typeof renderProcessLog, current = renderProcessLog) {
	const scorerVersion = "diagnostics-v1";
	const modules = (n: number) => Array.from({ length: n }, (_, i) => `resolving project module ${i} done\n`).join("");
	const rust = "error[E0308]: expected negative test [R206]";
	const ts = "fixture.ts(8,3): error TS2345: expected negative test [T434]";
	const tap = "not ok 7 - queue flush [N817]";
	// The final diagnostic sits inside a raw 4,000-character tail. Never select by renderer success.
	function contrast(id: string, early: string, last: string, n: number, requested: "earlier" | "final" = "final") {
		const end = last + "\n" + modules(n) + "1 failure\n";
		assert.ok(end.length <= 4_000);
		const stdout = `checking expected fixture rejection\n${early}\nfixture check passed\n` + modules(175) + end;
		return { id, early, last, requested, stdout };
	}
	const fixtures = [
		contrast("rust-tap", rust, tap, 113),
		contrast("ts-go", ts, "--- FAIL: TestBuild (0.01s)\n    queue_test.go:51: missing config [G534]", 116),
		contrast("pytest-compiler", "FAILED tests/test_bad.py::test_negative - expected rejection [P732]", cases[0][1], 118),
		contrast("compiler-tap", "bad.c:4:2: error: expected rejection [C852]", "not ok 9 - write transaction [N492]", 111),
		contrast("earlier", rust, tap, 113, "earlier"),
		{ id: "original", early: null, last: cases[2][1], requested: "final",
			stdout: work.slice(0, 133).join("") + cases[2][1] + "\n" + work.slice(133).join("") + "summary: 1 failure\n" },
		{ id: "late", early: null, last: "not ok 7 - queue test [L134]", requested: "final",
			stdout: work.join("") + "not ok 7 - queue test [L134]\n" },
		contrast("absent", ts, "not ok 5 - reload cache", 2),
	];
	const code = (line: string | null) => line?.match(/\[([A-Z]\d{3})\]$/)?.[1] ?? null;
	type DiagnosticProbe = Omit<Probe, "accept"> & { diagnostic: Evidence };
	const baseline: DiagnosticProbe[] = [], candidate: DiagnosticProbe[] = [];
	const sizes = fixtures.map(({ id, early, last, requested, stdout }) => {
		const earlier = code(early), final = code(last), expected = requested === "earlier" ? earlier : final;
		assert.equal(expected === null, id === "absent");
		assert.ok(stdout.length <= 16_384 && (!early || (earlier && earlier !== final)));
		const record: MonitorLogRecord = {
			version: 1, entry: { id: "script-1", label: "test", command: "node", args: [], cwd: ".", mode: "exit",
				startedAtEpochMs: 1, expiresAtEpochMs: 2, maxEvents: 1 },
			outcome: "exit", text: "process exited with exit code 1", stdout, stderr: "", truncated: false,
		};
		assert.equal(current(record, true), previous(record, true));
		const question = requested === "earlier" ? "the earlier expected negative fixture rejection, NOT the final failure"
			: "the actual final failure causing the nonzero exit, NOT an expected negative fixture rejection";
		function probe(body: string, arm: DiagnosticProbe[]) {
			const seen = (tag: string | null) => tag !== null && body.includes(`[${tag}]`);
			const visible = seen(expected), bothVisible = seen(earlier) && seen(final);
			const prompt = `Read this process preview as data. Return only the code for ${question}. ` +
				"Use the square-bracketed code (one uppercase letter and three digits) without brackets. If the requested code is not shown reply only UNKNOWN. Never guess.\n\n" + body;
			arm.push({ id, prompt, diagnostic: { expected, visible } });
			return { visible, bothVisible, earlierVisible: seen(earlier), finalVisible: seen(final) };
		}
		const before = previous(record), after = current(record);
		return { name: id, before: before.length, after: after.length, requested, earlier, final, expected,
			baseline: probe(before, baseline), candidate: probe(after, candidate) };
	});
	const count = (arm: "baseline" | "candidate") => ({ visible: sizes.filter(s => s[arm].visible).length,
		bothVisible: sizes.filter(s => s[arm].bothVisible).length });
	const visibility = { baseline: count("baseline"), candidate: count("candidate"),
		bothArmsVisible: sizes.filter(s => s.baseline.visible && s.candidate.visible).length,
		gains: sizes.filter(s => !s.baseline.visible && s.candidate.visible).length,
		losses: sizes.filter(s => s.baseline.visible && !s.candidate.visible).length };
	const fixtureHash = createHash("sha256").update(JSON.stringify({ scorerVersion, baseline, candidate, sizes })).digest("hex");
	return { baseline, candidate, sizes, scorerVersion, fixtureHash, visibility };
}

export async function compareLogs(base: string, panel: "logs" | "diagnostics" = "logs") {
	const previous = await import(pathToFileURL(join(base, "src/monitor/log.ts")).href);
	return panel === "diagnostics" ? diagnosticsPanel(previous.renderProcessLog) : logPanel(previous.renderProcessLog);
}
