import { relative } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { matchesPiTool } from "../core/permissions.ts";
import { parsePiCliArgs } from "./pi-cli-args.ts";

const SEARCH_TOOLS = ["grep", "find", "ls"] as const;
const WINDOWS_TOOLS = ["powershell"] as const;
const NATIVE_TOOLS: readonly string[] = [...SEARCH_TOOLS, ...WINDOWS_TOOLS];
const BASE_DEFAULTS = ["read", "bash", "edit", "write"] as const;

interface HostTool {
	name: string;
	sourceInfo: { source: string; path?: string };
	exposure?: string;
}

/** A replacement with the same name is not necessarily read-only. */
export function isWorkspaceReader(tool: HostTool, ownExtensionPath: string | undefined): boolean {
	const { name, sourceInfo } = tool;
	if (name === "code_outline") {
		return Boolean(ownExtensionPath && sourceInfo.path && relative(ownExtensionPath, sourceInfo.path) === "");
	}
	return sourceInfo.source === "builtin" && (name === "read" || SEARCH_TOOLS.some(reader => reader === name));
}

function hasNativeBase(tools: readonly HostTool[], active: readonly string[]): boolean {
	return BASE_DEFAULTS.every(name => active.includes(name) && tools.some(tool => tool.name === name && tool.sourceInfo.source === "builtin"));
}

function appliesOnPlatform(name: string, platform: string): boolean {
	return platform === "win32" || !WINDOWS_TOOLS.some(tool => tool === name);
}

/** Host-native tools that exist in this session and are appropriate for this OS. */
export function nativeToolNames(
	tools: readonly HostTool[],
	platform: string,
): string[] {
	const available = new Set(tools.filter((tool) => tool.sourceInfo.source === "builtin").map((tool) => tool.name));
	return NATIVE_TOOLS.filter(name => appliesOnPlatform(name, platform) && available.has(name));
}

/** Add native defaults only when the agent definition did not explicitly choose a tool set. */
export function withNativeToolDefaults(tools: readonly string[] | undefined, names: readonly string[]): string[] | undefined {
	if (tools !== undefined || names.length === 0) return tools === undefined ? undefined : [...tools];
	return names.map((name) => `+${name}`);
}

/** A configured defaultTools list is an explicit host choice; only augment Pi's implicit defaults. */
export function nativeToolsForHostDefaults(defaultTools: readonly string[] | undefined, names: readonly string[]): string[] {
	return defaultTools === undefined ? [...names] : [];
}

/** CLI tool selectors are an explicit host allowlist; the extension must not widen it. */
function selectsToolLoadout({ tools, noTools, noBuiltinTools }: ReturnType<typeof parsePiCliArgs>): boolean {
	return tools !== undefined || noTools === true || noBuiltinTools === true;
}

export function cliToolLoadoutIsExplicit(argv: readonly string[]): boolean {
	return selectsToolLoadout(parsePiCliArgs(argv));
}

export interface ToolAdvice {
	defaultTools: readonly string[] | undefined;
	applicablePreferences: string[] | undefined;
	active: string[];
	inactive: string[];
	denied: string[];
	unavailable: string[];
	indirect: string[];
	missingDefaults: string[];
	/** Only Pi's own tools can be persisted by /doctor, never arbitrary persona preferences. */
	proposal?: string[];
	restriction?: string;
	optionalSearch?: boolean;
	codemodeWarning?: string;
}

function eligible(tool: HostTool, ownExtensionPath: string | undefined): boolean {
	const { name, exposure, sourceInfo } = tool;
	if (name === "codemode" || name === "tool_search") return sourceInfo.source === "builtin" && exposure === "model-only";
	if (exposure !== undefined && exposure !== "direct") return false;
	if (NATIVE_TOOLS.includes(name)) return sourceInfo.source === "builtin";
	if (name === "code_outline") return isWorkspaceReader(tool, ownExtensionPath);
	// Pi may retain an MCP registration even when the SDK prevented its activation.
	return !name.startsWith("mcp__") && !["list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"].includes(name);
}

/** A preference can add advice, not a grant. An explicit empty preference list opts out. */
export function resolveToolPreferences(options: {
	defaultTools: readonly string[] | undefined;
	tools: readonly HostTool[];
	active: readonly string[];
	platform: string;
	argv: readonly string[];
	allows: (name: string) => boolean;
	preferredTools?: readonly string[];
	codemodeOnly?: boolean;
	ownExtensionPath?: string;
}): ToolAdvice {
	const { defaultTools, tools, active, platform, argv, allows, preferredTools } = options;
	const applicablePreferences = preferredTools?.filter(name => appliesOnPlatform(name, platform));
	const result: ToolAdvice = { defaultTools, applicablePreferences, active: [], inactive: [], denied: [], unavailable: [], indirect: [], missingDefaults: [] };
	const cli = parsePiCliArgs(argv);
	const general = [...NATIVE_TOOLS.filter(name => appliesOnPlatform(name, platform)), "codemode"];
	for (const name of new Set([...(applicablePreferences ?? []), ...general])) {
		const tool = tools.find(t => t.name === name);
		if (!allows(name) || cli.noTools || matchesPiTool(name, cli.excludeTools ?? [])) result.denied.push(name);
		else if (!tool || tool.exposure === "hidden") result.unavailable.push(name);
		else if (active.includes(name)) result.active.push(name);
		else if (tool.exposure === "codemode" || tool.exposure === "deferred") result.indirect.push(name);
		else result.inactive.push(name);
	}
	if (selectsToolLoadout(cli) || cli.excludeTools !== undefined) result.restriction = "Explicit CLI tool selection or exclusions";
	else if (Array.isArray(defaultTools) && !defaultTools.length) result.restriction = "defaultTools: [] restricts built-in tools";
	else if (defaultTools !== undefined && (!Array.isArray(defaultTools) ||
		!defaultTools.every(entry => typeof entry === "string" && /^\+[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$/u.test(entry)))) {
		result.restriction = "Explicit, subtractive or unsupported defaultTools";
	} else if (!hasNativeBase(tools, active)) result.restriction = "Incomplete native base tool set";
	if (result.restriction || preferredTools?.length === 0) return result;

	const native = nativeToolNames(tools, platform);
	// The first explicit defaultTools stops Persona adding native defaults. Carry them
	// over, but never undo a manual deactivation, substitution or persona restriction.
	if (defaultTools === undefined && native.some(name => !result.active.includes(name))) {
		result.restriction = "Cannot preserve all implicit native defaults under this selection";
		return result;
	}
	result.missingDefaults = result.inactive.filter(name => !defaultTools?.includes(`+${name}`) &&
		eligible(tools.find(t => t.name === name)!, options.ownExtensionPath));
	if (options.codemodeOnly && result.missingDefaults.includes("codemode")) {
		result.codemodeWarning = 'codemode.mode is "only": enabling codemode hides other direct tool declarations from the model.';
	}
	if (!active.includes("tool_search") && !defaultTools?.includes("+tool_search") && !applicablePreferences?.includes("tool_search") &&
		allows("tool_search") && tools.some(t => t.name === "tool_search" && eligible(t, options.ownExtensionPath))) {
		result.optionalSearch = true;
	}
	const additions = result.missingDefaults.filter(name => general.includes(name));
	if (additions.length) result.proposal = [...(defaultTools ?? native.map(name => `+${name}`)), ...additions.map(name => `+${name}`)];
	return result;
}

export function toolAdvisory(advice: ToolAdvice, names = advice.missingDefaults): string | undefined {
	if (!names.length) return undefined;
	const preferred = names.filter(name => advice.applicablePreferences?.includes(name));
	const label = preferred.length === names.length ? "preferred" : preferred.length ? "recommended" : "native";
	const list = names.map(name => `+${name}`).join(", ");
	if (advice.defaultTools === undefined) return `${label} tools inactive. Consider ${list}. See /doctor to keep native defaults.`;
	return `${label} tools inactive. Add ${list} to Pi's defaultTools. See /doctor for details.`;
}

/** Enable Pi's own inactive OS/search tools. Pi remains the source of their definitions,
 * execution, renderers, cancellation, output limits, and CLI/exclusion clamps. */
export function activateNativeTools(pi: ExtensionAPI, platform = process.platform): void {
	if (cliToolLoadoutIsExplicit(process.argv)) return;
	const hostTools = pi.getAllTools();
	const available = nativeToolNames(hostTools, platform);
	const names = nativeToolsForHostDefaults(pi.getSettings().defaultTools, available);
	if (names.length === 0) return;
	const active = pi.getActiveTools();
	// Pi does not expose the SDK's `noTools: "builtin"` through ExtensionAPI. Require the
	// complete ordinary base-tool set before adding defaults; a partial explicit loadout such
	// as `noTools: "builtin"` plus `tools: ["+read"]` must not be widened.
	if (!hasNativeBase(hostTools, active)) return;
	if (names.every((name) => active.includes(name))) return;
	pi.setActiveTools([...new Set([...active, ...names])]);
}
