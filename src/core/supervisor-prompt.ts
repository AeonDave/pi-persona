/**
 * The supervisor's share of the system prompt, in Pi's structured-prompt vocabulary.
 *
 * Pi builds the prompt from named sections and diffs them run to run: an unchanged section costs
 * nothing, a changed one is appended as one patch, and a model that accepts mid-conversation system
 * messages keeps its cached prefix. pi-persona contributes its text as its own sections and never
 * replaces the prompt, so Pi's sections (project context, skills, the builtin `codemode` and
 * `mcp_servers` listings) always reach the model. Pure: no Pi imports.
 */
import type { SystemPromptMode } from "./types.ts";

/** pi-persona's section names, in render order. Namespaced, so another extension's section cannot
 *  silently overwrite one, and each satisfies Pi's `^[a-z][a-z0-9_-]*$` (an invalid name fails the run). */
export const SUPERVISOR_SECTIONS = [
	"persona",
	"persona_runtime",
	"persona_clock",
	"persona_delegation",
	"persona_exocom",
	"persona_exocom_pending",
] as const;

export type SupervisorSection = (typeof SUPERVISOR_SECTIONS)[number];

export interface SupervisorPrompt {
	/** A `replace` persona's body. It opens the prompt in place of Pi's default preamble, tool list,
	 *  rules and docs, exactly as a `SYSTEM.md` does; every other section stays. */
	opening?: string | undefined;
	/** Absent or blank entries contribute nothing. */
	sections: { [K in SupervisorSection]?: string | undefined };
}

export interface PersonaPromptSource {
	systemPromptMode?: SystemPromptMode;
	body: string;
}

/** Where a persona's body goes: the prompt opening (`replace`) or the `persona` section (`append`,
 *  the default). A blank body contributes nothing, so Pi's own prompt stands. */
export function personaPrompt(persona: PersonaPromptSource | undefined): { opening?: string; persona?: string } {
	const body = persona?.body.trim();
	if (!body) return {};
	return persona?.systemPromptMode === "replace" ? { opening: body } : { persona: body };
}

/** The part of Pi's `systemPromptOptions` this module writes. */
export interface SupervisorPromptTarget {
	customPrompt?: string;
	sections: Record<string, string>;
}

/** Write the prompt into Pi's chained options: the opening as `customPrompt`, each non-blank section in
 *  {@link SUPERVISOR_SECTIONS} order. Pi starts every run from an empty section map, so a section left
 *  out here is removed from the model's prompt, and one whose text is unchanged costs nothing. */
export function applySupervisorPrompt(target: SupervisorPromptTarget, prompt: SupervisorPrompt): void {
	if (prompt.opening) target.customPrompt = prompt.opening;
	for (const [name, text] of supervisorEntries(prompt.sections)) target.sections[name] = text;
}

/** The same contribution appended to a prompt an earlier extension already forced. That prompt is
 *  opaque, so the opening cannot replace anything there and is appended as the `persona` section. */
export function appendSupervisorPrompt(forced: string, prompt: SupervisorPrompt): string {
	const sections = prompt.opening ? { ...prompt.sections, persona: prompt.opening } : prompt.sections;
	// Pi's own rendering: each section XML-wrapped by name, joined by a blank line.
	const rendered = supervisorEntries(sections).map(([name, text]) => `<${name}>\n${text}\n</${name}>`);
	return [forced, ...rendered].filter(Boolean).join("\n\n");
}

function supervisorEntries(sections: SupervisorPrompt["sections"]): Array<[SupervisorSection, string]> {
	return SUPERVISOR_SECTIONS.flatMap((name) => {
		const text = sections[name]?.trim();
		return text ? [[name, text] as [SupervisorSection, string]] : [];
	});
}
