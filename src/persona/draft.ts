import { canFanOut, resolveCapabilities } from "../core/capabilities.ts";
import { asBoolean, asStringArray, parseYamlSubset, splitFrontmatter } from "../core/frontmatter.ts";
import { isAllowed, type Permission } from "../core/permissions.ts";
import { MAX_DEFECT_ROUNDS } from "../core/defects.ts";
import { isThinkingLevel } from "../core/types.ts";
import { parseAuxActor } from "../orchestration/params.ts";
import { rosterSpec, type RosterMember } from "../orchestration/roster.ts";
import { knownParams, minimumPanelSize, usedSeats, validateRequiredParams } from "../orchestration/strategy.ts";
import { isValidDefectRoundCount } from "../orchestration/strategies/critic-loop.ts";
import { mapOwnership } from "../orchestration/strategies/map.ts";
import { resolveStrategyName } from "./orchestrate.ts";
import { expandCouncilPreset, parsePersona, resolveCouncilInvocation, type CouncilSpec } from "./persona.ts";

export interface DraftCatalog {
	/** An omitted persona/agent collision reserves its name, but has no selectable label. */
	personas: readonly { name: string; label?: string }[];
	agents: readonly string[];
	delegateDefaultAllow?: boolean;
	teams: Readonly<Record<string, RosterMember[]>>;
	contracts: readonly string[];
	presets: Record<string, Partial<CouncilSpec>>;
}

type Fields = Record<string, unknown>;
const PERSONA_KEYS = ["name", "label", "persona", "description", "model", "thinking", "systemPromptMode",
	"delegate", "tools", "preferredTools", "orchestration", "council", "delegation", "coaching"];
const POLICY_KEYS = ["preferDirect", "requireBrief", "requireDisjointWrites", "requireFreshVerification", "verificationAgents", "outputContract"];
const STRATEGY_KEYS = ["strategy", "roster", "params"];
const PERSONA_COMMAND = /^(?:off|list|seed|restore|reload|models(?: .*)?)$/;

function isMap(value: unknown): value is Fields {
	return value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

function isNameList(value: unknown, nestedLists: ReadonlySet<unknown[]>): boolean {
	// Pi preserves array-item spaces and treats brackets in names literally.
	if (Array.isArray(value)) return !nestedLists.has(value) && value.every(item => typeof item === "string" && item && item === item.trim());
	// An unclosed inline list or map survives the subset parser as a scalar.
	return asStringArray(value)?.every(name => !(name.startsWith("[") && !name.endsWith("]"))
		&& !(name.startsWith("{") && !name.endsWith("}"))) ?? false;
}

/** Preview only: report authored fields the runtime ignores and refs absent from this catalog. */
export function checkPersonaDraft(content: string, catalog: DraftCatalog): string[] {
	const issues: string[] = [];
	const add = (field: string, message: string) => {
		if (issues.length < 5) issues.push(`${field}: ${message}`);
	};
	const knownKeys = (raw: Fields, allowed: readonly string[], field: string) => {
		if (Object.keys(raw).some((key) => !allowed.includes(key))) add(field, "contains an unknown field.");
	};
	const block = (key: string, value: unknown, allowed: readonly string[]) => {
		if (value === undefined) return;
		if (!isMap(value)) return add(key, "expected a map.");
		knownKeys(value, allowed, key);
		return value;
	};
	const checkContract = (field: string, name: string) => {
		if (name !== "default" && !catalog.contracts.includes(name)) add(field, "contract is not in the catalog.");
	};
	const permitted = (agent: string, allow: Permission | undefined) => isAllowed(agent, allow, catalog.delegateDefaultAllow);
	const checkStrategy = (field: string, allow: Permission | undefined, strategy: string | undefined, params: Fields = {}, roster?: string, members?: RosterMember[]) => {
		const team = members ?? (roster && Object.hasOwn(catalog.teams, roster) ? catalog.teams[roster] : undefined);
		const source = members ? field + ".members" : field + ".roster";
		if (!team?.length) {
			if (roster || (strategy && strategy !== "critic-loop")) add(source, "choose a non-empty team from the catalog.");
		} else {
			const seats = strategy ? usedSeats(strategy, team, params) : team;
			if (seats.some(member => !catalog.agents.includes(rosterSpec(member).agent))) add(source, "contains an agent not in the catalog.");
			else if (strategy && seats.some(member => !permitted(rosterSpec(member).agent, allow))) add(source, "contains a worker excluded by the effective delegation rules.");
			if (strategy && team.length < minimumPanelSize(strategy)) {
				add(source, `this strategy needs at least ${minimumPanelSize(strategy)} members for a result.`);
			}
		}
		if (!strategy) return;
		const schema = knownParams(strategy);
		if (!schema) return add(`${field}.strategy`, "unknown strategy.");
		if (validateRequiredParams(strategy, params)) add(`${field}.params`, "required parameters are missing or invalid.");
		knownKeys(params, Object.keys(schema), `${field}.params`);
		// Use registry-owned keys, never authored keys, in diagnostics.
		for (const [key, spec] of Object.entries(schema)) {
			const path = `${field}.params.${key}`;
			if (spec.type === "agent") {
				const actor = Object.hasOwn(params, key) ? parseAuxActor(params[key], key) : undefined;
				if (actor?.ok === false) add(path, "expected an agent name or member map.");
				else if (actor?.ok && !catalog.agents.includes(actor.spec.agent)) add(path, "agent is not in the catalog.");
				else if (actor?.ok && !permitted(actor.spec.agent, allow)) add(path, "worker excluded by the effective delegation rules.");
				else if (!actor && spec.rosterIndex !== undefined && !team?.[spec.rosterIndex]
					&& typeof spec.default === "string" && spec.default) {
					if (!catalog.agents.includes(spec.default)) add(path, "default agent is not in the catalog.");
					else if (!permitted(spec.default, allow)) add(path, "default worker excluded by the effective delegation rules.");
				}
				continue;
			}
			if (!Object.hasOwn(params, key)) continue;
			const value = params[key];
			if (strategy === "critic-loop" && key === "rounds" && params.defects === true && !isValidDefectRoundCount(value)) {
				add(path, `defect review requires 1–${MAX_DEFECT_ROUNDS} integer rounds.`);
			} else if (typeof value !== spec.type) add(path, `expected a ${spec.type} value.`);
			else if (strategy === "map" && key === "ownership" && mapOwnership(value) !== value) {
				add(path, "expected off, declare or enforce; other values disable ownership checks.");
			} else if (key === "contract" && typeof value === "string" && value.trim()) checkContract(path, value.trim());
		}
	};

	try {
		const { frontmatter, body } = splitFrontmatter(content);
		const nestedLists = new Set<unknown[]>();
		const fm = parseYamlSubset(frontmatter, nestedLists);
		if (!isMap(fm)) return ["frontmatter: expected a plain map."];
		const persona = parsePersona(content, "draft");
		if (!persona) add("name", "a non-empty name is required.");
		else if (/[/\\:*?"<>|]|^\.{1,2}$|[. ]$/.test(persona.name) || PERSONA_COMMAND.test(persona.name)) {
			add("name", "choose a filename-safe name distinct from /persona commands.");
		} else {
			const otherLabel = (value: string) => catalog.personas.some(p => p.name !== persona.name && p.label === value);
			if (catalog.personas.some(p => p.name === persona.name) || catalog.agents.includes(persona.name)) add("name", "already used by a persona or agent.");
			if (otherLabel(persona.name)) add("name", "matches a loaded persona display label.");
			if (persona.label !== persona.name) {
				if (PERSONA_COMMAND.test(persona.label)) add("label", "matches a /persona command; choose a different label.");
				if (catalog.personas.some(p => p.name === persona.label)) add("label", "matches a different persona name.");
				if (otherLabel(persona.label)) add("label", "matches a different persona display label.");
			}
		}
		if (!body) add("body", "a supervisor prompt is required.");
		if (fm.persona !== true) add("persona", "use the boolean true.");
		if (Object.hasOwn(fm, "permissions")) add("permissions", "ignored; use tools or delegate.");
		knownKeys(fm, [...PERSONA_KEYS, "permissions"], "frontmatter");
		if (fm.systemPromptMode !== undefined && fm.systemPromptMode !== persona?.systemPromptMode) add("systemPromptMode", "expected append or replace.");
		if (fm.coaching !== undefined && asBoolean(fm.coaching) === undefined) add("coaching", "expected a boolean.");
		if (fm.thinking !== undefined && !isThinkingLevel(persona?.thinking)) add("thinking", "unknown thinking level.");
		if (fm.model !== undefined && !persona?.model) add("model", "expected a model name.");
		if (fm.preferredTools !== undefined && (!Array.isArray(fm.preferredTools) || fm.preferredTools.length !== persona?.preferredTools?.length)) {
			add("preferredTools", "expected a list of distinct tool names without ignored entries.");
		}
		// Mind is an internal delegation permission, not an installed worker for rosters.
		if (persona?.delegate?.allow?.some(name => name !== "mind" && !/[*?]/.test(name) && !catalog.agents.includes(name))) {
			add("delegate.allow", "contains an agent not in the catalog.");
		}

		for (const key of ["tools", "delegate"] as const) {
			const raw = fm[key];
			if (raw === undefined) continue;
			if (isMap(raw)) {
				knownKeys(raw, ["allow", "deny"], key);
				if (Object.keys(raw).length === 0) add(key, "expected allow or deny.");
				for (const rule of ["allow", "deny"]) {
					if (Object.hasOwn(raw, rule) && !isNameList(raw[rule], nestedLists)) add(`${key}.${rule}`, "expected a flat list of names without leading or trailing spaces.");
				}
			} else if (!isNameList(raw, nestedLists)) add(key, "expected a flat list of names or an allow/deny map.");
		}

		const policy = block("delegation", fm.delegation, POLICY_KEYS);
		const delegation = persona?.delegation;
		if (policy) {
			for (const key of POLICY_KEYS) {
				if (Object.hasOwn(policy, key) && (!Object.hasOwn(delegation ?? {}, key)
					|| (key === "verificationAgents" && !isNameList(policy[key], nestedLists)))) add(`delegation.${key}`, "invalid policy value.");
			}
			if (delegation?.outputContract) checkContract("delegation.outputContract", delegation.outputContract);
			if (delegation?.verificationAgents?.some((agent) => !catalog.agents.includes(agent))) add("delegation.verificationAgents", "contains an agent not in the catalog.");
		}

		// Check the draft's structural gate, not the editor session's active tools.
		const canSpawn = canFanOut(resolveCapabilities({
			allToolNames: ["delegate"], knownAgents: [], permissions: persona ?? {},
		}));
		for (const field of ["orchestration", "council"] as const) {
			const extraKeys = field === "council" ? ["preset", "members"] : ["mode", "members"];
			const raw = block(field, fm[field], [...STRATEGY_KEYS, ...extraKeys]);
			if (!raw || !persona) continue;
			for (const key of field === "council" ? ["strategy", "roster", "preset"] : ["strategy", "roster"]) {
				if (Object.hasOwn(raw, key) && (typeof raw[key] !== "string" || !raw[key].trim())) add(`${field}.${key}`, "expected a non-empty name.");
			}
			if (Object.hasOwn(raw, "params") && !isMap(raw.params)) add(`${field}.params`, "expected a map.");

			if (field === "orchestration") {
				const orch = persona.orchestration;
				if (!orch) continue;
				if (Object.hasOwn(raw, "members")) add("orchestration.members", "ignored in frontmatter; use a named roster.");
				if (orch.mode === "strategy" && !orch.strategy) {
					add("orchestration.strategy", "required in strategy mode.");
					continue;
				}
				const strategy = resolveStrategyName(orch);
				if (strategy && !canSpawn) add(field, "this draft's tools deny delegation.");
				checkStrategy(field, persona.delegate, strategy, orch.params, orch.roster);
				continue;
			}

			if (!canSpawn) add(field, "this draft's tools deny delegation.");
			const council = persona.council;
			if (council?.membersProblem) add("council.members", "expected a non-empty list of valid members.");
			if (council?.preset && !Object.hasOwn(catalog.presets, council.preset)) {
				add("council.preset", "preset is not in the catalog.");
				continue;
			}
			const expanded = council && expandCouncilPreset(council, catalog.presets);
			if (!expanded?.strategy && !expanded?.members && !expanded?.membersProblem) {
				add("council.strategy", "declare a strategy, members, or a preset supplying a strategy.");
				continue;
			}
			const resolved = resolveCouncilInvocation([], { ...persona, council: expanded }, {});
			if (!resolved.ok) continue; // An invalid members block was already diagnosed above.
			const { strategy, roster, members, params } = resolved.value;
			checkStrategy(field, persona.delegate, strategy, params, roster, members);
		}
	} catch (error) {
		// Native parser errors may contain arbitrary draft text; never forward them.
		if (error instanceof Error && error.message.startsWith('orchestration "mode:')) add("orchestration.mode", "unknown mode.");
		else add("frontmatter", "could not parse draft values.");
	}
	return issues;
}
