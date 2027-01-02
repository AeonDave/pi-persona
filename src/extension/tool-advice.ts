/** What the operator could enable, and why not. Nothing here activates a tool. */
import { matchesPiTool } from "../core/permissions.ts";
import { appliesOnPlatform, hasNativeBase, isWorkspaceReader, NATIVE_TOOLS, nativeToolNames, selectsToolLoadout, type HostTool } from "../engine/native-tools.ts";
import { parsePiCliArgs } from "../io/pi-cli-args.ts";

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
