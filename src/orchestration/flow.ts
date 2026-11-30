/**
 * Flows (v0.5) — a declarative DAG over strategies. A `*.flow.json` file names phases,
 * each running a strategy over a roster, wired by `needs` edges. JSON-first (the magi
 * council's ruling): `JSON.parse` + a hand-rolled validator (no new deps), the DAG
 * pinned per run via the contract hasher and journaled for resume. This module is the
 * PURE core — schema, validation, and topological order; the runner (engine + journal
 * injected) lives alongside in `flow-run.ts`.
 */

import { stableHash } from "../core/contract.ts";

export interface FlowPhase {
	id: string;
	strategy: string;
	roster?: string;
	needs?: string[];
	params?: Record<string, unknown>;
	/** A checkpoint: after this phase completes, require approval before its dependents run. */
	gate?: boolean | "plan";
}

export interface FlowSpec {
	name: string;
	description?: string;
	/** How a dependent phase receives its upstream phases' output. `inline` (the default,
	 *  and still first-class) embeds each upstream result's full fenced body in the dependent's
	 *  task; `reference` embeds only a bounded preview plus the archived result reference — the
	 *  dependent reads the rest through the scoped `read_result` tool (see flow-run.ts). */
	handoff?: "inline" | "reference";
	phases: FlowPhase[];
}

export type FlowParse = { ok: true; flow: FlowSpec } | { ok: false; error: string };
export type TopoResult = { ok: true; order: string[] } | { ok: false; error: string };

/** A stable sha256 over the spec — the flow half of a run's identity, and the journal file name's
 *  hash (`journalFileName`): a hot reload of the file can't change an in-flight run. */
export function flowHash(spec: FlowSpec): string {
	return stableHash(spec);
}

/** The pinned run identity (I3) recorded in every journal line: flow + task + cwd. A resume
 *  skips finished phases only for the SAME flow on the SAME task in the SAME project; a failed
 *  `flow X` on task A must never feed its phases' output to `flow X` on task B. */
export function flowRunHash(spec: FlowSpec, task: string, cwd: string): string {
	return stableHash({ flow: flowHash(spec), task: task.trim(), cwd });
}

function isObject(x: unknown): x is Record<string, unknown> {
	return typeof x === "object" && x !== null && !Array.isArray(x);
}

/** Kahn's algorithm over `needs` edges → a dependency-respecting order, or a cycle error. */
export function topoOrder(phases: FlowPhase[]): TopoResult {
	const ids = new Set(phases.map((p) => p.id));
	const indeg = new Map<string, number>();
	const dependents = new Map<string, string[]>(); // a phase → the phases that need it
	for (const p of phases) indeg.set(p.id, 0);
	for (const p of phases) {
		for (const n of p.needs ?? []) {
			if (!ids.has(n)) return { ok: false, error: `phase "${p.id}" needs unknown phase "${n}"` };
			indeg.set(p.id, (indeg.get(p.id) ?? 0) + 1);
			dependents.set(n, [...(dependents.get(n) ?? []), p.id]);
		}
	}
	const queue = phases.filter((p) => (indeg.get(p.id) ?? 0) === 0).map((p) => p.id);
	const order: string[] = [];
	while (queue.length > 0) {
		const id = queue.shift() as string;
		order.push(id);
		for (const dep of dependents.get(id) ?? []) {
			const d = (indeg.get(dep) ?? 0) - 1;
			indeg.set(dep, d);
			if (d === 0) queue.push(dep);
		}
	}
	if (order.length !== phases.length) return { ok: false, error: "flow has a cycle" };
	return { ok: true, order };
}

/** Parse + validate a `*.flow.json` into a runnable FlowSpec (or a clear error). The name is
 *  taken as the flow's IDENTITY and kept verbatim, path-hostile characters and all: the journal
 *  filename it becomes is derived from it (`journalFileName`, flow-journal.ts), not spelled by it. */
export function parseFlow(content: string): FlowParse {
	let raw: unknown;
	try {
		raw = JSON.parse(content);
	} catch {
		return { ok: false, error: "flow is not valid JSON" };
	}
	if (!isObject(raw)) return { ok: false, error: "flow must be a JSON object" };
	if (typeof raw.name !== "string" || !raw.name.trim()) return { ok: false, error: "flow.name is required" };
	if (!Array.isArray(raw.phases) || raw.phases.length === 0) return { ok: false, error: "flow.phases must be a non-empty array" };

	const phases: FlowPhase[] = [];
	const seen = new Set<string>();
	for (const [i, p] of (raw.phases as unknown[]).entries()) {
		if (!isObject(p)) return { ok: false, error: `phase ${i} must be an object` };
		if (typeof p.id !== "string" || !p.id.trim()) return { ok: false, error: `phase ${i} needs an id` };
		if (seen.has(p.id)) return { ok: false, error: `duplicate phase id "${p.id}"` };
		if (typeof p.strategy !== "string" || !p.strategy.trim()) return { ok: false, error: `phase "${p.id}" needs a strategy` };
		seen.add(p.id);
		const phase: FlowPhase = { id: p.id, strategy: p.strategy };
		if (p.roster !== undefined) {
			if (typeof p.roster !== "string" || !p.roster.trim()) return { ok: false, error: `phase "${p.id}".roster must be a non-empty string` };
			phase.roster = p.roster;
		}
		if (p.needs !== undefined) {
			if (!Array.isArray(p.needs) || !p.needs.every((n): n is string => typeof n === "string")) {
				return { ok: false, error: `phase "${p.id}".needs must be an array of phase IDs (strings)` };
			}
			phase.needs = p.needs;
		}
		if (p.params !== undefined) {
			if (!isObject(p.params)) return { ok: false, error: `phase "${p.id}".params must be an object` };
			phase.params = p.params;
		}
		if (p.gate !== undefined && typeof p.gate !== "boolean" && p.gate !== "plan") return { ok: false, error: `phase "${p.id}".gate must be a boolean or "plan"` };
		if (p.gate === true || p.gate === "plan") phase.gate = p.gate;
		phases.push(phase);
	}

	const topo = topoOrder(phases);
	if (!topo.ok) return { ok: false, error: topo.error };

	const flow: FlowSpec = { name: raw.name, phases };
	if (typeof raw.description === "string") flow.description = raw.description;
	if (raw.handoff !== undefined) {
		if (raw.handoff !== "inline" && raw.handoff !== "reference") {
			return { ok: false, error: `flow.handoff must be "inline" or "reference" (got ${JSON.stringify(raw.handoff)})` };
		}
		flow.handoff = raw.handoff;
	}
	return { ok: true, flow };
}

/** Bind a parsed flow to the live strategy registry + team names. `parseFlow` is
 *  structural (JSON + DAG); this is the discovery check so a typo cannot start a run. */
export function verifyFlowRefs(
	flow: FlowSpec,
	known: { strategies: readonly string[]; teams: ReadonlySet<string> },
): { ok: true; flow: FlowSpec } | { ok: false; error: string; phaseId: string } {
	for (const phase of flow.phases) {
		if (!known.strategies.includes(phase.strategy)) {
			return { ok: false, error: `unknown strategy "${phase.strategy}"`, phaseId: phase.id };
		}
		if (phase.roster && !known.teams.has(phase.roster)) {
			return { ok: false, error: `unknown roster "${phase.roster}"`, phaseId: phase.id };
		}
	}
	return { ok: true, flow };
}
