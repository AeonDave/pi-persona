import { matchesPiTool } from "../core/permissions.ts";

/** The worker registers the outline tool only when named explicitly and permitted by Pi's exclusions. */
export function workerGrantsOutline(tools: readonly string[] | undefined, exclusions: readonly string[] | undefined): boolean {
	return tools?.includes("code_outline") === true && !matchesPiTool("code_outline", exclusions ?? []);
}

/** Preserve absent/default and explicit empty grants when adding runtime-owned custom tools. */
export function mergeSessionToolAllowlist(tools: readonly string[] | undefined, customNames: readonly string[]): string[] | undefined {
	if (tools === undefined) return undefined;
	if (tools.length === 0) return [];
	return [...new Set([...tools, ...customNames])];
}
