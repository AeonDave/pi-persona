/**
 * Persona delegation/tool gating — pure. The `tool_call` hook consults the
 * persona's resolved `EffectiveCapabilities` (built once on activation) so every
 * tool call / delegate target passes the same unified, deny-wins gate (I4).
 * Delegate target extraction reads structured params (`agent` / `tasks[].agent`),
 * never fragile text parsing.
 */

import { canCallTool, canDelegateTo, ungrantableTools, type EffectiveCapabilities } from "../core/capabilities.ts";

/** Pull the delegate target agent names out of a delegate tool call's input. */
export function extractDelegateTargets(input: unknown): string[] {
	if (!input || typeof input !== "object") return [];
	const o = input as Record<string, unknown>;
	const targets: string[] = [];
	if (typeof o.agent === "string") targets.push(o.agent);
	if (Array.isArray(o.tasks)) {
		for (const t of o.tasks) {
			if (t && typeof t === "object" && typeof (t as Record<string, unknown>).agent === "string") {
				targets.push((t as Record<string, unknown>).agent as string);
			}
		}
	}
	return targets;
}

function requestedTools(records: unknown[]): string[] {
	const selected = new Set<string>();
	for (const record of records) {
		if (!record || typeof record !== "object" || Array.isArray(record)) continue;
		const { tools } = record as Record<string, unknown>;
		if (Array.isArray(tools)) for (const tool of tools) if (typeof tool === "string") selected.add(tool);
	}
	return [...selected];
}

/** The tool overrides a delegate call requests for its sub-agents (single + tasks[]). */
function extractDelegateTools(input: unknown): string[] {
	if (!input || typeof input !== "object") return [];
	const { tasks } = input as Record<string, unknown>;
	return requestedTools(Array.isArray(tasks) ? [input, ...tasks] : [input]);
}

/** The tool grants a council call requests for its legs: inline `members[].tools`, and any
 *  inline actor param carrying `tools` (`params.judge`, `params.critic`, … — every strategy
 *  parses those as a roster member, so scanning all params cannot miss a newly added one). */
function extractCouncilTools(input: unknown): string[] {
	if (!input || typeof input !== "object") return [];
	const { members, params } = input as Record<string, unknown>;
	const actors = params && typeof params === "object" ? Object.values(params) : [];
	return requestedTools(Array.isArray(members) ? [...members, ...actors] : actors);
}

export interface GateResult {
	block: true;
	reason: string;
}

function gateWorkerTools(caps: EffectiveCapabilities, persona: string, worker: string, selectors: string[]): GateResult | undefined {
	const rejected = ungrantableTools(caps, selectors);
	if (rejected === "limit") return { block: true, reason: `Persona "${persona}" could not verify the wildcard grant within its pattern limit. List the required tool names explicitly.` };
	if (rejected.length) return { block: true, reason: `Persona "${persona}" cannot grant a ${worker} tools it lacks: ${rejected.join(", ")}.` };
	return undefined;
}

/** Decide whether a tool call is blocked by the active capabilities; undefined = allow. */
export function gateToolCall(
	caps: EffectiveCapabilities,
	personaLabel: string,
	toolName: string,
	input: unknown,
	delegateTool = "delegate",
): GateResult | undefined {
	if (!canCallTool(caps, toolName)) {
		return { block: true, reason: `Persona "${personaLabel}" may not use tool: ${toolName}.` };
	}
	if (toolName === "council") {
		// I4 for council: an inline member/actor is a sub-agent leg, so the same escalation rule applies.
		return gateWorkerTools(caps, personaLabel, "council member", extractCouncilTools(input));
	}
	if (toolName !== delegateTool) return undefined;

	const blocked = extractDelegateTargets(input).filter((t) => !canDelegateTo(caps, t));
	if (blocked.length > 0) {
		// Self-correcting: name what IS allowed, so a persona-gated refusal teaches the fix
		// instead of reading like "delegation doesn't work here".
		const allowed = [...caps.delegateTargets];
		const hint =
			allowed.length > 0
				? ` Allowed targets: ${allowed.slice(0, 12).join(", ")}${allowed.length > 12 ? ", …" : ""}.`
				: " This persona has no delegate targets.";
		return { block: true, reason: `Persona "${personaLabel}" may not delegate to: ${blocked.join(", ")}.${hint}` };
	}
	// I4: a sub-agent's tool override cannot exceed the persona's own capabilities —
	// otherwise a tools-restricted persona could escalate via `delegate({ tools: [...] })`.
	return gateWorkerTools(caps, personaLabel, "sub-agent", extractDelegateTools(input));
}
