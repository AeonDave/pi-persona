/**
 * Built-in strategy registry — TS modules conforming to the `Strategy` interface.
 * A future loader for user-authored `strategies/*.js` (same SDK, trusted/project-
 * gated code) would register through the same map.
 */

import { parseAuxActor } from "./params.ts";
import type { RosterMember } from "./roster.ts";
import type { Strategy, StrategyParam } from "./sdk.ts";
import { compete } from "./strategies/compete.ts";
import { councilRounds } from "./strategies/council-rounds.ts";
import { criticLoop } from "./strategies/critic-loop.ts";
import { debate } from "./strategies/debate.ts";
import { fanout } from "./strategies/fanout.ts";
import { judge, MIN_JUDGE_CANDIDATES } from "./strategies/judge.ts";
import { magi } from "./strategies/magi.ts";
import { map } from "./strategies/map.ts";
import { pair } from "./strategies/pair.ts";
import { pipeline } from "./strategies/pipeline.ts";
import { synthesize } from "./strategies/synthesize.ts";

const BUILTINS: Record<string, Strategy> = {
	fanout,
	pipeline,
	map,
	"critic-loop": criticLoop,
	"council-rounds": councilRounds,
	debate,
	magi,
	judge,
	pair,
	synthesize,
	compete,
};

export function getStrategy(name: string): Strategy | undefined {
	return Object.hasOwn(BUILTINS, name) ? BUILTINS[name] : undefined;
}

/** A nonempty panel can still be too small to produce a ruling. Discovery and
 * draft feedback only; a running strategy still accounts for every attempted leg. */
export function minimumPanelSize(name: string): number {
	if (name === "judge") return MIN_JUDGE_CANDIDATES;
	return name === "pair" || name === "debate" || name === "compete" ? 2 : 1;
}

/** Only these seats actually run. An explicit critic-loop actor replaces its
 * seat, unlike a judge or synthesizer which participates alongside a panel. */
export function usedSeats(name: string, team: RosterMember[], params: Record<string, unknown>): RosterMember[] {
	if (name === "pair" || name === "map") return team.slice(0, 2);
	if (name !== "critic-loop") return team;
	return team.slice(0, 2).filter((_, index) => {
		const key = index ? "critic" : "generator";
		return !parseAuxActor(params[key], key)?.ok;
	});
}

/** The registered built-in strategy names, sorted — for error messages and discovery. */
export function strategyNames(): string[] {
	return Object.keys(BUILTINS).sort();
}

/** A strategy's declared param schema, for discovery (`/doctor`) and the council tool's
 *  lenient unknown-key warning. Known param-less strategies return an empty schema;
 *  `undefined` is reserved for an unknown strategy. */
export function knownParams(name: string): Record<string, StrategyParam> | undefined {
	const strategy = getStrategy(name);
	return strategy ? (strategy.params ?? {}) : undefined;
}

/** One line per strategy for the council tool's description, generated from the registry:
 *  `- name(params, required*) — when; roster: positions; default team X.` Guidance on which method fits a
 *  problem class lives with the method, so it cannot drift from what the code does. */
export function strategyCatalog(eligibleTeams?: Readonly<Record<string, readonly string[]>>): string {
	return strategyNames()
		.map((name) => {
			const s = BUILTINS[name] as Strategy;
			const keys = Object.keys(s.params ?? {}).map((k) => (s.required?.includes(k) ? `${k}*` : k));
			const head = `- ${name}${keys.length > 0 ? `(${keys.join(", ")})` : ""}`;
			// Only a strategy switch selects its team. Restating the active method keeps the profile panel.
			const team = !s.team ? ""
				: eligibleTeams && !Object.hasOwn(eligibleTeams, s.team) ? "; default team unavailable"
				: `; default team ${s.team}`;
			return `${head}${s.when ? ` — ${s.when}` : ""}${s.roster ? `; roster: ${s.roster}` : ""}${team}.`;
		})
		.join("\n");
}

/** Diagnose absent required params or malformed required actors before council setup.
 *  Required actors use the same parser as strategy execution. Strategy lookup and optional
 *  parameters belong to the caller and the strategy respectively. */
export function validateRequiredParams(name: string, params: Record<string, unknown>): string | undefined {
	const strategy = getStrategy(name);
	const missing: string[] = [];
	for (const key of strategy?.required ?? []) {
		const value = params[key];
		const definition = strategy?.params?.[key];
		if (value === undefined || value === null || (typeof value === "string" && !value.trim())) {
			missing.push(`params.${key} — ${definition?.doc ?? "required"}`);
			continue;
		}
		if (definition?.type === "agent") {
			const actor = parseAuxActor(value, key);
			if (actor?.ok === false) return `"${name}": ${actor.error}`;
		}
	}
	if (missing.length === 0) return undefined;
	return `"${name}" requires ${missing.join("; ")}`;
}
