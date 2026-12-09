import { test } from "node:test";
import assert from "node:assert/strict";

import { applyEvent, createLineReader, createStreamState, emptyUsage, READ_EVENTS, snapshot } from "../../../src/engine/stream.ts";

/** Feed chunks to a fresh reader: the lines it returned, what it left unterminated, and its flags per chunk. */
function readLines(chunks: string[], maxLineChars = 1_000): { lines: string[]; rest: string; overflow: boolean[]; skipped: boolean[] } {
	const reader = createLineReader(maxLineChars);
	const fed = chunks.map((chunk) => reader.feed(chunk));
	return { lines: fed.flatMap((each) => each.lines), rest: reader.end(), overflow: fed.map((each) => each.overflow), skipped: fed.map((each) => each.skipped) };
}
const linesOf = (chunks: string[]): { lines: string[]; rest: string } => { const { lines, rest } = readLines(chunks); return { lines, rest }; };

test("only validated assistant message_end effort is observed; it is not provider cognition", () => {
	const state = createStreamState();
	const emit = (role: string, thinkingLevel: unknown, type = "message_end") => applyEvent(state, { type, message: { role, thinkingLevel, content: [] } });
	for (const thinkingLevel of ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const) {
		emit("assistant", thinkingLevel);
		assert.equal(state.thinkingEffective, thinkingLevel);
	}
	emit("user", "off");
	emit("assistant", "off", "message_update");
	assert.equal(state.thinkingEffective, "max", "non-final and non-assistant fields cannot forge an observation");
	for (const value of [undefined, null, "adaptive", "HIGH", 7, ["high"]]) {
		emit("assistant", value);
		assert.ok(!("thinkingEffective" in state), "an unknown final effort is not inferred from a prior message");
	}
});

test("the line reader buffers partial lines across chunks", () => {
	assert.deepEqual(linesOf(["a\nb\nc"]), { lines: ["a", "b"], rest: "c" });
	assert.deepEqual(linesOf(["x", "y\nz"]), { lines: ["xy"], rest: "z" });
	assert.deepEqual(linesOf(["no newline"]), { lines: [], rest: "no newline" });
	assert.deepEqual(linesOf(["a\n"]), { lines: ["a"], rest: "" });
	assert.deepEqual(linesOf(["buf", ""]), { lines: [], rest: "buf" }, "an empty chunk changes nothing");
	assert.deepEqual(linesOf(["a\n\nb"]), { lines: ["a", ""], rest: "b" }, "consecutive newlines yield an empty line");
});

test("the line reader drops every event the engine does not read, at any size and under any chunking", () => {
	// pi repeats the turn's messages in turn_end and the whole run's in agent_end: lines that grow
	// with the run. A long run's agent_end passed the old 1 MiB limit and failed a finished leg.
	const kept = [
		'{"type":"message_end","message":{"role":"assistant"}}',
		'{"type":"tool_execution_update","toolCallId":"call-1"}',
		"not json",
		// A line that does not say what it is at its head is read whole, never dropped unseen.
		'{"message":{"role":"assistant"},"type":"message_end"}',
		'{ "type":"agent_end"}',
		'{"type":"Agent_End"}',
		`{"type":"${"z".repeat(49)}"}`,
	];
	const dropped = [
		'{"type":"turn_end","message":{"role":"assistant"},"toolResults":[]}',
		`{"type":"agent_end","messages":["${"m".repeat(700)}"]}`,
		'{"type":"turn_start"}',
		'{"type":"session","version":3}',
		'{"type":"message_endx"}',
		`{"type":"an_event_pi_adds_later","messages":["${"m".repeat(300)}"]}`,
	];
	const order = [kept[0], dropped[0], kept[1], dropped[2], kept[2], dropped[1], kept[3], dropped[3], kept[4], dropped[4], kept[5], dropped[5], kept[6], dropped[0]];
	const stream = order.map((line) => `${line}\r\n`).join("");
	const limit = 80; // far below the 700-character agent_end, above every line the engine reads
	for (let size = 1; size <= stream.length; size++) {
		const chunks: string[] = [];
		for (let at = 0; at < stream.length; at += size) chunks.push(stream.slice(at, at + size));
		const read = readLines(chunks, limit);
		assert.deepEqual({ lines: read.lines, rest: read.rest, overflow: read.overflow.includes(true) }, { lines: kept, rest: "", overflow: false }, `chunks of ${size}`);
	}
	// A chunk that lies wholly inside a dropped line is not output: the engine's idle window ignores it.
	const head = '{"type":"agent_end","messages":["';
	assert.deepEqual(readLines([head, "mmm", "mmm", `"]}\n{"type":"turn_start"}\n`]).skipped, [false, true, true, false]);
});

test("the line reader reports an unterminated line once it passes the limit", () => {
	assert.deepEqual(readLines(["12345", "67890", "1"], 10), { lines: [], rest: "", overflow: [false, false, true], skipped: [false, false, false] }, "the flood is dropped, not kept");
	// A line that ends within the limit resets the count; a complete line is returned whatever its size.
	assert.deepEqual(readLines(["12345678\n1234", "567890", `${"x".repeat(50)}\n`], 10), { lines: ["12345678", `1234567890${"x".repeat(50)}`], rest: "", overflow: [false, false, false], skipped: [false, false, false] });
});

test("applyEvent and the line reader agree on the six events the engine reads", () => {
	assert.deepEqual([...READ_EVENTS].sort(), ["message_end", "message_start", "message_update", "tool_execution_end", "tool_execution_start", "tool_execution_update"]);
	const assistant = { role: "assistant", content: [{ type: "text", text: "answer" }], model: "stub/model", stopReason: "end", usage: { input: 3, output: 4, totalTokens: 7 } };
	const toolResult = { role: "toolResult", toolCallId: "call-1", toolName: "read", content: [], usage: { input: 5, output: 6 } };
	// Every other event pi's session emits, and one it does not emit yet, with payloads that would count if read.
	const others = ["session", "agent_start", "agent_end", "agent_settled", "turn_start", "turn_end", "queue_update", "entry_appended", "compaction_start", "compaction_end",
		"session_info_changed", "thinking_level_changed", "auto_retry_start", "auto_retry_end", "summarization_retry_scheduled", "bash_execution_update", "an_event_pi_adds_later"];
	for (const type of others) {
		const state = createStreamState();
		const event = { type, toolCallId: "call-1", toolName: "read", message: assistant, messages: [assistant, toolResult], toolResults: [toolResult], entry: { type: "message", message: assistant } };
		assert.equal(applyEvent(state, event), undefined, type);
		assert.deepEqual(snapshot(state), snapshot(createStreamState()), type);
		assert.deepEqual({ usage: state.usage, saw: state.sawAssistant, stop: state.stopReason }, { usage: emptyUsage(), saw: false, stop: undefined }, type);
		assert.deepEqual(readLines([`${JSON.stringify(event)}\n`]).lines, [], `${type} is dropped at the door`);
	}
	// A whole run reaches the same state whether every line is applied or only those the reader returns.
	const run = [
		{ type: "session", version: 3 }, { type: "agent_start" }, { type: "turn_start" },
		{ type: "message_start", message: { role: "assistant", content: [] } },
		{ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "work" } },
		{ type: "message_end", message: { ...assistant, content: [{ type: "toolCall", id: "call-1", name: "read", arguments: {} }], stopReason: "toolUse" } },
		{ type: "tool_execution_start", toolCallId: "call-1", toolName: "read", args: { path: "a.md" } },
		{ type: "tool_execution_update", toolCallId: "call-1", toolName: "read", args: {}, partialResult: { content: [] } },
		{ type: "tool_execution_end", toolCallId: "call-1", toolName: "read", result: toolResult, isError: false },
		{ type: "message_start", message: toolResult }, { type: "message_end", message: toolResult },
		{ type: "turn_end", message: assistant, toolResults: [toolResult] }, { type: "turn_start" },
		{ type: "message_end", message: assistant },
		{ type: "turn_end", message: assistant, toolResults: [] }, { type: "agent_end", messages: [assistant, toolResult, assistant] },
	];
	const applied = createStreamState();
	for (const event of run) applyEvent(applied, event);
	const read = createStreamState();
	for (const line of readLines([run.map((event) => `${JSON.stringify(event)}\n`).join("")], 1_000_000).lines) applyEvent(read, JSON.parse(line));
	assert.deepEqual({ view: snapshot(read), usage: read.usage, stop: read.stopReason }, { view: snapshot(applied), usage: applied.usage, stop: applied.stopReason });
	assert.deepEqual({ output: read.output, turns: read.usage.turns, input: read.usage.input }, { output: "answer", turns: 2, input: 11 }, "the run was read, not skipped");
	// A read event that does not open with its type is still read: only a declared foreign type is dropped.
	const late = createStreamState();
	for (const line of readLines([`${JSON.stringify({ message: assistant, type: "message_end" })}\n`]).lines) applyEvent(late, JSON.parse(line));
	assert.equal(late.output, "answer");
});

test("applyEvent captures the current tool as activity, and clears it when the tool ends", () => {
	const st = createStreamState();
	applyEvent(st, { type: "tool_execution_start", toolName: "grep", args: { pattern: "TODO", path: "src/" } });
	assert.match(st.activity ?? "", /grep/);
	assert.match(snapshot(st).activity ?? "", /grep/);
	applyEvent(st, { type: "tool_execution_end", toolName: "grep", result: {}, isError: false });
	assert.equal(st.activity, undefined, "activity clears when the tool ends");
});

test("tool lifecycle dedupe stays bounded without evicting a still-active call", () => {
	const st = createStreamState();
	const cacheMax = 1_024;
	assert.deepEqual(
		applyEvent(st, { type: "tool_execution_start", toolCallId: "active", toolName: "read", args: {} }),
		{ phase: "start", callId: "active", name: "read" },
	);
	for (let i = 0; i < cacheMax + 32; i++) {
		const callId = `done-${i}`;
		applyEvent(st, { type: "tool_execution_start", toolCallId: callId, toolName: "read", args: {} });
		applyEvent(st, { type: "tool_execution_end", toolCallId: callId, toolName: "read", result: {}, isError: false });
	}

	assert.ok((st.seenToolStarts?.size ?? 0) <= cacheMax, "completed start ids are retained only in a bounded cache");
	assert.ok((st.seenToolEnds?.size ?? 0) <= cacheMax, "completed end ids are retained only in a bounded cache");
	assert.equal(
		applyEvent(st, { type: "tool_execution_start", toolCallId: "active", toolName: "read", args: {} }),
		undefined,
		"cache churn must not forget an active call and re-emit its duplicate start",
	);
	assert.deepEqual(
		applyEvent(st, { type: "tool_execution_end", toolCallId: "active", toolName: "read", result: {}, isError: false }),
		{ phase: "end", callId: "active", name: "read", failed: false },
		"the original active call still completes normally after cache churn",
	);
});

test("applyEvent accumulates assistant text, usage, model, and stop reason", () => {
	const s = createStreamState();
	applyEvent(s, {
		type: "message_end",
		message: {
			role: "assistant",
			content: [{ type: "text", text: "hello world" }],
			usage: { input: 10, output: 5, cacheRead: 2, cacheWrite: 1, cost: { total: 0.01 }, totalTokens: 100 },
			model: "prov/m",
			stopReason: "end",
		},
	});
	assert.equal(s.output, "hello world");
	assert.equal(s.usage.input, 10);
	assert.equal(s.usage.output, 5);
	assert.equal(s.usage.cacheRead, 2);
	assert.equal(s.usage.cacheWrite, 1);
	assert.equal(s.usage.cost, 0.01);
	assert.equal(s.usage.contextTokens, 100);
	assert.equal(s.usage.turns, 1);
	assert.equal(s.model, "prov/m");
	assert.equal(s.stopReason, "end");
	assert.equal(s.sawAssistant, true);
});

test("a settled tool result adds its billed usage once and preserves the assistant's turn and context", () => {
	for (const isError of [false, true]) {
		const state = createStreamState();
		applyEvent(state, { type: "message_end", message: {
			role: "assistant", content: [{ type: "text", text: "checking" }], model: "worker",
			thinkingLevel: "high", stopReason: "toolUse", usage: { input: 5, output: 3, totalTokens: 8 },
		} });
		const toolResult = {
			role: "toolResult", toolCallId: "outer", toolName: "codemode", isError,
			content: [{ type: "text", text: "nested model output" }],
			usage: { input: 12, output: 88, reasoning: 10, imageOutput: 74,
				cacheRead: 6, cacheWrite: 2, totalTokens: 108, cost: { total: 0.03 } },
		};
		// Pi includes nested tool charges on the outer result, after their own lifecycle events.
		applyEvent(state, { type: "tool_execution_end", parentToolCallId: "outer", toolCallId: "outer/1",
			toolName: "nested", result: { usage: { input: 6 } }, isError });
		applyEvent(state, { type: "tool_execution_end", toolCallId: "outer", toolName: "codemode", result: toolResult, isError });
		applyEvent(state, { type: "message_start", message: toolResult });
		applyEvent(state, { type: "message_end", message: toolResult });
		applyEvent(state, { type: "message_end", message: { role: "toolResult", toolCallId: "read", toolName: "read", content: [] } });
		assert.deepEqual(state.usage, { input: 17, output: 91, cacheRead: 6, cacheWrite: 2, cost: 0.03, contextTokens: 8, turns: 1 });
		assert.equal(state.output, "checking");
		assert.equal(state.model, "worker");
		assert.equal(state.thinkingEffective, "high");
		assert.equal(state.stopReason, "toolUse");
	}
});

test("invalid usage fields from a tool cannot credit back or poison the leg's counters", () => {
	const state = createStreamState();
	applyEvent(state, { type: "message_end", message: {
		role: "toolResult", toolCallId: "bad", toolName: "custom", content: [],
		usage: { input: -100, output: 2, cacheRead: NaN, cacheWrite: Infinity, cost: { total: -1 } },
	} });
	assert.deepEqual(state.usage, { ...emptyUsage(), output: 2 });
	assert.equal(state.sawAssistant, false);
});

test("applyEvent sums usage across turns; output is the last assistant text; model sticks", () => {
	const s = createStreamState();
	applyEvent(s, {
		type: "message_end",
		message: { role: "assistant", content: [{ type: "text", text: "first" }], usage: { input: 3 }, model: "m1" },
	});
	applyEvent(s, {
		type: "message_end",
		message: { role: "assistant", content: [{ type: "text", text: "second" }], usage: { input: 4 }, model: "m2" },
	});
	assert.equal(s.output, "second");
	assert.equal(s.usage.input, 7);
	assert.equal(s.usage.turns, 2);
	assert.equal(s.model, "m1", "first model wins");
});

test("applyEvent does not overwrite output for a toolCall-only assistant message", () => {
	const s = createStreamState();
	applyEvent(s, {
		type: "message_end",
		message: { role: "assistant", content: [{ type: "text", text: "answer" }] },
	});
	applyEvent(s, {
		type: "message_end",
		message: { role: "assistant", content: [{ type: "toolCall", name: "read", arguments: {} }] },
	});
	assert.equal(s.output, "answer");
	assert.equal(s.usage.turns, 2);
});

test("applyEvent captures error stop reason and message", () => {
	const s = createStreamState();
	applyEvent(s, {
		type: "message_end",
		message: { role: "assistant", content: [], stopReason: "error", errorMessage: "boom" },
	});
	assert.equal(s.stopReason, "error");
	assert.equal(s.errorMessage, "boom");
});

test("message_update streams the in-progress text live (partial), cleared when the message ends", () => {
	const s = createStreamState();
	applyEvent(s, { type: "message_update", message: { role: "assistant", content: [{ type: "text", text: "Three facts clo" }] } });
	assert.match(snapshot(s).output, /Three facts clo/, "partial text is visible mid-generation");
	applyEvent(s, { type: "message_update", message: { role: "assistant", content: [{ type: "text", text: "Three facts close this" }] } });
	assert.match(snapshot(s).output, /Three facts close this/, "partial grows as more streams in");
	applyEvent(s, { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Three facts close this decisively." }] } });
	assert.match(snapshot(s).output, /decisively/);
	assert.equal(s.partial, "", "partial clears once the message completes (it's now in the transcript)");
});

test("message_update shows thinking while there is no answer text yet", () => {
	const s = createStreamState();
	applyEvent(s, { type: "message_update", message: { role: "assistant", content: [{ type: "thinking", thinking: "Let me weigh JSON vs YAML…" }] } });
	assert.match(snapshot(s).output, /weigh JSON vs YAML/, "reasoning is surfaced so a thinking agent isn't a mute 'waiting'");
});

test("message_update keeps reasoning AND answer visible together — new text doesn't erase the thinking", () => {
	const s = createStreamState();
	applyEvent(s, {
		type: "message_update",
		message: {
			role: "assistant",
			content: [
				{ type: "thinking", thinking: "weighing the options" },
				{ type: "text", text: "the answer is json" },
			],
		},
	});
	const out = snapshot(s).output;
	assert.match(out, /weighing the options/, "reasoning stays visible");
	assert.match(out, /the answer is json/, "answer is visible too");
});

test("the transcript keeps a completed message's REASONING too — message_end must not wipe it", () => {
	// The f9 'overwrites itself' bug: partial (thinking) cleared on message_end and only
	// the text was folded, so a tool/thinking-heavy agent's view kept losing content.
	const s = createStreamState();
	applyEvent(s, {
		type: "message_end",
		message: {
			role: "assistant",
			content: [
				{ type: "thinking", thinking: "let me check the parser first" },
				{ type: "text", text: "found it in parse()" },
			],
		},
	});
	const out = snapshot(s).output;
	assert.match(out, /let me check the parser first/, "the reasoning survives the message end");
	assert.match(out, /found it in parse\(\)/);
	assert.equal(s.output, "found it in parse()", "the returned answer is still just the text");
});

test("the transcript logs tool calls chronologically (⚙ lines) so tool-heavy stretches stay visible", () => {
	const s = createStreamState();
	applyEvent(s, { type: "message_end", message: { role: "assistant", content: [{ type: "thinking", thinking: "scan the sources" }] } });
	applyEvent(s, { type: "tool_execution_start", toolName: "grep", args: { pattern: "TODO" } });
	applyEvent(s, { type: "tool_execution_end", toolName: "grep", result: {}, isError: false });
	applyEvent(s, { type: "tool_execution_start", toolName: "read", args: { path: "src/x.ts" } });
	applyEvent(s, { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "3 TODOs found" }] } });
	const out = snapshot(s).output;
	const order = [out.indexOf("scan the sources"), out.indexOf("⚙ grep TODO"), out.indexOf("⚙ read src/x.ts"), out.indexOf("3 TODOs found")];
	assert.ok(order.every((i) => i >= 0), `all steps present in: ${out}`);
	assert.deepEqual([...order].sort((a, b) => a - b), order, "the log reads in chronological order");
});

test("the transcript is bounded — a very long run trims the OLD head, keeping the live tail", () => {
	const s = createStreamState();
	for (let i = 0; i < 300; i++) {
		applyEvent(s, { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: `msg ${i} ${"x".repeat(1000)}` }] } });
	}
	assert.ok(s.transcript.length < 250_000, `transcript stays bounded (got ${s.transcript.length})`);
	assert.match(s.transcript, /earlier output trimmed/);
	assert.match(s.transcript, /msg 299/, "the newest content is kept");
	assert.doesNotMatch(s.transcript, /msg 0 /, "the oldest content was trimmed");
});

test("snapshot accumulates a transcript of assistant messages (live view), while state.output stays the last", () => {
	const s = createStreamState();
	applyEvent(s, { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "first message" }] } });
	applyEvent(s, { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "second message" }] } });
	// The live snapshot must show BOTH messages (the user reads the progression in f9),
	// not just the latest — a new message must not erase the previous one.
	assert.match(snapshot(s).output, /first message/);
	assert.match(snapshot(s).output, /second message/);
	// The final answer (used for the returned result) is still the last text only.
	assert.equal(s.output, "second message");
});

test("snapshot exposes a compact progress view of the accumulating state", () => {
	const s = createStreamState();
	applyEvent(s, {
		type: "message_end",
		message: { role: "assistant", content: [{ type: "text", text: "partial" }], usage: { input: 4, output: 2 } },
	});
	const snap = snapshot(s);
	assert.equal(snap.output, "partial");
	assert.equal(snap.turns, 1);
	assert.equal(snap.tokens, 6);
});

test("snapshot copies separate usage counters without changing aggregate tokens", () => {
	const state = createStreamState();
	applyEvent(state, {
		type: "message_end",
		message: { role: "assistant", usage: { input: 123_000, output: 6_200, cacheRead: 2_400_000, cacheWrite: 500, cost: { total: 0.42 }, totalTokens: 99 } },
	});
	const first = snapshot(state);
	const expected = { input: 123_000, output: 6_200, cacheRead: 2_400_000, cacheWrite: 500, cost: 0.42, contextTokens: 99, turns: 1 };
	assert.deepEqual(first.usage, expected);
	assert.notEqual(first.usage, state.usage, "the mutable accumulator must not escape");
	assert.equal(first.tokens, 129_200, "aggregate excludes cache counters as before");
	applyEvent(state, { type: "message_end", message: { role: "assistant", usage: { input: 10, output: 5 } } });
	assert.deepEqual(first.usage, expected, "later events cannot mutate an earlier snapshot");
	assert.deepEqual(snapshot(state).usage, state.usage);
	assert.equal(snapshot(state).tokens, 129_215);
});

test("applyEvent ignores non-message_end events, non-assistant roles, and malformed input", () => {
	const s = createStreamState();
	applyEvent(s, { type: "turn_start" });
	applyEvent(s, { type: "message_end", message: { role: "user", content: [{ type: "text", text: "hi" }] } });
	applyEvent(s, "garbage");
	applyEvent(s, null);
	assert.equal(s.output, "");
	assert.equal(s.usage.turns, 0);
	assert.equal(s.sawAssistant, false);
});

test("emptyUsage returns a fresh all-zero usage object on each call", () => {
	const a = emptyUsage();
	assert.deepEqual(a, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 });
	const b = emptyUsage();
	assert.notEqual(a, b, "each call returns a new object");
	a.input = 99;
	assert.equal(b.input, 0, "mutating one does not affect another");
});

test("final assistant output assembles every text block in order without thinking or tool parts", () => {
	const s = createStreamState();
	applyEvent(s, {
		type: "message_end",
		message: { role: "assistant", content: [{ type: "toolCall", name: "x" }, { type: "text", text: '{"value":"after' }, { type: "thinking", thinking: "hidden reasoning" }, { type: "image", data: "ignored" }, { type: "text", text: ' tool"}' }] },
	});
	assert.equal(s.output, '{"value":"after tool"}', "adjacent text blocks concatenate without injected separators, including inside JSON strings");
	applyEvent(s, {
		type: "message_end",
		message: { role: "assistant", content: [{ type: "text", text: "single" }] },
	});
	assert.equal(s.output, "single", "a single block remains unchanged");
});

test("assistant text leaves output unchanged when content is missing or not an array", () => {
	const s = createStreamState();
	applyEvent(s, { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "keep" }] } });
	applyEvent(s, { type: "message_end", message: { role: "assistant", content: "not-an-array" } });
	applyEvent(s, { type: "message_end", message: { role: "assistant" } });
	assert.equal(s.output, "keep");
	assert.equal(s.usage.turns, 3);
});

test("num guards: NaN or non-number usage fields contribute 0", () => {
	const s = createStreamState();
	applyEvent(s, {
		type: "message_end",
		message: { role: "assistant", content: [], usage: { input: "x", output: NaN, cacheRead: 5 } },
	});
	assert.equal(s.usage.input, 0);
	assert.equal(s.usage.output, 0);
	assert.equal(s.usage.cacheRead, 5);
});

test("usage.cost contributes 0 when cost is a plain number (only cost.total counts)", () => {
	const s = createStreamState();
	applyEvent(s, {
		type: "message_end",
		message: { role: "assistant", content: [], usage: { cost: 0.5 } },
	});
	assert.equal(s.usage.cost, 0);
});

test("contextTokens is replaced each turn, not summed", () => {
	const s = createStreamState();
	applyEvent(s, { type: "message_end", message: { role: "assistant", content: [], usage: { totalTokens: 100 } } });
	assert.equal(s.usage.contextTokens, 100);
	applyEvent(s, { type: "message_end", message: { role: "assistant", content: [], usage: { totalTokens: 250 } } });
	assert.equal(s.usage.contextTokens, 250);
});

test("model ignored when non-string; stopReason and errorMessage ignored when non-string", () => {
	const s = createStreamState();
	applyEvent(s, {
		type: "message_end",
		message: { role: "assistant", content: [], model: 123, stopReason: 5, errorMessage: { x: 1 } },
	});
	assert.equal(s.model, undefined);
	assert.equal(s.stopReason, undefined);
	assert.equal(s.errorMessage, undefined);
});


test("snapshot of a brand-new stream state is zeroed", () => {
	assert.deepEqual(snapshot(createStreamState()), { output: "", turns: 0, tokens: 0, usage: emptyUsage() });
});

test("raw tool output updates change operator chat without changing stall headway or the answer", () => {
	const s = createStreamState();
	applyEvent(s, { type: "tool_execution_start", toolCallId: "call-1", toolName: "bash", args: { command: "ls" } });
	const before = snapshot(s);
	for (const text of ["listing files", "listing files", ""]) {
		assert.equal(
			applyEvent(s, { type: "tool_execution_update", toolCallId: "call-1", toolName: "bash", partialResult: { content: [{ type: "text", text }] } }),
			undefined,
			"an update is not a lifecycle transition",
		);
	}
	const after = snapshot(s);
	assert.deepEqual({ ...after, chat: undefined }, { ...before, chat: undefined }, "a chatty tool leaves nothing for the tracker to read as headway");
	assert.notEqual(after.chat, before.chat, "operator chat can show tool output without granting runtime headway");
	assert.equal(s.output, "", "tool output never becomes the returned answer");
});

test("stream chat snapshots capture bounded runtime detail without changing semantic tool events", () => {
	const state = createStreamState();
	const start = applyEvent(state, { type: "tool_execution_start", toolCallId: "edit-a", toolName: "edit", args: { path: "a.ts" } });
	assert.deepEqual(start, { phase: "start", callId: "edit-a", name: "edit" }, "semantic events never gain tool payloads");
	const before = snapshot(state).chat;
	applyEvent(state, { type: "tool_execution_update", toolCallId: "edit-a", toolName: "edit", partialResult: { content: [{ type: "text", text: "working" }] } });
	const chat = snapshot(state).chat;
	assert.ok(chat && chat !== before);
	const tool = chat.blocks[0];
	assert.equal(tool?.kind === "tool" && tool.output, "working");
	applyEvent(state, { type: "turn_start" });
	assert.equal(snapshot(state).chat, chat, "unrelated events keep the immutable chat reference");
	assert.equal(snapshot(createStreamState()).chat, undefined, "a new attempt has no previous chat");
});

// --- G1: cacheWrite is num-guarded like the other usage fields ---
test("num guard applies to cacheWrite (NaN contributes 0)", () => {
	const s = createStreamState();
	applyEvent(s, { type: "message_end", message: { role: "assistant", content: [], usage: { cacheWrite: NaN } } });
	assert.equal(s.usage.cacheWrite, 0);
});

// --- G2: CRLF input yields clean lines (trailing CR stripped) ---
test("the line reader strips a trailing CR so CRLF output parses cleanly", () => {
	assert.deepEqual(linesOf(["a\r\nb"]), { lines: ["a"], rest: "b" });
	assert.deepEqual(linesOf(["a\r\nb\r\nc"]), { lines: ["a", "b"], rest: "c" });
	assert.deepEqual(linesOf(["a\r", "\nb"]), { lines: ["a"], rest: "b" }, "a CRLF split across chunks");
	// A bare CR (no following LF) stays in the partial remainder.
	assert.deepEqual(linesOf(["a\rb"]), { lines: [], rest: "a\rb" });
});

// --- G3: sawAssistant stays true once set, even across later ignored events ---
test("sawAssistant remains true after a subsequent ignored event", () => {
	const s = createStreamState();
	applyEvent(s, { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "hi" }] } });
	assert.equal(s.sawAssistant, true);
	applyEvent(s, { type: "turn_start" });
	assert.equal(s.sawAssistant, true);
});

// --- G4: a text part whose `text` is non-string is skipped, not accepted ---
test("assistant text skips a non-string body and retains the valid text", () => {
	const s = createStreamState();
	applyEvent(s, {
		type: "message_end",
		message: { role: "assistant", content: [{ type: "text", text: 123 }, { type: "text", text: "ok" }] },
	});
	assert.equal(s.output, "ok");
});

// --- G5: cost.total is num-guarded (non-number total contributes 0) ---
test("usage.cost contributes 0 when cost.total is non-number", () => {
	const s = createStreamState();
	applyEvent(s, { type: "message_end", message: { role: "assistant", content: [], usage: { cost: { total: NaN } } } });
	assert.equal(s.usage.cost, 0);
});

test("the delivered USER prompt echoed as message_start does not become the agent's live output", () => {
	// Real pi emits message_start/message_end for the prompt it just delivered. Folding it
	// into `partial` would make the child's own task look like streamed progress — cancelling
	// the startup deadline and salvaging the prompt as "partial output before it failed".
	const s = createStreamState();
	applyEvent(s, { type: "message_start", message: { role: "user", content: [{ type: "text", text: "Task: summarise the repo" }] } });
	applyEvent(s, { type: "message_end", message: { role: "user", content: [{ type: "text", text: "Task: summarise the repo" }] } });
	assert.equal(s.partial, "", "the user prompt never enters the live partial");
	assert.equal(snapshot(s).output, "", "no progress is reported before the assistant speaks");
});

test("a toolResult message_start/message_update does not pollute the live partial", () => {
	const s = createStreamState();
	applyEvent(s, { type: "message_start", message: { role: "toolResult", content: [{ type: "text", text: "10000 lines of grep output" }] } });
	applyEvent(s, { type: "message_update", message: { role: "toolResult", content: [{ type: "text", text: "10000 lines of grep output" }] } });
	assert.equal(s.partial, "");
	assert.equal(snapshot(s).output, "");
});

test("message_update deltas (pi ≥0.83, no cumulative message) assemble the live text", () => {
	// pi HEAD's JSON wire mode strips both `message` and `assistantMessageEvent.partial`
	// from message_update — live text has to be assembled from contentIndex/delta.
	const s = createStreamState();
	applyEvent(s, { type: "message_start", message: { role: "assistant", content: [] } });
	applyEvent(s, { type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 0 } });
	applyEvent(s, { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Three facts " } });
	assert.match(snapshot(s).output, /Three facts /, "the first delta is visible mid-generation");
	applyEvent(s, { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "close this" } });
	assert.equal(s.partial, "Three facts close this", "deltas accumulate, they do not replace");
	applyEvent(s, { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "Three facts close this decisively." }] } });
	assert.equal(s.partial, "", "partial clears once the message completes");
	assert.match(snapshot(s).output, /decisively/);
});

test("the operator chat projects child-engine JSON-wire deltas (message_update carries no message)", () => {
	// Exact shape of Pi's json mode (`toJsonEvent` in pi-coding-agent dist/modes/json-event.js): the
	// cumulative `message` is replaced by `usage`, so WorkerChat's delta branch is the only live path.
	const s = createStreamState();
	const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { total: 0 } };
	applyEvent(s, { type: "message_start", message: { role: "assistant", content: [] } });
	applyEvent(s, { type: "message_update", usage, assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "check the callers" } });
	applyEvent(s, { type: "message_update", usage, assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "Reading " } });
	applyEvent(s, { type: "message_update", usage, assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "now" } });
	const live = snapshot(s).chat?.blocks ?? [];
	assert.deepEqual(live.map((block) => [block.kind, "text" in block ? block.text : ""]), [["thinking", "check the callers"], ["assistant", "Reading now"]]);
	applyEvent(s, { type: "message_update", usage, assistantMessageEvent: { type: "text_end", contentIndex: 1, content: "Reading now." } });
	const ended = snapshot(s).chat?.blocks ?? [];
	assert.equal(ended.length, 2, "an _end replaces its slot rather than appending");
	assert.equal(ended[1]?.kind !== "tool" && ended[1]?.text, "Reading now.");
});

test("delta assembly keeps thinking and answer text in contentIndex order, and ignores toolcall args", () => {
	const s = createStreamState();
	applyEvent(s, { type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "weighing the options" } });
	applyEvent(s, { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "the answer is json" } });
	applyEvent(s, { type: "message_update", assistantMessageEvent: { type: "toolcall_delta", contentIndex: 2, delta: '{"path":"src' } });
	const out = snapshot(s).output;
	assert.ok(out.indexOf("weighing the options") === 0, `reasoning comes first: ${out}`);
	assert.match(out, /the answer is json/);
	assert.doesNotMatch(out, /"path"/, "raw tool-call argument JSON is not live output");
});

test("delta assembly starts fresh for each message — the previous turn's deltas do not leak", () => {
	const s = createStreamState();
	applyEvent(s, { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "first turn" } });
	applyEvent(s, { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "first turn" }] } });
	applyEvent(s, { type: "message_start", message: { role: "assistant", content: [] } });
	applyEvent(s, { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "second turn" } });
	assert.equal(s.partial, "second turn");
});

test("a text_end delta replaces its slot with the authoritative content", () => {
	const s = createStreamState();
	applyEvent(s, { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "par" } });
	applyEvent(s, { type: "message_update", assistantMessageEvent: { type: "text_end", contentIndex: 0, content: "partial then whole" } });
	assert.equal(s.partial, "partial then whole");
});

test("delta assembly matches a naive re-join of every part, for every shape the wire produces", () => {
	// The assembly is incremental (a delta appends to the already-joined text instead of
	// re-joining every part, which is quadratic in message length). It has to stay
	// byte-identical to the obvious computation — including the out-of-order, blank-part and
	// *_end-replaces-a-part cases the fast path cannot take.
	const s = createStreamState();
	const shadow: string[] = [];
	let expected = "";
	const check = () => {
		const live = shadow.filter((p) => p.trim()).join("\n\n");
		if (live) expected = live; // an empty assembly is never published, so `partial` holds
		assert.equal(s.partial, expected);
	};
	const delta = (contentIndex: number, d: string, type = "text_delta") => {
		applyEvent(s, { type: "message_update", assistantMessageEvent: { type, contentIndex, delta: d } });
		shadow[contentIndex] = (shadow[contentIndex] ?? "") + d;
		check();
	};
	const end = (contentIndex: number, content: string, type = "text_end") => {
		applyEvent(s, { type: "message_update", assistantMessageEvent: { type, contentIndex, content } });
		shadow[contentIndex] = content;
		check();
	};

	applyEvent(s, { type: "message_start", message: { role: "assistant", content: [] } });
	delta(0, "weighing ", "thinking_delta");
	delta(0, "the options", "thinking_delta");
	delta(1, "the answer ");
	delta(1, "is json");
	delta(0, " (still)", "thinking_delta"); // a late delta for an EARLIER part
	end(0, "weighing the options, carefully", "thinking_end"); // replaces the slot wholesale
	delta(1, " — final");
	delta(2, "   "); // a blank part is excluded from the join
	delta(2, "and a tail"); // …until it isn't
	end(1, "the answer is json — final.");
	end(2, ""); // an emptied slot drops out again

	// The activity label clears on any delta that leaves a visible assembly, blank part or not.
	applyEvent(s, { type: "tool_execution_start", toolName: "grep", args: { pattern: "x" } });
	assert.match(s.activity ?? "", /grep/);
	delta(3, "  ");
	assert.equal(s.activity, undefined, "a delta means generating, not running a tool");
});

test("a malformed delta line is dropped — a wild contentIndex cannot allocate a sparse parts array", () => {
	// These events arrive as JSON lines from a child process's stdout. A single bad line
	// setting a huge index would make every later assembly walk a billion-slot array.
	const s = createStreamState();
	applyEvent(s, { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 5_000_000, delta: "wild" } });
	applyEvent(s, { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: -1, delta: "wild" } });
	applyEvent(s, { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 1.5, delta: "wild" } });
	applyEvent(s, { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: "0", delta: "wild" } });
	assert.equal(s.deltaParts.length, 0, "no slot is allocated for an out-of-range index");
	assert.equal(s.partial, "");
	// A non-string payload leaves the slot it names untouched, rather than assembling "undefined".
	applyEvent(s, { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "real" } });
	applyEvent(s, { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: { not: "a string" } } });
	applyEvent(s, { type: "message_update", assistantMessageEvent: { type: "text_end", contentIndex: 0, content: 42 } });
	assert.equal(s.partial, "real");
});

test("the live partial is bounded — one huge content part must not grow supervisor memory without limit", () => {
	// MAX_CONTENT_PARTS bounds the NUMBER of parts; nothing on the wire bounds the bytes in
	// one. snapshot() copies `partial` on every event, per leg, so an unbounded part is the
	// same leak the transcript cap already closes.
	const s = createStreamState();
	applyEvent(s, {
		type: "message_update",
		assistantMessageEvent: { type: "text_end", contentIndex: 0, content: `HEADMARK${"x".repeat(5_000_000)}TAILMARK` },
	});
	assert.ok(s.partial.length < 250_000, `partial stays bounded (got ${s.partial.length})`);
	assert.match(s.partial, /TAILMARK$/, "the live tail is what the user is watching");
	assert.doesNotMatch(s.partial, /HEADMARK/, "the old head is trimmed");
	assert.ok(snapshot(s).output.length < 250_000, "the snapshot handed to onProgress is bounded too");

	// The same bound applies to deltas accumulating past the cap…
	const d = createStreamState();
	for (let i = 0; i < 60; i++) {
		applyEvent(d, { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "y".repeat(10_000) } });
	}
	assert.ok(d.partial.length < 250_000, `accumulated deltas stay bounded (got ${d.partial.length})`);

	// …and to a cumulative `message` (the pre-0.83 wire shape).
	const m = createStreamState();
	applyEvent(m, {
		type: "message_update",
		message: { role: "assistant", content: [{ type: "text", text: `HEADMARK${"z".repeat(5_000_000)}TAILMARK` }] },
	});
	assert.ok(m.partial.length < 250_000, `a huge cumulative message stays bounded (got ${m.partial.length})`);
	assert.match(m.partial, /TAILMARK$/);
});

test("delta assembly stays linear — a long streamed message does not re-join every part per delta", () => {
	// Re-joining deltaParts on every delta is quadratic in message length, on the hot path of
	// every delegated leg. The in-process engine folds events on the SUPERVISOR's own loop, so
	// the stall freezes the TUI, the peek watchdog and every sibling leg's delivery. Measured
	// against the re-joining version on this machine: 60k deltas ≈ 2.6s, 120k ≈ 10s.
	const s = createStreamState();
	applyEvent(s, { type: "message_start", message: { role: "assistant", content: [] } });
	const started = Date.now();
	for (let i = 0; i < 120_000; i++) {
		applyEvent(s, { type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "token " } });
	}
	const elapsed = Date.now() - started;
	assert.ok(elapsed < 2_000, `assembly must stay linear (120k deltas took ${elapsed}ms)`);
	assert.match(s.partial, /token $/, "and it still assembles the text");
});

// --- G6: a later turn without totalTokens must NOT zero the running contextTokens ---
test("contextTokens is preserved when a later turn omits totalTokens", () => {
	const s = createStreamState();
	applyEvent(s, { type: "message_end", message: { role: "assistant", content: [], usage: { totalTokens: 100 } } });
	assert.equal(s.usage.contextTokens, 100);
	applyEvent(s, { type: "message_end", message: { role: "assistant", content: [], usage: { input: 1 } } });
	assert.equal(s.usage.contextTokens, 100, "missing totalTokens leaves the prior value intact");
});
