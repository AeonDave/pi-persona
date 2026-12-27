/** Checkout-only census of explicitly supplied native session directories. No profile discovery. */
import { createReadStream } from "node:fs";
import { opendir, realpath } from "node:fs/promises";
import { join, posix, win32 } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { mutationNotice } from "../src/core/codemode-feedback.ts";
import { REPEATED_ACTION } from "../src/core/nudge.ts";

const TOOLS = [
	"read", "bash", "powershell", "edit", "write", "grep", "find", "ls", "codemode", "tool_search",
	"delegate", "council", "flow", "intercom", "models", "timer", "monitor", "script", "code_outline",
	"memory", "backlog", "todo", "skill_search", "optimizer_tool_search", "retrieve_output",
	"show_image", "agent_name", "contact_peer", "contact_supervisor", "exocom_ask", "exocom_answer",
	"exocom_claim", "exocom_list", "exocom_name", "exocom_profile", "exocom_progress", "exocom_publish",
	"exocom_release", "exocom_send", "exocom_status", "exocom_task", "exocom_wait", "other",
] as const;
type Tool = (typeof TOOLS)[number];
const KNOWN_TOOLS: ReadonlySet<string> = new Set(TOOLS);
const CHECKPOINT = "⟢ pi-persona · delegation checkpoint\n";
const MODELS_LINE = "  Model candidates (your provider; account support may vary): ";
const USAGE = "node --import tsx scripts/tool-census.ts --before YYYY-MM-DD <session-dir> [session-dir ...]";

function bins<T>(make: () => T): Record<Tool, T> {
	return Object.fromEntries(TOOLS.map((tool) => [tool, make()])) as Record<Tool, T>;
}
const shellErrors = () => ({ exitMarker: 0, interruptionMarker: 0, unknown: 0 });
function newReport() {
	return {
		files: 0, invalidRecords: 0,
		outer: bins(() => ({ results: 0, errors: 0, textChars: 0, over12000: 0 })),
		nested: bins(() => ({ calls: 0, errors: 0, cancelled: 0 })),
		codemode: { okWithMixedMutations: 0, okWithMutationErrorButNoMutationSuccess: 0 },
		checkpoints: { blocks: 0, textChars: 0, repeatedWithoutHandoff: 0 },
		// Counterfactual on pre-change logs, not measured provider tokens or a replay of branch switches.
		projection: { compactable: 0, removedChars: 0, mutationNoticeChars: 0 },
		directEdits: { successfulPaired: 0, withNextStepRead: 0, withSuccessfulNextStepRead: 0 },
		nestedEdits: { successfulWithPath: 0, successfulWithoutPath: 0, withSuccessfulNextStepRead: 0 },
		completedShellErrors: { bash: shellErrors(), powershell: shellErrors() },
		openaiInput: { metered: 0, unknown: 0, input: 0, cacheRead: 0, cacheWrite: 0, zeroCacheRead: 0 },
	};
}

type Report = ReturnType<typeof newReport>;
const toolBin = (name: string): Tool => KNOWN_TOOLS.has(name) ? name as Tool : "other";
const handoff = (name: string) => name === "delegate" || name === "council" || name === "flow";
const record = (value: unknown) => value !== null && typeof value === "object" && !Array.isArray(value)
	? value as Record<string, unknown> : undefined;

function calendarDay(day: string): number {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return NaN;
	const ms = Date.parse(day);
	return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === day ? ms : NaN;
}

function entryTime(value: unknown): number {
	return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
		&& Number.isFinite(calendarDay(value.slice(0, 10))) ? Date.parse(value) : NaN;
}

// Transcript pathname comparison only: never access a tool's target or expand home-directory aliases.
function fileKey(cwd: string | undefined, value: unknown): string | undefined {
	if (!cwd || typeof value !== "string" || !value || value.includes("\0")) return undefined;
	const windows = /^(?:[a-z]:[\\/]|\\\\)/i.test(cwd);
	const path = windows ? win32 : posix;
	if (!path.isAbsolute(cwd) || (windows && /^[a-z]:(?![\\/])/i.test(value))) return undefined;
	return path.resolve(cwd, value);
}

// Pi stores JSON previews, often clipped inside the edits array. Use a complete
// first path string only, never infer a path from another argument or partial text.
function nestedPath(args: unknown): unknown {
	if (typeof args !== "string") return record(args)?.path;
	try {
		if (!args.endsWith("...")) return record(JSON.parse(args))?.path;
		const first = /^\{"path":("(?:[^"\\]|\\.)*")/.exec(args);
		return first ? JSON.parse(first[1]!) : undefined;
	} catch { return undefined; }
}

function countUsage(message: Record<string, unknown>, report: Report) {
	if (message.provider !== "openai") return;
	const out = report.openaiInput;
	const { input, cacheRead, cacheWrite } = record(message.usage) ?? {};
	const valid = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;
	if (!valid(input) || !valid(cacheRead) || !valid(cacheWrite) || input + cacheRead + cacheWrite === 0) {
		out.unknown++;
		return;
	}
	out.metered++;
	out.input += input;
	out.cacheRead += cacheRead;
	out.cacheWrite += cacheWrite;
	if (!cacheRead) out.zeroCacheRead++;
}

type PathCall = { tool: "read" | "edit"; path: string };
function sessionCensus(before: number, report: Report) {
	let cwd: string | undefined;
	let previousCheckpoint: string | undefined;
	let previousEdits: string[] = [];
	let edits: string[] = [];
	const reads = new Map<string, boolean>();
	let priorNested: string[] = [], nestedEdits: string[] = [];
	const nestedReads = new Set<string>();
	const calls = new Map<string, PathCall | undefined>();

	// A step is one assistant message and its following results in physical JSONL order.
	function finishStep() {
		for (const path of previousEdits) {
			if (reads.has(path)) report.directEdits.withNextStepRead++;
			if (reads.get(path)) report.directEdits.withSuccessfulNextStepRead++;
		}
		// Nested-to-nested only. A read in the editing script or a direct read
		// in the next step isn't a hit. No inference about why a file was read.
		for (const path of priorNested) if (nestedReads.has(path)) report.nestedEdits.withSuccessfulNextStepRead++;
		priorNested = nestedEdits;
		nestedEdits = [];
		nestedReads.clear();
		previousEdits = edits;
		edits = [];
		reads.clear();
		calls.clear();
	}

	function assistant(content: unknown[]): boolean {
		finishStep();
		let valid = true;
		for (const block of content) {
			const b = record(block);
			if (!b || typeof b.type !== "string") { valid = false; continue; }
			if (b.type !== "toolCall") continue;
			const args = record(b.arguments);
			if (typeof b.id !== "string" || !b.id || typeof b.name !== "string" || !b.name || !args) {
				valid = false;
				continue;
			}
			const tool = b.name;
			const path = fileKey(cwd, args.path);
			// Duplicate IDs are ambiguous; never pair either call.
			calls.set(b.id, !calls.has(b.id) && path && (tool === "read" || tool === "edit") ? { tool, path } : undefined);
		}
		return valid;
	}

	function codemode(details: unknown, isError: boolean): boolean {
		const list = record(details)?.calls;
		if (list === undefined) return true;
		if (!Array.isArray(list)) return false;
		let valid = true, failedMutation = false, okMutation = false;
		for (const item of list) {
			const call = record(item);
			const status = call?.status;
			if (typeof call?.name !== "string" || !call.name || (status !== "ok" && status !== "error" && status !== "cancelled")) {
				valid = false;
				continue;
			}
			const nested = report.nested[toolBin(call.name)];
			nested.calls++;
			if (status === "error") nested.errors++;
			if (status === "cancelled") nested.cancelled++;
			if (status === "ok" && handoff(call.name)) previousCheckpoint = undefined;
			if (status === "ok" && (call.name === "edit" || call.name === "read")) {
				const path = fileKey(cwd, nestedPath(call.args));
				if (call.name === "read") {
					if (path) nestedReads.add(path);
				} else if (path) {
					report.nestedEdits.successfulWithPath++;
					nestedEdits.push(path);
				} else report.nestedEdits.successfulWithoutPath++;
			}
			// These are text markers, NOT recovered exit codes. A long preview may
			// omit its suffix; the process itself can also print the same text.
			if (!isError && status === "error" && (call.name === "bash" || call.name === "powershell")) {
				const bucket = report.completedShellErrors[call.name];
				const text = typeof call.error === "string" ? call.error : "";
				if (/(?:^|\n)Command exited with code -?\d+\s*$/.test(text)) bucket.exitMarker++;
				else if (/(?:^|\n)Command (?:timed out after [0-9.]+ seconds|aborted|terminated without an exit code)\s*$/.test(text)) bucket.interruptionMarker++;
				else bucket.unknown++;
			}
			if (call.name === "edit" || call.name === "write") {
				failedMutation ||= status === "error";
				okMutation ||= status === "ok";
			}
		}
		if (!isError) report.projection.mutationNoticeChars += mutationNotice(details)?.length ?? 0;
		if (!isError && failedMutation) {
			if (okMutation) report.codemode.okWithMixedMutations++;
			else report.codemode.okWithMutationErrorButNoMutationSuccess++;
		}
		return valid;
	}

	function checkpoint(text: string) {
		if (!text.startsWith(CHECKPOINT)) return;
		const lines = text.split("\n");
		const action = lines.find((line) => line.startsWith("  Action: "));
		const models = lines.find((line) => line.startsWith(MODELS_LINE));
		const key = action === undefined ? undefined : `${action}\n${models ?? ""}`;
		report.checkpoints.blocks++;
		report.checkpoints.textChars += text.length;
		if (key !== undefined && key === previousCheckpoint) {
			report.checkpoints.repeatedWithoutHandoff++;
			// Only project the exact two-line shape; don't silently rewrite older, unfamiliar layouts.
			if (models && action?.startsWith("  Action: hand remaining independent breadth to a leg — ") && text.includes(key)) {
				report.projection.compactable++;
				report.projection.removedChars += key.length - REPEATED_ACTION.length - 2;
			}
		}
		previousCheckpoint = key;
	}

	function toolResult(message: Record<string, unknown>): boolean {
		const { toolName, toolCallId, isError, content, details } = message;
		if (typeof toolName !== "string" || !toolName || typeof toolCallId !== "string" || !toolCallId
			|| typeof isError !== "boolean" || !Array.isArray(content)) return false;

		const outer = report.outer[toolBin(toolName)];
		outer.results++;
		if (isError) outer.errors++;
		if (!isError && handoff(toolName)) previousCheckpoint = undefined;
		let valid = toolName !== "codemode" || codemode(details, isError);
		let chars = 0;
		for (const block of content) {
			const b = record(block);
			if (!b || typeof b.type !== "string") { valid = false; continue; }
			if (b.type !== "text") continue;
			if (typeof b.text !== "string") { valid = false; continue; }
			chars += b.text.length;
			checkpoint(b.text);
		}
		outer.textChars += chars;
		if (chars > 12_000) outer.over12000++;

		const call = calls.get(toolCallId);
		if (call?.tool === toolName) {
			calls.delete(toolCallId);
			if (call.tool === "edit" && !isError) {
				report.directEdits.successfulPaired++;
				edits.push(call.path);
			} else if (call.tool === "read") {
				reads.set(call.path, !isError || reads.get(call.path) === true);
			}
		}
		return valid;
	}

	function consume(line: string): boolean {
		let raw: unknown;
		try { raw = JSON.parse(line); } catch { return false; }
		const row = record(raw);
		if (!row || typeof row.type !== "string" || !row.type) return false;
		const time = entryTime(row.timestamp);
		if (!Number.isFinite(time)) return false;
		if (time >= before) return true;
		if (row.type === "compaction") previousCheckpoint = undefined;
		if (row.type === "session") {
			if (typeof row.cwd !== "string" || !row.cwd) return false;
			cwd = row.cwd;
		} else if (row.type === "message") {
			const message = record(row.message);
			if (!message || typeof message.role !== "string" || !message.role) return false;
			if (message.role === "assistant") {
				countUsage(message, report);
				if (Array.isArray(message.content)) return assistant(message.content);
				finishStep();
				return false;
			}
			if (message.role === "toolResult") return toolResult(message);
		}
		return true;
	}
	return { consume, finishStep };
}

async function scanFile(file: string, before: number, report: Report): Promise<void> {
	const session = sessionCensus(before, report);
	const input = createReadStream(file, { encoding: "utf8" });
	const lines = createInterface({ input, crlfDelay: Infinity });
	let failed = false;
	lines.on("error", () => { failed = true; lines.close(); });
	try {
		for await (const line of lines) if (!session.consume(line)) report.invalidRecords++;
		if (failed) throw new Error("scan_failed");
		session.finishStep();
		report.files++;
	} finally {
		lines.close();
		input.destroy();
	}
}

/** Counts stored results before the exclusive UTC date. Does not reconstruct active branches. */
export async function scanSessions(directories: readonly string[], before: string): Promise<Report> {
	const cutoff = calendarDay(before);
	if (!Number.isFinite(cutoff) || !directories.length || directories.some((dir) => !dir)) throw new Error("usage");
	const report = newReport();
	const seen = new Set<string>();
	for (const path of directories) {
		const dir = await realpath(path);
		if (seen.has(dir)) continue;
		seen.add(dir);
		for await (const entry of await opendir(dir)) {
			if (entry.isFile() && entry.name.endsWith(".jsonl")) await scanFile(join(dir, entry.name), cutoff, report);
		}
	}
	return report;
}

function cliOptions() {
	try {
		const { values, positionals } = parseArgs({ options: { before: { type: "string", multiple: true } }, allowPositionals: true });
		const before = values.before?.length === 1 ? values.before[0] : undefined;
		if (before && Number.isFinite(calendarDay(before)) && positionals.length && positionals.every(Boolean)) {
			return { before, directories: positionals };
		}
	} catch { /* Do not echo untrusted arguments. */ }
	return undefined;
}

if (import.meta.main) {
	const options = cliOptions();
	if (!options) {
		console.error(JSON.stringify({ error: "usage", usage: USAGE }));
		process.exitCode = 2;
	} else {
		try {
			console.log(JSON.stringify(await scanSessions(options.directories, options.before), null, 2));
		} catch {
			console.error(JSON.stringify({ error: "scan_failed" }));
			process.exitCode = 1;
		}
	}
}
