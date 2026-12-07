import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DEFAULT_MAX_BYTES, getAgentDir, type ContextEventResult, type ContextWithSystemEvent, type ExtensionAPI, type ExtensionContext, type ToolCallEventResult } from "@earendil-works/pi-coding-agent";
import { cliContextFilesDisabled } from "./extension/pi-cli-args.ts";
import {
	addressesRegularInstruction, displayPath, instructionIn, instructionsFor, isInstructionName, isWithin, MAX_INSTRUCTION_BYTES, pathKey, resolveTarget,
	type InstructionFile,
} from "./project-instructions/files.ts";
import { readPage } from "./project-instructions/read-page.ts";

const ACCESS_TOOLS = new Set(["read", "ls", "find", "grep"]);
const MUTATION_TOOLS = new Set(["edit", "write"]);
const MAX_IN_FLIGHT = 32;
const RECENT_SCOPES = 4;
const MAX_REPLAY_BYTES = MAX_INSTRUCTION_BYTES;
const MARKER = "[Nested project instructions]";

interface LoadedPage {
	digest: string;
	toolCallId: string;
	parentToolCallId: string | undefined;
}

interface ActiveInstructions {
	file: InstructionFile;
	read?: { pages: LoadedPage[]; bytes: number; nextOffset: number | undefined; replay: string | undefined };
	problem?: string;
}

interface ReadAccess {
	path: string;
	file?: InstructionFile;
	offset?: number;
	limit?: number;
}

function remember<T>(values: Map<string, T>, key: string, value: T, limit: number): void {
	values.delete(key);
	values.set(key, value);
	if (values.size > limit) values.delete(values.keys().next().value!);
}

function nativeTool(pi: ExtensionAPI, name: string) {
	return pi.getAllTools().find((tool) => tool.name === name && tool.sourceInfo.source === "builtin");
}

function nativeReadAvailable(pi: ExtensionAPI): boolean {
	const tool = nativeTool(pi, "read");
	return tool?.exposure === "codemode" || tool?.exposure === "deferred"
		|| (tool?.exposure === "direct" && pi.getActiveTools().includes("read"));
}

function readRequest(root: string, entry: ActiveInstructions): string {
	const path = displayPath(root, entry.file.path);
	return entry.read?.nextOffset ? `${path} with offset=${entry.read.nextOffset}` : path;
}

function digest(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

/** Independent Pi extension. Native successful reads are the only source of instruction text. */
export default function projectInstructions(pi: ExtensionAPI): void {
	if (cliContextFilesDisabled(process.argv)) return;
	let workspace: { cwd: string; root: string } | undefined;
	const active = new Map<string, ActiveInstructions>();
	let activeLimit = RECENT_SCOPES;
	/** Guidance the current model request's edits wait for, so parallel edits cannot evict each other's chain. */
	const awaited = new Set<string>();
	const preRead = new Map<string, InstructionFile>();
	const observed = new Map<string, ReadAccess>();
	const delivered = new Map<string, string>();
	let mutationProblem: string | undefined;
	let stopProjection: (() => void) | undefined;

	function enableProjection(): void {
		stopProjection ??= pi.on("context_with_system", project);
	}

	function clearProjection(): void {
		stopProjection?.();
		stopProjection = undefined;
	}

	function reset(): void {
		clearProjection();
		workspace = undefined;
		active.clear();
		activeLimit = RECENT_SCOPES;
		awaited.clear();
		preRead.clear();
		observed.clear();
		delivered.clear();
		mutationProblem = undefined;
	}

	function schedule(file: InstructionFile): ActiveInstructions {
		enableProjection();
		const current = active.get(file.key);
		const entry = current?.file.revision === file.revision ? current : { file };
		remember(active, file.key, entry, activeLimit);
		return entry;
	}

	function scope(path: string): InstructionFile[] {
		const files = workspace ? instructionsFor(workspace.root, path) : [];
		// A single edit must be able to retain its entire chain while the model reads each ancestor.
		activeLimit = Math.max(activeLimit, files.length);
		return files;
	}

	function canReplay(file: InstructionFile): boolean {
		if (file.bytes > DEFAULT_MAX_BYTES) return false;
		let reserved = file.bytes;
		for (const entry of active.values()) {
			if (entry.file.key !== file.key && entry.read?.replay !== undefined) reserved += entry.file.bytes;
		}
		return reserved <= MAX_REPLAY_BYTES;
	}

	function blockWith(reason: string): ToolCallEventResult {
		enableProjection();
		mutationProblem = reason;
		return { block: true, reason };
	}

	pi.on("session_start", reset);
	pi.on("session_tree", reset);
	pi.on("session_shutdown", reset);

	pi.on("before_agent_start", ({ systemPromptOptions }, ctx) => {
		const cwd = resolve(ctx.cwd);
		// Pi exposes the approved context list, but it supplies no flag distinguishing an empty
		// project from a loader that disabled context files. Require positive workspace evidence.
		const agentDir = getAgentDir();
		const contextEnabled = ctx.isProjectTrusted() && systemPromptOptions.contextFiles.some(({ path }) => {
			const directory = dirname(path);
			return isWithin(directory, cwd) && pathKey(directory) !== pathKey(agentDir);
		});
		if (!contextEnabled) {
			if (workspace) reset();
			return;
		}
		if (workspace?.cwd === cwd) return;
		reset();
		try {
			workspace = { cwd, root: realpathSync.native(cwd) };
		} catch {
			// An unavailable cwd cannot contribute descendant context.
		}
	});

	pi.on("tool_call", (event, ctx) => {
		const { toolName, input, toolCallId } = event;
		if (!workspace || !ctx.isProjectTrusted() || !("path" in input) || typeof input.path !== "string") return;
		const mutates = MUTATION_TOOLS.has(toolName);
		if (!mutates && (toolName !== "read" || !isInstructionName(input.path))) return;
		if (!nativeTool(pi, toolName)) return;
		try {
			const target = resolveTarget(workspace.cwd, workspace.root, input.path);
			if (!target) return;
			const files = scope(dirname(target));
			if (!mutates) {
				const candidate = files.at(-1);
				if (candidate?.key === pathKey(target) && !candidate.problem) remember(preRead, toolCallId, candidate, MAX_IN_FLIGHT);
				return;
			}
			// A regular instruction file can itself need repair, including an oversized one. Its ancestors
			// and any different, higher-priority file in the same directory still govern that edit.
			const selected = files.at(-1);
			if (selected?.key === pathKey(target) && addressesRegularInstruction(workspace.cwd, input.path)) files.pop();
			for (const file of files) awaited.add(file.key);
			activeLimit = Math.max(activeLimit, awaited.size);
			const scheduled = files.map(schedule);
			if (scheduled.length === 0) return;
			if (!nativeReadAvailable(pi)) {
				return blockWith("Scoped edit blocked. The native read tool is unavailable under this session's grants. Ask the operator to resolve access before modifying this scope.");
			}
			const pending = scheduled.filter(({ file }) => delivered.get(file.key) !== file.revision);
			if (pending.length === 0) return;
			const problem = pending.find((entry) => entry.file.problem || entry.problem);
			if (problem) {
				const file = displayPath(workspace.root, problem.file.path);
				return blockWith(`Scoped edit blocked. ${file} ${problem.file.problem ?? problem.problem}. Ask the operator to resolve the instruction file or read policy before modifying this scope.`);
			}
			const unread = pending.filter((entry) => !entry.read || entry.read.nextOffset !== undefined);
			if (unread.length > 0) {
				const names = unread.map((entry) => readRequest(workspace!.root, entry)).join(", ");
				return { block: true, reason: `Read ${names} in full with Pi's native read tool, then retry from the next model request.` };
			}
			return { block: true, reason: "Scoped edit blocked until the instructions reach the next model request. Retry in that request." };
		} catch (error) {
			if (mutates) return blockWith(`Scoped edit blocked. ${error instanceof Error ? error.message : "The instruction scope could not be verified."}`);
		}
	});

	// Capture the effective arguments after input rewrites. The final execution event is the
	// first point after every tool_result filter, so earlier handlers cannot leak unfiltered text.
	pi.on("tool_result", (event, ctx) => {
		const { input, toolName, toolCallId } = event;
		if (!workspace || !ctx.isProjectTrusted() || !ACCESS_TOOLS.has(toolName) || !("path" in input) || typeof input.path !== "string" || !nativeTool(pi, toolName)) return;
		const candidate = preRead.get(toolCallId);
		if (candidate && toolName === "read" && (input.limit === undefined || (typeof input.limit === "number" && Number.isSafeInteger(input.limit) && input.limit > 0))
			&& (input.offset === undefined || (typeof input.offset === "number" && Number.isSafeInteger(input.offset) && input.offset > 0))) {
			remember(observed, toolCallId, { path: input.path, file: candidate, offset: input.offset ?? 1, ...(input.limit === undefined ? {} : { limit: input.limit }) }, MAX_IN_FLIGHT);
			return;
		}
		remember(observed, toolCallId, { path: input.path }, MAX_IN_FLIGHT);
	});

	pi.on("tool_execution_end", (event, ctx) => {
		const access = observed.get(event.toolCallId);
		observed.delete(event.toolCallId);
		preRead.delete(event.toolCallId);
		if (!workspace || !ctx.isProjectTrusted() || !access) return;
		try {
			const target = resolveTarget(workspace.cwd, workspace.root, access.path);
			if (!target) return;
			if (access.file && access.offset !== undefined) {
				const current = instructionIn(dirname(target));
				if (!current || current.key !== pathKey(target) || current.key !== access.file.key || current.revision !== access.file.revision) return;
				const entry = schedule(current);
				const progress = access.offset === 1 ? { pages: [], bytes: 0, nextOffset: 1, replay: canReplay(current) ? "" : undefined } : entry.read;
				if (progress?.nextOffset !== access.offset) return;
				const page = !event.isError && event.durationMs !== undefined ? readPage(event.result, current.bytes - progress.bytes, access.offset, access.limit) : undefined;
				delivered.delete(current.key);
				if (!page) {
					delete entry.read;
					entry.problem = "was denied, filtered, or returned without a complete UTF-8 page. If a line exceeds Pi's native read limit, split it by editing the instruction file itself";
				} else {
					delete entry.problem;
					progress.pages.push({ digest: digest(page.visible), toolCallId: event.toolCallId, parentToolCallId: event.parentToolCallId });
					if (progress.replay !== undefined) progress.replay += page.text;
					progress.bytes += Buffer.byteLength(page.text);
					progress.nextOffset = page.moreLines ? access.offset + page.moreLines : undefined;
					entry.read = progress;
				}
			}
			if (event.isError || event.durationMs === undefined) return;
			const directory = event.toolName === "read" || !statSync(target).isDirectory() ? dirname(target) : target;
			for (const file of scope(directory)) schedule(file);
		} catch {
			// A read/search already completed. Missing discovery is checked again before an edit.
		}
	});

	function project({ messages }: ContextWithSystemEvent, ctx: ExtensionContext): ContextEventResult | undefined {
		delivered.clear();
		awaited.clear();
		if (!workspace || !ctx.isProjectTrusted() || (active.size === 0 && !mutationProblem)) return;
		const lines: string[] = [];
		const readAvailable = nativeReadAvailable(pi);
		type ToolResult = Extract<typeof messages[number], { role: "toolResult" }>;
		const readResults = new Map<string, ToolResult>();
		for (const message of messages) {
			if (message.role === "toolResult" && !message.isError && (message.toolName === "read" || message.toolName === "codemode")) {
				readResults.set(message.toolCallId, message);
			}
		}
		for (const [key, entry] of active) {
			const directory = dirname(entry.file.path);
			try {
				if (resolveTarget(workspace.cwd, workspace.root, directory) !== directory) {
					active.delete(key);
					continue;
				}
				const current = instructionIn(directory);
				if (!current || current.key !== key || current.revision !== entry.file.revision) {
					active.delete(key);
					continue;
				}
			} catch {
				active.delete(key);
				continue;
			}
			const path = displayPath(workspace.root, entry.file.path);
			const owner = displayPath(workspace.root, directory);
			const problem = entry.file.problem ?? entry.problem;
			if (!readAvailable || problem) {
				if (!readAvailable) delete entry.read;
				lines.push(`${path} ${problem ?? "requires an authorized native read"}. Ask the operator to resolve this before modifying ${owner}.`);
				continue;
			}
			const read = entry.read;
			const resultVisible = read && (read.nextOffset === undefined || read.replay === undefined)
				&& read.pages.every((page) => {
					const message = readResults.get(page.parentToolCallId ?? page.toolCallId);
					return message?.toolName === (page.parentToolCallId ? "codemode" : "read")
						&& message.content.some((block) => block.type === "text" && digest(block.text) === page.digest);
				});
			if (read && read.replay === undefined && !resultVisible) {
				delete entry.read;
				lines.push(`Read ${path} again so every page is visible. In codemode use text(await tools.read(...)) for one page per call, with a line limit small enough to display it in full.`);
				continue;
			}
			if (!read || read.nextOffset !== undefined) {
				lines.push(`Read ${readRequest(workspace.root, entry)} with Pi's native read tool before modifying ${owner}.`);
				continue;
			}
			if (resultVisible) lines.push(`Apply the full read of ${path} above only to ${owner} and its descendants.`);
			else if (read.replay !== undefined) {
				lines.push(`Instructions from ${path}, only for ${owner} and its descendants\n${read.replay.replace(/^\uFEFF/, "").split("\n").map((line) => `    ${line}`).join("\n")}`);
			}
			delivered.set(key, entry.file.revision);
		}
		if (mutationProblem) {
			lines.push(mutationProblem);
			mutationProblem = undefined;
		}
		if (active.size === 0) clearProjection();
		if (lines.length === 0) return;
		return { messages: [...messages, {
			role: "custom", customType: "nested-project-instructions", display: false, timestamp: Date.now(),
			content: `${MARKER}\nApply more specific instructions within their scope. Follow explicit user instructions and higher-priority rules.\n\n${lines.join("\n\n")}`,
		}] };
	}
}
