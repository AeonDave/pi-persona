/**
 * Shared primitive types and small validators used across pi-persona.
 *
 * Pure module — no Pi imports. Keep this to genuinely cross-cutting primitives;
 * module-specific types live with their module.
 */

import type { DefectCheck } from "./defects.ts";
import type { Permission } from "./permissions.ts";

export type { Permission };

/** Strategy-owned review observation, separate from worker output and execution state. */
export interface CriticReview {
	readonly status: "approved" | "exhausted" | "unverified" | "cancelled";
	/** Review rounds entered, including a failed or interrupted critique. */
	readonly rounds: number;
	/** Opt-in defect reviews only. A failed/interrupted round adds no observation. */
	readonly checks?: readonly DefectCheck[];
}

/** Pi reasoning/effort levels (mirrors `@earendil-works/pi-ai`'s `ThinkingLevel`). Keep in lockstep
 *  with upstream: `max` was added in pi 0.80.6 (above `xhigh`). If pi's union widens again, add the
 *  new level here too — `pi.getThinkingLevel()` returns the upstream union, so a missing member here
 *  is a hard compile error where the host reads it (see `PersonaHost.getThinkingLevel`). */
export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

export function isThinkingLevel(x: unknown): x is ThinkingLevel {
	return typeof x === "string" && (THINKING_LEVELS as readonly string[]).includes(x);
}

/** How a persona body joins Pi's system prompt: its own section, or the prompt opening. */
export type SystemPromptMode = "append" | "replace";

export function asSystemPromptMode(x: unknown, fallback: SystemPromptMode): SystemPromptMode {
	return x === "append" || x === "replace" ? x : fallback;
}
