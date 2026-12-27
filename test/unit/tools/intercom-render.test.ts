import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";

import { initTheme, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";

import { TerminalResultArchive } from "../../../src/results/archive.ts";
import type { TerminalResultInput } from "../../../src/results/types.ts";
import { registerIntercomTool } from "../../../src/tools/intercom-tool.ts";
import { emptyUsage } from "../../../src/engine/stream.ts";
import { InProcessBus } from "../../../src/bus/inproc.ts";

initTheme("dark");

const theme = { fg: (_color: string, value: string) => value, bold: (value: string) => value };

function card(tool: any, result: any, expanded: boolean, context?: any): string {
	return tool.renderResult(JSON.parse(JSON.stringify(result)), { expanded }, theme, context)
		.render(120)
		.map((row: string) => stripVTControlCharacters(row).trimEnd())
		.join("\n");
}

function call(tool: any, args: any, context?: any): string {
	return tool.renderCall(args, theme, context)
		.render(120)
		.map((row: string) => stripVTControlCharacters(row).trimEnd())
		.join("\n");
}

function assertBounded(rendered: string) {
	const rows = rendered.split("\n");
	assert.ok(rows.length <= 6, `collapsed card stays within ~6 rows, got ${rows.length}:\n${rendered}`);
	for (const row of rows) {
		assert.ok(visibleWidth(row) <= 100, `collapsed rows stay within 100 columns, got ${visibleWidth(row)}: ${row}`);
	}
}

/** A real archive over a fake session file; `persistent: false` leaves memory-only receipts. */
function archiveHarness(persistent = true) {
	let seq = 0;
	const archive = new TerminalResultArchive({
		entries: () => [],
		persistent,
		clock: () => 1234,
		makeRef: () => `result:00000000-0000-4000-8000-${(++seq).toString(16).padStart(12, "0")}`,
		append: () => {},
	});
	const save = (originKey: string, body: string, extra: Partial<TerminalResultInput> = {}) => {
		const outcome = archive.save({ originKey, agent: "worker", status: "done", body, provenance: "result-output", ...extra });
		assert.equal(outcome.ok, true, JSON.stringify(outcome));
		return outcome;
	};
	return { archive, save };
}

function toolWith(archive: TerminalResultArchive, tracker: any = { peek: () => undefined, list: () => [], running: () => [] }): { tool: any } {
	let tool: any;
	registerIntercomTool(
		{ registerTool: (definition: unknown) => { tool = definition; }, on: () => () => {} } as unknown as ExtensionAPI,
		{
			tracker,
			completionNotifier: { peekPending: () => [], discard: () => {} },
			intercomNotifier: { discard: () => {} },
			controller: { activePersona: undefined },
			bus: new InProcessBus(),
			SUPERVISOR: "supervisor",
			STALL_FLAG_MS: 90_000,
			missingRunMessage: (id: string) => `missing ${id}`,
			stopAgent: () => false,
			steerAgent: () => false,
			steerRegistry: new Map(),
			stopRequested: new Set(),
			scanForSurrender: () => undefined,
			childUsage: { accountMany: () => emptyUsage() },
			publishPersonaCost: () => {},
			archive: () => archive,
		} as any,
	);
	return { tool };
}

const bigBody = `${"x".repeat(300_000)}MUST-NOT-LEAK-COLLAPSED`;
const pageBody = Array.from({ length: 300 }, (_, i) => `line ${i}: ${"payload-".repeat(4)}`).join("\n");
const wideBody = ("y".repeat(50) + "\n").repeat(400);

test("forget call displays its exact historical run id even when a live id was reused", () => {
	const run = { id: "run-1", agent: "operator", label: "Unrelated-live-agent", status: "running" };
	const { tool } = toolWith(archiveHarness().archive, { peek: () => run, list: () => [run], running: () => [run] });
	const rendered = call(tool, { action: "forget", to: "run-1" });
	assert.match(rendered, /forget.*run-1/);
	assert.doesNotMatch(rendered, /Unrelated-live-agent/);
});

test("intercom target cards show the assigned name without the model", async () => {
	const run = { id: "run-1", agent: "operator", label: "Moss-native-tool-exposure", model: "model-secret", status: "running", task: "inspect", progress: { output: "", turns: 0, tokens: 0 } };
	const { tool } = toolWith(archiveHarness().archive, { peek: () => run, list: () => [run], running: () => [run] });
	const rendered = call(tool, { action: "steer", to: "run-1" });
	assert.match(rendered, /Moss-native-tool-exposure/);
	assert.doesNotMatch(rendered, /model-secret/);
});

test("peek keeps the model only in the full diagnostic, never the compact card", async () => {
	const run = { id: "run-1", agent: "operator", label: "Moss", model: "model-secret", status: "running", task: "inspect", progress: { output: "", turns: 1, tokens: 2 } };
	const { tool } = toolWith(archiveHarness().archive, { peek: () => run, list: () => [run], running: () => [run] });
	const args = { action: "peek" };
	const result = await tool.execute("peek", args, undefined, undefined, {});
	const compact = card(tool, result, false, { args });
	assert.match(compact, /Moss/);
	assert.doesNotMatch(compact, /model-secret/);
	assert.match(card(tool, result, true, { args }), /model-secret/);
});

test("live result keeps observed model only in expanded diagnostics", async () => {
	const run = { id: "run-1", agent: "operator", label: "Moss", model: "provider/model-secret", status: "done", task: "t", progress: { output: "", turns: 1, tokens: 1 }, collected: true, result: { usage: emptyUsage(), ok: true, output: "result body", modelUsed: "provider/model-secret" }, output: "result body" };
	const { tool } = toolWith(archiveHarness().archive, { peek: () => run, list: () => [run], running: () => [], markCollected: () => {} });
	const args = { action: "result", to: "run-1" };
	const result = await tool.execute("r", args, undefined, undefined, {});
	assert.doesNotMatch(card(tool, result, false, { args }), /model-secret/);
	assert.match(card(tool, result, true, { args }), /model-secret/);
});

test("saved result ref renders on Pi and standalone calls without consulting the live tracker", async () => {
	const h = archiveHarness();
	const saved = h.save("activation/stored", "archived report body");
	let trackerLookups = 0;
	const { tool } = toolWith(h.archive, {
		peek: () => { trackerLookups++; throw new Error("archive refs are not live run ids"); },
		list: () => [], running: () => [],
	});
	const args = { action: "result", ref: saved.ref };
	const context = { args, state: {}, isPartial: false, isError: false };
	const piCall = call(tool, args, context);
	assert.match(piCall, new RegExp(saved.ref), `Pi's regular call card must show the archive ref: ${piCall}`);
	assert.match(call(tool, args), new RegExp(saved.ref), "standalone call rendering also shows the archive ref");
	assert.ok(visibleWidth(piCall) <= 100, "the ref call card stays within the collapsed-card width");
	const hostileCall = call(tool, { action: "result", ref: `${saved.ref}\u001b[31m${"x".repeat(100)}` });
	assert.match(hostileCall, new RegExp(saved.ref), "the bounded ref keeps its identifying prefix");
	assert.doesNotMatch(hostileCall, /\u001b/, "model-authored ref text cannot add terminal control sequences");
	assert.ok(visibleWidth(hostileCall) <= 100, "hostile ref text remains bounded to the call-card width");

	const outcome = await tool.execute("saved", args, undefined, undefined, {});
	const restored = JSON.parse(JSON.stringify(outcome));
	assert.match(card(tool, restored, false, context), /archived report body/, "the stored page remains readable after result serialization");
	assert.match(card(tool, restored, true, context), /archived report body/, "expanded stored rendering uses its retained page, not a tracker lookup");
	assert.equal(trackerLookups, 0, "saved refs never bind to current run IDs or aliases");
});

test("intercom schema teaches exact bus handles and run-id routing, each in one place", () => {
	const { tool } = toolWith(archiveHarness().archive);
	assert.match(tool.description, /`send` leaves a running worker a note \(its handle is in `list`\)/);
	assert.match(tool.description, /archived report.*result:<UUID>.*ref/i);
	assert.match(tool.parameters.properties.ref.description, /archived report.*not a run id/i);
	const to = tool.parameters.properties.to.description;
	assert.match(to, /exact run id.*a displayed alias is a label, not a route/i);
	assert.match(to, /send: exact bus handle from `list`/);
	// Which workers can contact the supervisor is said where it matters: the hint on `list` when coaching is off.
	assert.doesNotMatch(tool.description, /coaching|broker/i);
});

test("critic review and round count remain visible in compact listings and saved pages", async () => {
	const h = archiveHarness();
	const { tool } = toolWith(h.archive);
	const saved = h.save("activation/review", "final answer", {
		label: "council critic-loop", status: "done", criticReview: { status: "approved", rounds: 2 },
	});
	for (const args of [
		{ action: "results" },
		{ action: "result", ref: saved.ref, limit: 2 },
		{ action: "result", ref: saved.ref, offset: "final answer".length },
	]) {
		const response = await tool.execute("review", args, undefined, undefined, {});
		const compact = card(tool, response, false, { args });
		assert.match(compact, /Critic review: approved · rounds: 2/);
		assertBounded(compact);
		const full = card(tool, response, true, { args }).replace(/\s+/g, " ");
		assert.match(full, /Critic review: approved · rounds: 2/);
		assert.match(full, /\bdone\b/);
	}
});

test("results collapsed: compact purpose line with the retained count, then a bounded listing", async () => {
	const h = archiveHarness();
	for (let i = 0; i < 25; i++) h.save(`activation/r-${i}`, `report ${i}`);
	const { tool } = toolWith(h.archive);
	const result = await tool.execute("l", { action: "results", limit: 50 }, undefined, undefined, {});
	assert.equal(result.isError, false);
	const before = JSON.stringify(result);
	const collapsed = card(tool, result, false, {
		args: { action: "results" }, isError: false,
		keyText: () => "alt+e", keyHint: (_id: string, description: string) => `alt+e ${description}`,
	});
	assert.match(collapsed, /^results · 25 retained/, `purpose line names the count:\n${collapsed}`);
	assert.match(collapsed, /alt\+e to expand/, "archive listing uses the host-injected configured keybinding");
	assert.doesNotMatch(collapsed, /ctrl\+o/);
	assert.match(collapsed, /result:.*000000000001 · worker · done/, "the bounded listing preview starts with the first entry");
	assert.match(collapsed, /expand/i, "hidden entries advertise expansion");
	assert.doesNotMatch(collapsed, /report 24|000000000019/, "entries beyond the preview stay hidden, not dumped");
	assertBounded(collapsed);
	assert.equal(JSON.stringify(result), before, "rendering never mutates the persisted result");
	const expanded = card(tool, result, true, { args: { action: "results" }, isError: false });
	assert.match(expanded, /Saved terminal reports \(not live workers\):/, "expansion keeps the complete listing");
	assert.match(expanded, /000000000019 · worker · done · session-entry/, "expansion shows the last entry");
	assert.doesNotMatch(expanded, /expand/i);
	assertBounded.length; // (expanded intentionally unbounded in rows; width guard below)
	for (const row of expanded.split("\n")) assert.ok(visibleWidth(row) <= 100, `expanded rows stay within 100 columns: ${row}`);
});

test("results collapsed: paging flag and truncated-entry count stay visible without expanding", async () => {
	const h = archiveHarness();
	for (let i = 0; i < 25; i++) h.save(`activation/r-${i}`, `report ${i}`);
	h.save("activation/big", bigBody);
	const { tool } = toolWith(h.archive);
	const first = await tool.execute("p1", { action: "results" }, undefined, undefined, {});
	assert.equal(first.details.results.length, 20);
	const collapsed = card(tool, first, false, { args: { action: "results" }, isError: false });
	assert.match(collapsed, /^results · 20 retained · next page: cursor \d+/, `purpose line carries the paging flag:\n${collapsed}`);
	assert.match(collapsed, /expand/i);
	const rest = await tool.execute("p2", { action: "results", cursor: first.details.nextCursor }, undefined, undefined, {});
	assert.equal(rest.details.results.length, 6);
	const tail = card(tool, rest, false, { args: { action: "results" }, isError: false });
	assert.match(tail, /^results · 6 retained · 1 truncated/, `a truncated page entry is counted on the purpose line:\n${tail}`);
	assert.doesNotMatch(tail, /next page: cursor/, "a final page advertises no further cursor");
});

test("result ref collapsed: purpose line carries ref, page position and honesty flags", async () => {
	const h = archiveHarness();
	const saved = h.save("activation/page", pageBody);
	const wide = h.save("activation/wide", wideBody);
	const { tool } = toolWith(h.archive);
	const result = await tool.execute("p", { action: "result", ref: saved.ref, limit: 16_000 }, undefined, undefined, {});
	assert.equal(result.isError, false);
	const before = JSON.stringify(result);
	const collapsed = card(tool, result, false, { args: { action: "result", ref: saved.ref }, isError: false });
	assert.match(collapsed, new RegExp(`^result · ${saved.ref} · UTF-16 0–12789/12789`), `purpose line names ref and honest zero-based range:\n${collapsed}`);
	assert.match(collapsed, /line 0: payload/, "the fenced page start is previewed");
	assert.match(collapsed, /expand/i, "the hidden page body advertises expansion");
	assert.doesNotMatch(collapsed, /line 299/, "the rest of the page stays hidden, not dumped");
	assertBounded(collapsed);
	assert.equal(JSON.stringify(result), before, "rendering never mutates the persisted result");
	// A true 16k-unit page over a larger stored body: position reads against the stored body.
	const paged = await tool.execute("p2", { action: "result", ref: wide.ref, limit: 16_000 }, undefined, undefined, {});
	assert.equal(paged.details.nextOffset, 16_000);
	const pagedCard = card(tool, paged, false, { args: { action: "result", ref: wide.ref }, isError: false });
	assert.match(pagedCard, new RegExp(`^result · ${wide.ref} · UTF-16 0–16000/20400`), `paged purpose line:\n${pagedCard}`);
	assertBounded(pagedCard);
	assert.match(pagedCard, /expand/i);
});

test("collapsed lists and empty archived pages disclose a changed export without relying on prose", async () => {
	const h = archiveHarness();
	const { tool } = toolWith(h.archive);
	for (let i = 0; i < 4; i++) h.save("plain" + i, "done");
	const saved = h.save("changed", "", { verification: { command: "npm test", cwd: "/tmp/held", status: "passed", exitCode: 0,
		output: "looks good", durationMs: 8, outputTruncated: false, baseCommit: "2".repeat(40),
		inputPatchSha256: "3".repeat(64), exportPatchSha256: "4".repeat(64) } });
	for (const args of [{ action: "results" }, { action: "result", ref: saved.ref }]) {
		const result = await tool.execute("r", args, undefined, undefined, {});
		const view = card(tool, result, false, { args, isError: false });
		assert.match(view, /export needs recheck/i);
		assert.doesNotMatch(view, /looks good/);
		assertBounded(view);
	}
});

test("result ref collapsed: truncated and memory-only receipts are flagged on the purpose line", async () => {
	const h = archiveHarness(false);
	const saved = h.save("activation/big", bigBody);
	const { tool } = toolWith(h.archive);
	const result = await tool.execute("p", { action: "result", ref: saved.ref, offset: 254_000, limit: 16_000 }, undefined, undefined, {});
	assert.equal(result.isError, false);
	const collapsed = card(tool, result, false, { args: { action: "result", ref: saved.ref }, isError: false });
	assert.match(collapsed, /UTF-16 254000–262144\/262144/, `page position reads against the stored body:\n${collapsed}`);
	assert.match(collapsed, /truncated/, "a truncated archive body is flagged collapsed, not only expanded");
	assert.match(collapsed, /memory-only/, "a non-durable receipt is flagged collapsed");
	assert.match(collapsed, /warnings:/, "archive warnings stay visible even when all honesty flags are present");
	assertBounded(collapsed);
	assert.doesNotMatch(collapsed, /MUST-NOT-LEAK-COLLAPSED/);
});

test("result ref collapsed: empty and surrogate-safe pages show zero-based UTF-16 ranges", async () => {
	const h = archiveHarness();
	const empty = h.save("activation/empty", "");
	const emoji = h.save("activation/emoji", "a😀b");
	const { tool } = toolWith(h.archive);
	const emptyResult = await tool.execute("empty", { action: "result", ref: empty.ref }, undefined, undefined, {});
	const emptyCard = card(tool, emptyResult, false, { args: { action: "result", ref: empty.ref }, isError: false });
	assert.match(emptyCard, new RegExp(`^result · ${empty.ref} · UTF-16 0–0/0`));
	assertBounded(emptyCard);

	const first = await tool.execute("first", { action: "result", ref: emoji.ref, limit: 2 }, undefined, undefined, {});
	assert.equal(first.details.offset, 0);
	assert.equal(first.details.nextOffset, 1, "the first page ends before the surrogate pair");
	assert.equal(first.content[0].text.isWellFormed(), true, "the rendered page never contains an unpaired surrogate");
	const firstCard = card(tool, first, false, { args: { action: "result", ref: emoji.ref }, isError: false });
	assert.match(firstCard, new RegExp(`^result · ${emoji.ref} · UTF-16 0–1/4`));
	assertBounded(firstCard);

	const second = await tool.execute("second", { action: "result", ref: emoji.ref, offset: first.details.nextOffset, limit: 2 }, undefined, undefined, {});
	assert.equal(second.details.offset, 1);
	assert.equal(second.details.nextOffset, 3, "the next page advances past both surrogate code units");
	assert.match(card(tool, second, false, { args: { action: "result", ref: emoji.ref }, isError: false }), new RegExp(`UTF-16 1–3/4`));
});

test("empty archive pages retain terminal failures and their fenced diagnostics", async () => {
	const h = archiveHarness();
	const { tool } = toolWith(h.archive);
	for (const body of ["", "partial report"]) {
		const saved = h.save(`activation/failed-${body.length}`, body,
			{ status: "failed", error: "Provider authorization failed" });
		const args = { action: "result", ref: saved.ref, offset: body.length };
		const outcome = await tool.execute("failure-page", args, undefined, undefined, {});
		assert.equal(outcome.isError, false, "reading a failed worker's report still succeeds");
		const collapsed = card(tool, outcome, false, { args, isError: false });
		assert.match(collapsed, /Failure detail:/);
		assert.match(collapsed, /> Provider authorization failed/, "the retained error stays quoted and visible without expansion");
		assert.doesNotMatch(collapsed, /\(empty page\)/, "an empty body must not conceal the failure detail");
		assertBounded(collapsed);
	}
});

test("result ref expanded: the page renders literally through the shared renderer, complete and sanitized", async () => {
	const h = archiveHarness();
	const saved = h.save("activation/page", pageBody);
	const { tool } = toolWith(h.archive);
	const result = await tool.execute("p", { action: "result", ref: saved.ref, limit: 16_000 }, undefined, undefined, {});
	const expanded = card(tool, result, true, { args: { action: "result", ref: saved.ref }, isError: false });
	assert.match(expanded, new RegExp(`${saved.ref} · done · session-entry`), "the archive receipt header is kept");
	assert.match(expanded, /> line 0: payload/, "the untrusted quote fence stays literal, never re-rendered as Markdown blockquote");
	assert.match(expanded, /Page offset 0; 12789 UTF-16 units; end of stored body\./, "the paging diagnostics stay literal");
	assert.match(expanded, /line 299/, "expansion shows the complete page");
	assert.doesNotMatch(expanded, /expand/i);
	assert.doesNotMatch(expanded, /^│/m, "no Markdown blockquote artifacts on a listing/diagnostic page");
	// Bounded-page rule: the payload body is never duplicated into details metadata.
	assert.doesNotMatch(JSON.stringify(result.details), /line 7: payload/);
});

test("archive failure views stay literal, bounded and error-headed", async () => {
	const h = archiveHarness();
	const saved = h.save("activation/one", "small");
	const { tool } = toolWith(h.archive);
	const miss = await tool.execute("m", { action: "result", ref: "result:ffffffff-ffff-4fff-8fff-ffffffffffff" }, undefined, undefined, {});
	assert.equal(miss.isError, true);
	const missCard = card(tool, miss, false, { args: { action: "result" }, isError: true });
	assert.match(missCard, /^failed\n/);
	assert.match(missCard, /unavailable/);
	assertBounded(missCard);
	const rejected = await tool.execute("b", { action: "result", ref: saved.ref, collect: true }, undefined, undefined, {});
	assert.equal(rejected.isError, true);
	const rejectedCard = card(tool, rejected, false, { args: { action: "result" }, isError: true });
	assert.match(rejectedCard, /^failed\n/);
	assert.match(rejectedCard, /to and collect are live-only/);
	assertBounded(rejectedCard);
	const badCursor = await tool.execute("c", { action: "results", cursor: 999_999 }, undefined, undefined, {});
	assert.equal(badCursor.isError, true);
	const badCursorCard = card(tool, badCursor, false, { args: { action: "results" }, isError: true });
	assert.match(badCursorCard, /^failed\n/);
	assert.match(badCursorCard, /Invalid result list cursor or limit/);
	assertBounded(badCursorCard);
});

test("a live collect acknowledgment keeps its report rendering and never regresses to archive chrome", async () => {
	let tool: any;
	const tracker: any = {
		peek: (id: string) => ({
			id, agent: "worker", status: "done", task: "t", progress: { output: "", turns: 1, tokens: 1 },
			collected: true, result: { usage: emptyUsage(), ok: true, output: "final report body" }, output: "final report body",
		}),
		list: () => [], running: () => [], markCollected: () => {},
	};
	registerIntercomTool(
		{ registerTool: (definition: unknown) => { tool = definition; }, on: () => () => {} } as unknown as ExtensionAPI,
		{
			tracker,
			completionNotifier: { peekPending: () => [], discard: () => {} },
			intercomNotifier: { discard: () => {} },
			controller: { activePersona: undefined },
			bus: new InProcessBus(),
			SUPERVISOR: "supervisor",
			STALL_FLAG_MS: 90_000,
			missingRunMessage: (id: string) => `missing ${id}`,
			stopAgent: () => false,
			steerAgent: () => false,
			steerRegistry: new Map(),
			stopRequested: new Set(),
			scanForSurrender: () => undefined,
			childUsage: { accountMany: () => emptyUsage() },
			publishPersonaCost: () => {},
		} as any,
	);
	const result = await tool.execute("c", { action: "result", to: "run-1", collect: true }, undefined, undefined, {});
	assert.equal(result.isError, false);
	const collapsed = card(tool, result, false, { args: { action: "result", to: "run-1" }, isError: false });
	assert.match(collapsed, /^run-1 \(worker\) · done/, "the live receipt keeps its run purpose line");
	assert.match(collapsed, /final report body/, "the report body is previewed");
	assertBounded(collapsed);
	assert.doesNotMatch(JSON.stringify(result.details), /final report body/, "no report body hidden in details");
});
