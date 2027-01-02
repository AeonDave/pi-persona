import { matchesPiTool } from "../core/permissions.ts";

/** The worker registers the outline tool only when named explicitly and permitted by Pi's exclusions. */
export function workerGrantsOutline(tools: readonly string[] | undefined, exclusions: readonly string[] | undefined): boolean {
	return tools?.includes("code_outline") === true && !matchesPiTool("code_outline", exclusions ?? []);
}

/** Pi lists every installed skill to a worker that can use one of these, because it can open the files. */
const SKILL_READERS = ["read", "bash"];

/** An extension offering `skill_search` can shorten Pi's skill list only for a worker allowed to call it, so the
 *  list and the search go together. The worker can already open those files, and Pi ignores the name when no
 *  extension registers it. Assigned skills replace the list: no search needed. */
export function withSkillSearch(
	tools: readonly string[] | undefined,
	exclusions: readonly string[] | undefined,
	assignedSkills: readonly string[] | undefined,
): string[] | undefined {
	if (tools === undefined) return undefined;
	const excluded = (name: string) => matchesPiTool(name, exclusions ?? []);
	const searchable = !assignedSkills?.length && !matchesPiTool("skill_search", tools) && !excluded("skill_search")
		&& SKILL_READERS.some((name) => matchesPiTool(name, tools) && !excluded(name));
	return searchable ? [...tools, "skill_search"] : [...tools];
}

/** Preserve absent/default and explicit empty grants when adding runtime-owned custom tools. */
export function mergeSessionToolAllowlist(tools: readonly string[] | undefined, customNames: readonly string[]): string[] | undefined {
	if (tools === undefined) return undefined;
	if (tools.length === 0) return [];
	return [...new Set([...tools, ...customNames])];
}
