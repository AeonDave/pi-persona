import { relative } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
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

/** Describe Pi's active selection, then narrow activation advice to safe additions to an additive profile. */
export function resolveToolPreferences(options: {
	defaultTools: readonly string[] | undefined;
	tools: readonly HostTool[];
	active: readonly string[];
	platform: string;
	argv: readonly string[];
	allows: (name: string) => boolean;
	preferredTools?: readonly string[];
	ownExtensionPath?: string;
}): { applicablePreferences: string[] | undefined; active: string[]; missingDefaults: string[] } {
	const { defaultTools, tools, active, platform, argv, allows, preferredTools } = options;
	const applicablePreferences = preferredTools?.filter(name => appliesOnPlatform(name, platform));
	const result = {
		applicablePreferences,
		active: (applicablePreferences ?? []).filter(name => active.includes(name) && allows(name)),
		missingDefaults: [] as string[],
	};
	if (!Array.isArray(defaultTools) || defaultTools.length === 0 ||
		!defaultTools.every(entry => typeof entry === "string" && /^\+[^\s,+*-][^\s,*]*$/u.test(entry))) return result;
	const cli = parsePiCliArgs(argv);
	if (selectsToolLoadout(cli) || cli.excludeTools !== undefined || !hasNativeBase(tools, active)) return result;
	const native = nativeToolNames(tools, platform);
	const candidates = applicablePreferences ?? native;
	result.missingDefaults = candidates.filter(name => {
		if (active.includes(name) || defaultTools.includes(`+${name}`) || !allows(name)) return false;
		const tool = tools.find(t => t.name === name);
		if (!tool || (tool.exposure !== undefined && tool.exposure !== "direct")) return false;
		if (NATIVE_TOOLS.includes(name)) return native.includes(name);
		if (name === "code_outline") return isWorkspaceReader(tool, options.ownExtensionPath);
		// Pi can retain a direct MCP tool in the registry even when an SDK allowlist prevents its activation.
		return !name.startsWith("mcp__") && !["list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource"].includes(name);
	});
	return result;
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
