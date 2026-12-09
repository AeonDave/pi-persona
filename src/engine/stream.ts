/**
 * Pure parsing of the `pi --mode json -p` event stream.
 *
 * The CLI emits one JSON object per line (a session event). This module turns
 * that stream into an accumulated result — final assistant text, summed usage,
 * model, and stop reason — without any I/O, so it is fully unit-testable. The
 * spawn wrapper (child.ts) only does process plumbing on top of these helpers.
 *
 * Mirrors the canonical recipe in Pi's reference subagent example.
 */

import { isThinkingLevel, type ThinkingLevel } from "../core/types.ts";
import { WorkerChat, type WorkerChatSnapshot } from "../core/worker-chat.ts";

export interface ChildUsage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
	contextTokens: number;
	turns: number;
}

/** Structured lifecycle transition for one runtime tool call. Deliberately excludes arguments and output. */
export interface ToolEvent {
	phase: "start" | "end";
	callId: string;
	name: string;
	failed?: boolean;
}

export interface StreamState {
	/** Operator-only bounded conversation projection, owned by this engine attempt. */
	chat: WorkerChat;
	/** The last assistant text content seen (the agent's answer — the returned result). */
	output: string;
	/** The chronological live log shown in the f9 detail view: every completed message's
	 *  reasoning AND text, plus one `⚙ tool` line per tool call — the whole progression,
	 *  never just the latest message. Bounded (old head trimmed) so a long run can't
	 *  grow supervisor memory without limit. */
	transcript: string;
	/** The current in-progress message's visible content (streamed text, or reasoning
	 *  while there's no answer text yet). Cleared on message_end (folded into transcript).
	 *  Bounded (old head trimmed) like the transcript: `snapshot()` copies it on every
	 *  event, per leg, so an unbounded one is the same leak. */
	partial: string;
	/** The in-progress message's content parts assembled from streaming deltas, indexed by
	 *  `contentIndex`. pi ≥0.83 makes `message_update` DELTA-ONLY on the JSON wire (no
	 *  cumulative `message`), so live text can only be reconstructed here. */
	deltaParts: string[];
	/** {@link deltaParts} joined — the value `partial` takes. Kept incrementally (a delta for
	 *  the last non-blank part appends to it) because re-joining every part on every delta is
	 *  quadratic in message length, on the hot path of every leg. */
	deltaLive: string;
	/** Index of the last non-blank part in {@link deltaParts}: the only slot whose growth
	 *  appends to {@link deltaLive} verbatim, which is what makes the append exact. -1 = none. */
	deltaTail: number;
	usage: ChildUsage;
	model?: string;
	/** Final assistant-message Pi effort, not provider cognition. Unknown stays absent. */
	thinkingEffective?: ThinkingLevel;
	stopReason?: string;
	errorMessage?: string;
	sawAssistant: boolean;
	/** The tool the child is currently running (e.g. "grep src/…"), or undefined. */
	activity?: string;
	/** Calls whose start was surfaced but whose end has not arrived. This is not a retention
	 *  cache: active ids are never evicted merely because completed calls churn. */
	activeToolCalls?: Set<string>;
	/** Recently completed call ids whose start/end phase was surfaced. Both caches are bounded;
	 *  they suppress duplicate wire events without growing for the lifetime of a long run. */
	seenToolStarts?: Set<string>;
	seenToolEnds?: Set<string>;
}

export function emptyUsage(): ChildUsage {
	return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 };
}

export function createStreamState(): StreamState {
	return {
		chat: new WorkerChat(),
		output: "",
		transcript: "",
		partial: "",
		deltaParts: [],
		deltaLive: "",
		deltaTail: -1,
		usage: emptyUsage(),
		sawAssistant: false,
		activeToolCalls: new Set(),
		seenToolStarts: new Set(),
		seenToolEnds: new Set(),
	};
}

const TOOL_EVENT_DEDUPE_CACHE_MAX = 1_024;

function rememberRecent(cache: Set<string>, callId: string): void {
	cache.add(callId);
	while (cache.size > TOOL_EVENT_DEDUPE_CACHE_MAX) {
		const oldest = cache.values().next().value as string | undefined;
		if (oldest === undefined) break;
		cache.delete(oldest);
	}
}

/** Start the next message's delta assembly from an empty slate (parts AND their cache). */
function resetDeltaParts(state: StreamState): void {
	state.deltaParts = [];
	state.deltaLive = "";
	state.deltaTail = -1;
}

function isObject(x: unknown): x is Record<string, unknown> {
	return typeof x === "object" && x !== null && !Array.isArray(x);
}

function usageAmount(x: unknown): number {
	return typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : 0;
}

function assistantText(content: unknown): string | undefined {
	if (!Array.isArray(content)) return undefined;
	let text = "";
	let found = false;
	for (const part of content) {
		if (isObject(part) && part.type === "text" && typeof part.text === "string") {
			text += part.text;
			found = true;
		}
	}
	return found ? text : undefined;
}

/** The visible content of an in-progress message: its reasoning AND its answer text,
 *  in content order, so a thinking agent isn't a mute "waiting" and the answer appearing
 *  doesn't erase the reasoning that led to it. */
function liveContent(content: unknown): string | undefined {
	if (!Array.isArray(content)) return undefined;
	const parts: string[] = [];
	for (const part of content) {
		if (!isObject(part)) continue;
		if (part.type === "thinking" && typeof part.thinking === "string" && part.thinking.trim()) parts.push(part.thinking);
		else if (part.type === "text" && typeof part.text === "string" && part.text.trim()) parts.push(part.text);
	}
	return parts.length > 0 ? parts.join("\n\n") : undefined;
}

// A malformed line must not be able to allocate an arbitrarily sparse deltaParts array
// (the re-join below walks its whole length) — no real message has this many content parts.
const MAX_CONTENT_PARTS = 4096;

// Bound the in-progress message exactly as the transcript is bounded: MAX_CONTENT_PARTS caps
// how MANY parts a malformed line can allocate, but nothing on the wire caps the bytes in one
// (a single `text_end` can carry megabytes), and `snapshot()` copies the assembly on every
// event, per leg. Over the cap the OLD head goes — the user is watching the tail.
const PARTIAL_MAX = 200_000;
const PARTIAL_KEEP = 150_000;

function boundLive(text: string): string {
	if (text.length <= PARTIAL_MAX) return text;
	return `…[earlier output trimmed]\n${text.slice(text.length - PARTIAL_KEEP)}`;
}

/** Re-join every non-blank part and record which one is last. The general case — used when a
 *  delta can't simply extend the tail of what's already assembled. */
function rejoinDeltaParts(state: StreamState): void {
	let live = "";
	let tail = -1;
	for (let i = 0; i < state.deltaParts.length; i++) {
		const part = state.deltaParts[i];
		if (!part?.trim()) continue;
		live = live ? `${live}\n\n${part}` : part;
		tail = i;
	}
	state.deltaLive = boundLive(live);
	state.deltaTail = tail;
}

/** Fold one streaming `assistantMessageEvent` delta into the live partial. This is the
 *  pi ≥0.83 wire shape: `message_update` carries only `{contentIndex, delta}`, never the
 *  cumulative message, so the visible content has to be reassembled part by part.
 *  Tool-call deltas are raw argument JSON — not something to show as agent output. */
function applyMessageDelta(state: StreamState, ev: Record<string, unknown>): void {
	if (ev.type === "start") {
		resetDeltaParts(state);
		return;
	}
	const idx = ev.contentIndex;
	if (typeof idx !== "number" || !Number.isInteger(idx) || idx < 0 || idx >= MAX_CONTENT_PARTS) return;
	const prev = state.deltaParts[idx] ?? "";
	if (ev.type === "text_delta" || ev.type === "thinking_delta") {
		if (typeof ev.delta !== "string") return;
		const grown = boundLive(prev + ev.delta);
		state.deltaParts[idx] = grown;
		if (idx === state.deltaTail) {
			// The hot path. deltaTail is by construction the LAST non-blank part, so appending to
			// it appends to the assembly verbatim: no re-join, and no trim() of the whole part
			// either (that flattens the rope V8 builds from the concatenation, which is itself
			// quadratic in message length). A part just trimmed at the cap moved its own seam.
			if (grown === prev + ev.delta) state.deltaLive = boundLive(state.deltaLive + ev.delta);
			else rejoinDeltaParts(state);
		} else if (idx > state.deltaTail && ev.delta.trim()) {
			// Every part past the tail is blank, so this one becomes the new tail and lands at the
			// END of the assembly — an append too.
			state.deltaLive = boundLive(state.deltaLive ? `${state.deltaLive}\n\n${grown}` : grown);
			state.deltaTail = idx;
		} else if (idx < state.deltaTail || grown.trim()) {
			// A late delta for an earlier part, or a blank part promoted by whitespace-then-text:
			// the seams moved, so re-join once.
			rejoinDeltaParts(state);
		}
		// else a blank part stayed blank — excluded from the assembly either way, nothing moved.
	} else if (ev.type === "text_end" || ev.type === "thinking_end") {
		if (typeof ev.content !== "string") return;
		state.deltaParts[idx] = boundLive(ev.content);
		rejoinDeltaParts(state);
	} else return;
	if (state.deltaLive) {
		state.partial = state.deltaLive;
		delete state.activity; // generating, not running a tool
	}
}

/** A short "toolName arg" activity label from a tool_execution_start event. */
function toolActivity(toolName: string, args: unknown): string {
	if (isObject(args)) {
		const hint = args.path ?? args.pattern ?? args.command ?? args.file ?? args.query ?? args.url;
		if (typeof hint === "string" && hint.trim()) {
			return `${toolName} ${hint.length > 40 ? `${hint.slice(0, 40)}…` : hint}`;
		}
	}
	return toolName;
}

// Bound the live transcript: a long tool-heavy run must not grow memory without limit.
// When the cap is hit, the OLD head is trimmed (the user watches the tail live).
const TRANSCRIPT_MAX = 200_000;
const TRANSCRIPT_KEEP = 150_000;

function appendTranscript(state: StreamState, chunk: string, sep: string): void {
	state.transcript += (state.transcript ? sep : "") + chunk;
	if (state.transcript.length > TRANSCRIPT_MAX) {
		state.transcript = `…[earlier output trimmed]\n${state.transcript.slice(state.transcript.length - TRANSCRIPT_KEEP)}`;
	}
}

/** The events the engine reads. `applyEvent` takes no other, and the child engine's line reader drops
 *  every other at the door, so a type read here must be listed here. */
export const READ_EVENTS: ReadonlySet<string> = new Set(["message_start", "message_update", "message_end", "tool_execution_start", "tool_execution_update", "tool_execution_end"]);

/** Fold one parsed stream event into the accumulating state (in place), returning a
 * deduplicated structured lifecycle transition when the runtime supplied a stable call id. */
export function applyEvent(state: StreamState, event: unknown): ToolEvent | undefined {
	if (!isObject(event) || typeof event.type !== "string" || !READ_EVENTS.has(event.type)) return undefined;
	state.chat.observe(event);

	// Track the current tool so the UI can show "running: grep src/…" while a
	// tool-heavy agent reads before it has written any text. The tool line also goes
	// into the transcript, so the live log reads chronologically (think → tools → text)
	// instead of tool-heavy stretches leaving the view apparently frozen.
	if (event.type === "tool_execution_start" && typeof event.toolName === "string") {
		state.activity = toolActivity(event.toolName, event.args);
		appendTranscript(state, `⚙ ${state.activity}`, "\n");
		const callId = event.toolCallId;
		if (typeof callId !== "string" || callId.length === 0) return undefined;
		const active = state.activeToolCalls ??= new Set();
		const seenStarts = state.seenToolStarts ??= new Set();
		const seenEnds = state.seenToolEnds ??= new Set();
		if (active.has(callId) || seenStarts.has(callId) || seenEnds.has(callId)) return undefined;
		active.add(callId);
		return { phase: "start", callId, name: event.toolName };
	}
	if (event.type === "tool_execution_end") {
		delete state.activity;
		const callId = event.toolCallId;
		const name = event.toolName;
		if (typeof callId !== "string" || callId.length === 0 || typeof name !== "string") return undefined;
		const seenEnds = state.seenToolEnds ??= new Set();
		if (seenEnds.has(callId)) return undefined;
		const active = state.activeToolCalls ??= new Set();
		const wasActive = active.delete(callId);
		rememberRecent(seenEnds, callId);
		if (wasActive) rememberRecent(state.seenToolStarts ??= new Set(), callId);
		const toolEvent: ToolEvent = { phase: "end", callId, name };
		if (typeof event.isError === "boolean") toolEvent.failed = event.isError;
		return toolEvent;
	}

	// Live partial: pi streams the growing message as `message_update` events. Surface
	// its text (or reasoning) so a long-thinking agent shows progress, not just tokens.
	// ONLY the assistant's own message counts: pi also emits message_start/message_end for
	// the user prompt it just delivered and for every tool result, and folding those in
	// would make the child's own task echo look like streamed output — cancelling the
	// startup deadline before the first provider call and salvaging the prompt as
	// "partial output" when the leg dies without ever answering.
	if (event.type === "message_update" || event.type === "message_start") {
		if (isObject(event.message)) {
			if (event.message.role !== "assistant") return;
			if (event.type === "message_start") resetDeltaParts(state);
			const live = liveContent(event.message.content);
			if (live !== undefined) {
				state.partial = boundLive(live);
				delete state.activity; // generating, not running a tool
			}
			return;
		}
		// pi ≥0.83 strips the cumulative `message` from message_update on the JSON wire —
		// only the deltas remain, so assemble the live text from them instead.
		if (event.type === "message_update" && isObject(event.assistantMessageEvent)) {
			applyMessageDelta(state, event.assistantMessageEvent);
		}
		return;
	}

	if (event.type !== "message_end" || !isObject(event.message)) return;
	const msg = event.message;
	if (msg.role !== "assistant" && msg.role !== "toolResult") return;

	// Pi folds nested model/tool charges into the outer tool result. Its final message
	// is the billing source for the leg, including when the tool reports an error.
	const usage = msg.usage;
	if (isObject(usage)) {
		state.usage.input += usageAmount(usage.input);
		state.usage.output += usageAmount(usage.output);
		state.usage.cacheRead += usageAmount(usage.cacheRead);
		state.usage.cacheWrite += usageAmount(usage.cacheWrite);
		state.usage.cost += isObject(usage.cost) ? usageAmount(usage.cost.total) : 0;
	}
	if (msg.role === "toolResult") return;

	delete state.activity; // a message means it's reasoning, not mid-tool
	state.partial = ""; // the completed message is folded into the transcript below
	resetDeltaParts(state); // the next message's deltas start from an empty slate
	state.sawAssistant = true;
	state.usage.turns++;
	if (isThinkingLevel(msg.thinkingLevel)) state.thinkingEffective = msg.thinkingLevel;
	else delete state.thinkingEffective;

	const text = assistantText(msg.content);
	if (text !== undefined) state.output = text;
	// Fold the WHOLE completed message (reasoning + text) into the transcript — not just
	// the text. Otherwise each message_end wipes the thinking the user was reading
	// (`partial` clears) and a tool-heavy agent's view looks like it "overwrites itself".
	const live = liveContent(msg.content);
	if (live) appendTranscript(state, live, "\n\n");

	// Only the assistant reports its current context window. A tool can use another model.
	if (isObject(usage) && typeof usage.totalTokens === "number" && !Number.isNaN(usage.totalTokens)) {
		state.usage.contextTokens = usage.totalTokens;
	}

	if (state.model === undefined && typeof msg.model === "string") state.model = msg.model;
	if (typeof msg.stopReason === "string") state.stopReason = msg.stopReason;
	if (typeof msg.errorMessage === "string") state.errorMessage = msg.errorMessage;
}

/** A compact live progress view of a running agent (for peek / ProgressView). */
export interface ProgressSnapshot {
	/** Operator-only conversation view; never a source for model output or stall headway. */
	chat?: WorkerChatSnapshot;
	output: string;
	turns: number;
	tokens: number;
	/** Copied cumulative counters for display; optional for legacy/custom progress sources. */
	usage?: ChildUsage;
	/** The tool currently running (e.g. "grep src/…"), if any. */
	activity?: string;
	/** One authoritative runtime tool lifecycle transition, when this snapshot is event-driven. */
	toolEvent?: ToolEvent;
}

export function snapshot(state: StreamState, toolEvent?: ToolEvent): ProgressSnapshot {
	const snap: ProgressSnapshot = {
		// The live view shows completed messages (transcript) plus the in-progress one
		// (partial), falling back to the last text before anything has accumulated.
		output: [state.transcript, state.partial].filter((s) => s).join("\n\n") || state.output,
		turns: state.usage.turns,
		tokens: state.usage.input + state.usage.output,
		usage: { ...state.usage },
	};
	if (state.activity !== undefined) snap.activity = state.activity;
	const chat = state.chat.snapshot();
	if (chat.blocks.length > 0 || chat.truncated) snap.chat = chat;
	if (toolEvent !== undefined) snap.toolEvent = toolEvent;
	return snap;
}

/** The type a line says it is, as pi writes it: `type` first (`{"type":"agent_end","messages":[…`). */
const DECLARED_TYPE = /^\{"type":"([a-z_]{1,48})"/;
/** Longer than any head `DECLARED_TYPE` matches: with this much of a line, what it declares is settled. */
const DECLARED_TYPE_CHARS = 64;
/** A line that says it is an event the engine does not read. One that does not say what it is (noise,
 *  `type` not first) is never foreign: it stays on the limited, parsed path, so nothing is lost unseen. */
function isForeign(head: string): boolean {
	const declared = DECLARED_TYPE.exec(head);
	return declared !== null && !READ_EVENTS.has(declared[1]!);
}

export interface FedLines {
	/** The complete lines of this chunk that the engine reads. */
	lines: string[];
	/** The unterminated line passed the limit and was dropped: stream noise, never an event. */
	overflow: boolean;
	/** The whole chunk lay inside a line the engine does not read: nothing was read, so it is not output. */
	skipped: boolean;
}

/** Splits a child's stdout into the event lines the engine reads, holding at most `maxLineChars` of an
 *  unterminated one. A line of any other event is dropped as it arrives, whatever its size and however
 *  it is chunked: pi repeats each turn in `turn_end` and the whole run in `agent_end`, on one line that
 *  no limit fits. Each message was already read once, as its own event. */
export function createLineReader(maxLineChars: number): { feed(chunk: string): FedLines; end(): string } {
	let parts: string[] = []; // the unterminated line, in the pieces it arrived in (joined once, at its newline)
	let length = 0;
	let skipping = false; // inside a foreign line: drop everything through its newline
	const take = (): string => {
		const line = parts.join("");
		parts = [];
		length = 0;
		return line;
	};
	return {
		feed(chunk) {
			const lines: string[] = [];
			let start = 0;
			let end = chunk.indexOf("\n");
			const skipped = skipping && end < 0;
			for (; end >= 0; end = chunk.indexOf("\n", start)) {
				if (skipping) skipping = false;
				else {
					parts.push(chunk.slice(start, end));
					const line = take();
					// Strip a trailing CR so CRLF (Windows) output yields clean lines.
					if (!isForeign(line)) lines.push(line.endsWith("\r") ? line.slice(0, -1) : line);
				}
				start = end + 1;
			}
			if (!skipping && start < chunk.length) {
				parts.push(chunk.slice(start));
				length += chunk.length - start;
				// The head can arrive split across chunks: join the pieces until all of it is there.
				if (parts.length > 1 && parts[0]!.length < DECLARED_TYPE_CHARS) parts = [parts.join("")];
				if (isForeign(parts[0]!)) {
					skipping = true;
					take();
				}
			}
			const overflow = length > maxLineChars;
			if (overflow) take();
			return { lines, overflow, skipped };
		},
		/** What the stream left unterminated when it closed. */
		end: take,
	};
}
