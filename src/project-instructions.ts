import { realpathSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { getAgentDir, type ContextEventResult, type ContextWithSystemEvent, type ExtensionAPI, type ExtensionContext, type ToolCallEventResult } from "@earendil-works/pi-coding-agent";
import { cliContextFilesDisabled } from "./extension/pi-cli-args.ts";
import {
	displayPath, instructionIn, instructionsFor, isInstructionName, isWithin, MAX_INSTRUCTION_FILES, pathKey, resolveTarget,
	type InstructionFile,
} from "./project-instructions/files.ts";

const ACCESS_TOOLS = new Set(["read", "ls", "find", "grep"]);
const MUTATION_TOOLS = new Set(["edit", "write"]);
const MAX_IN_FLIGHT = 32;
const MARKER = "[Nested project instructions]";

interface LoadedInstructions {
	text: string;
	toolCallId: string;
	parentToolCallId: string | undefined;
}

interface ActiveInstructions {
	file: InstructionFile;
	loaded?: LoadedInstructions;
	problem?: string;
}

interface ReadAccess {
	path: string;
	file?: InstructionFile;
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

function fullText(result: unknown, bytes: number): string | undefined {
	if (!result || typeof result !== "object" || !("content" in result) || !Array.isArray(result.content)
		|| result.content.length !== 1 || !("structuredContent" in result)) return;
	const [block] = result.content as unknown[];
	if (!block || typeof block !== "object" || !("type" in block) || block.type !== "text"
		|| !("text" in block) || typeof block.text !== "string" || result.structuredContent !== block.text
		|| Buffer.byteLength(block.text, "utf8") !== bytes || block.text.includes("\uFFFD") || block.text.includes("\0")) return;
	return block.text;
}

/** Independent Pi extension. Native successful reads are the only source of instruction text. */
export default function projectInstructions(pi: ExtensionAPI): void {
	if (cliContextFilesDisabled(process.argv)) return;
	let workspace: { cwd: string; root: string } | undefined;
	const active = new Map<string, ActiveInstructions>();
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
		preRead.clear();
		observed.clear();
		delivered.clear();
		mutationProblem = undefined;
	}

	function schedule(file: InstructionFile): ActiveInstructions {
		enableProjection();
		const current = active.get(file.key);
		const entry = current?.file.revision === file.revision ? current : { file };
		remember(active, file.key, entry, MAX_INSTRUCTION_FILES);
		return entry;
	}

	function scope(path: string): InstructionFile[] {
		return workspace ? instructionsFor(workspace.root, path) : [];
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
			if (files.length === 0) return;
			const scheduled = files.map(schedule);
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
			const unread = pending.filter((entry) => !entry.loaded);
			if (unread.length > 0) {
				const names = unread.map(({ file }) => displayPath(workspace!.root, file.path)).join(", ");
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
		if (candidate && toolName === "read" && (input.offset === undefined || input.offset === 1) && input.limit === undefined) {
			remember(observed, toolCallId, { path: input.path, file: candidate }, MAX_IN_FLIGHT);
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
			if (access.file) {
				const current = instructionIn(dirname(target));
				if (!current || current.key !== pathKey(target) || current.key !== access.file.key || current.revision !== access.file.revision) return;
				const entry = schedule(current);
				const text = !event.isError && event.durationMs !== undefined ? fullText(event.result, current.bytes) : undefined;
				if (text === undefined) {
					delete entry.loaded;
					delivered.delete(current.key);
					entry.problem = "was denied, filtered, or returned without a whole UTF-8 text result";
				} else {
					delete entry.problem;
					entry.loaded = { text, toolCallId: event.toolCallId, parentToolCallId: event.parentToolCallId };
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
		if (!workspace || !ctx.isProjectTrusted() || (active.size === 0 && !mutationProblem)) return;
		const lines: string[] = [];
		const readAvailable = nativeReadAvailable(pi);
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
				if (!readAvailable) delete entry.loaded;
				lines.push(`${path} ${problem ?? "requires an authorized native read"}. Ask the operator to resolve this before modifying ${owner}.`);
				continue;
			}
			const loaded = entry.loaded;
			if (!loaded) {
				lines.push(`Read ${path} in full with Pi's native read tool before modifying ${owner}.`);
				continue;
			}
			delivered.set(key, entry.file.revision);
			const resultVisible = !loaded.parentToolCallId && messages.some((message) => message.role === "toolResult"
				&& message.toolCallId === loaded.toolCallId && !message.isError && message.content.length === 1
				&& message.content[0]?.type === "text" && message.content[0].text === loaded.text);
			if (resultVisible) lines.push(`Apply the full read of ${path} above only to ${owner} and its descendants.`);
			else lines.push(`Instructions from ${path}, only for ${owner} and its descendants\n${loaded.text.replace(/^\uFEFF/, "").split("\n").map((line) => `    ${line}`).join("\n")}`);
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
