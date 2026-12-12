// The bundled personas as ONE set (elite is a deliberately larger, separate prompt).
//
// What a persona declares is data the runtime acts on, and the parsers are lenient by design (an unknown
// key is dropped, an unknown strategy param only warns). So a typo in a bundled file is silent in
// production; these tests are where it fails loudly. The stance prompts have their own size budget
// and supply domain topics to shared skill discovery.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { parseYamlSubset, splitFrontmatter } from "../../../src/core/frontmatter.ts";
import { parseAgent } from "../../../src/agents/agent.ts";
import { parseTeams, rosterSpec } from "../../../src/orchestration/roster.ts";
import { knownParams, validateRequiredParams } from "../../../src/orchestration/strategy.ts";
import { parsePersona, resolveCouncilInvocation } from "../../../src/persona/persona.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const ALL_PERSONAS = readdirSync(`${ROOT}personas`)
	.filter((f) => f.endsWith(".md"))
	.map((f) => {
		const text = readFileSync(`${ROOT}personas/${f}`, "utf8");
		return { name: f.slice(0, -3), fm: parseYamlSubset(splitFrontmatter(text).frontmatter), persona: parsePersona(text, f)! };
	});
const SET = ALL_PERSONAS.filter(({ name }) => name !== "elite");
const BUNDLED_AGENTS = new Set(
	readdirSync(`${ROOT}agents`)
		.filter((f) => f.endsWith(".md"))
		.map((f) => parseYamlSubset(splitFrontmatter(readFileSync(`${ROOT}agents/${f}`, "utf8")).frontmatter).name as string),
);
const TEAMS = parseTeams(readFileSync(`${ROOT}teams.yaml`, "utf8"));

/** Each bundled persona and the method it declares as its own: what `council` runs when the call omits all three. */
const DECLARED_METHOD: Record<string, { strategy: string; roster: string; params: Record<string, unknown> } | undefined> = {
	audit: { strategy: "synthesize", roster: "review", params: { synthesizer: "reviewer" } },
	data: { strategy: "critic-loop", roster: "repair", params: { rounds: 3 } },
	dev: { strategy: "critic-loop", roster: "repair", params: { rounds: 3 } },
	judge: { strategy: "judge", roster: "magi", params: { judge: "reviewer", contract: "default" } },
	magi: { strategy: "magi", roster: "magi", params: {} },
	minimal: undefined,
	multiagent: undefined,
	planner: { strategy: "critic-loop", roster: "design", params: { rounds: 2 } },
	researcher: undefined,
	reverser: undefined,
	swarm: { strategy: "map", roster: "swarm", params: { ownership: "declare" } },
};

test("the bundled persona set is the one these tests describe", () => {
	assert.deepEqual(SET.map((p) => p.name).sort(), Object.keys(DECLARED_METHOD).sort());
});

test("every bundled persona has the same frontmatter shape: identity, one-line description, uniform prompt mode", () => {
	const ORDER = ["name", "label", "persona", "description", "coaching", "systemPromptMode", "preferredTools", "delegation", "council"];
	for (const { name, fm, persona } of SET) {
		const keys = Object.keys(fm);
		assert.deepEqual(keys, ORDER.filter((k) => keys.includes(k)), `${name}: frontmatter keys use the shared order`);
		for (const required of ["name", "label", "persona", "description", "systemPromptMode", "preferredTools"]) assert.ok(keys.includes(required), `${name}: declares ${required}`);
		assert.equal(fm.name, name);
		assert.equal(persona.isPersona, true);
		assert.equal(persona.systemPromptMode, "append", `${name}: keeps Pi's own tool guidance`);
		const description = persona.description ?? "";
		assert.ok(description.length >= 80 && description.length <= 290, `${name}: description is one line saying what it is for (${description.length} chars)`);
		assert.match(description, /\bPick\b/, `${name}: description says when to pick it`);
		if ("coaching" in fm) assert.equal(fm.coaching, true, `${name}: coaching is only ever stated as true`);
	}
});

test("bundled tool preferences match the personas' work", () => {
	const preferences: Record<string, string[]> = {
		audit: ["grep", "code_outline"],
		data: ["find", "grep", "code_outline"],
		dev: ["find", "grep", "ls", "code_outline", "powershell"],
		elite: ["find", "grep", "ls", "code_outline", "powershell"],
		judge: ["council"],
		magi: ["council"],
		minimal: [],
		multiagent: ["delegate", "intercom"],
		planner: ["find", "code_outline"],
		researcher: ["find", "grep"],
		reverser: ["find", "grep", "ls", "code_outline"],
		swarm: ["find", "council"],
	};
	assert.deepEqual(ALL_PERSONAS.map(({ name }) => name).sort(), Object.keys(preferences).sort());
	for (const { name, fm, persona } of ALL_PERSONAS) {
		assert.deepEqual(fm.preferredTools, preferences[name], `${name}: authored preferences`);
		assert.deepEqual(persona.preferredTools, preferences[name], `${name}: parsed preferences`);
	}
});

const SKILL_TOPICS: Record<string, RegExp> = {
	audit: /trust boundaries|regression coverage/i,
	data: /schema evolution|statistical inference/i,
	dev: /regression testing|debugging/i,
	judge: /comparative evaluation|decision criteria/i,
	magi: /structured decision analysis|risk assessment/i,
	minimal: /domain.*artifact.*method/i,
	multiagent: /workstream.*(?:diagnosis|implementation)/i,
	planner: /interface evolution|data migration/i,
	researcher: /standards research|source corroboration/i,
	swarm: /safe parallel writes|batch processing/i,
};

test("stance prompts stay compact and give shared discovery domain-specific topics", () => {
	for (const { name, persona } of SET) {
		if (name === "reverser") continue;
		const body = persona.body.trim();
		assert.match(body, /^You (?:are|supervise) /, `${name}: starts with its stance`);
		assert.ok(Buffer.byteLength(body) <= 1300, `${name}: stance body exceeds 1300 bytes`);
		const lenses = body.split(/\r?\n\r?\n/).filter((paragraph) => paragraph.startsWith("**Skill lens.** "));
		assert.equal(lenses.length, 1, `${name}: supplies one skill lens`);
		const lens = lenses[0]!.replace(/\s+/g, " ");
		const topics = SKILL_TOPICS[name];
		assert.ok(topics, `${name}: has expected discovery topics`);
		assert.match(lens, topics, `${name}: discovery topics fit its stance`);
		assert.doesNotMatch(lens, /`|SKILL\.md|\bskills\/|\*\*Skill lens\.\*\* (?:search|load|read)\b/i, `${name}: leaves discovery mechanics to the shared layer`);
		assert.doesNotMatch(body, /end your turn|the call returns (?:it|them) inline|\btool_search\b/i, `${name}: leaves wake and discovery guidance to the shared layer`);
	}
});

test("Minimal defaults to one line and preserves decisive steps", () => {
	const body = SET.find(({ name }) => name === "minimal")!.persona.body.replace(/\s+/g, " ");
	assert.match(body, /chat default: one line\. One word if enough/i);
	assert.match(body, /give only decisive steps in order/i);
	assert.match(body, /asks for detail or when they prevent a consequential misread/i);
});

test("Reverser keeps its prompt structure and size budget", () => {
	const body = SET.find(({ name }) => name === "reverser")!.persona.body.trim();
	assert.match(body, /^You are /, "starts with its identity");
	assert.deepEqual([...body.matchAll(/^\*\*([^*]+?)\.\*\* /gm)].map((m) => m[1]), ["Method", "Evidence bar", "Reporting", "Boundaries"]);
	const bytes = Buffer.byteLength(body);
	assert.ok(bytes >= 1200 && bytes <= 2500, `Reverser body is 1.2-2.5 KB (${bytes} B)`);
	assert.match(
		body.replace(/\s+/g, " "),
		/end your turn: (?:the|their) [\w ,'-]+ wakes? you(?: once)? \(headless: the call returns (?:it|them) inline\)/,
		"says to end the turn and that the result wakes it",
	);
	assert.doesNotMatch(body, /\b(?:scopeRoe|requiredArtifacts|stopConditions)\b|intercom|untrusted|\bpeek\b|\bsleep\b/i);
});

test("every bundled persona's declared method is valid against the strategy registry, the teams and the agents", () => {
	const personas = SET.map((p) => p.persona);
	for (const { name, fm, persona } of SET) {
		const expected = DECLARED_METHOD[name];
		if (!expected) {
			assert.equal(persona.council, undefined, `${name}: declares no council`);
			continue;
		}
		const council = persona.council!;
		assert.deepEqual(Object.keys(fm.council as object), Object.keys(council), `${name}: no council key is silently dropped by the parser`);
		const schema = knownParams(council.strategy!);
		assert.ok(schema, `${name}: strategy "${council.strategy}" is registered`);
		for (const key of Object.keys(council.params ?? {})) assert.ok(key in schema, `${name}: "${key}" is a param of ${council.strategy}`);
		assert.equal(validateRequiredParams(council.strategy!, council.params ?? {}), undefined, `${name}: every required param is valid`);
		const team = TEAMS[council.roster!];
		assert.ok(team && team.length > 0, `${name}: roster "${council.roster}" is a team`);
		for (const member of team) assert.ok(BUNDLED_AGENTS.has(rosterSpec(member).agent), `${name}: ${rosterSpec(member).agent} is a bundled agent`);
		for (const [param, value] of Object.entries(council.params ?? {})) {
			if (schema[param]?.type === "agent") assert.ok(BUNDLED_AGENTS.has(value as string), `${name}: params.${param} names a bundled agent`);
		}
		// The persona's defaults are its method: a council call that omits everything must resolve to exactly them.
		const resolved = resolveCouncilInvocation(personas, persona, {});
		assert.deepEqual(resolved.ok && resolved.value, { ...expected, persona: name });
	}
});

test("every bundled persona leaves tool grants to the session rather than imposing allow or deny lists", () => {
	// Elite has a separate prompt budget, but shares this policy-ownership contract.
	for (const file of readdirSync(`${ROOT}personas`).filter((f) => f.endsWith(".md"))) {
		const text = readFileSync(`${ROOT}personas/${file}`, "utf8");
		const fm = parseYamlSubset(splitFrontmatter(text).frontmatter);
		assert.equal(fm.tools, undefined, `${file}: no persona-level tool allow/deny`);
		assert.equal(parsePersona(text, file)!.tools, undefined, `${file}: no parsed tool restriction`);
	}
});

test("every bundled persona's delegation policy is spelled as the parser reads it", () => {
	const POLICY_KEYS = ["preferDirect", "requireBrief", "outputContract", "requireDisjointWrites", "requireFreshVerification", "verificationAgents"];
	const policies: Record<string, unknown> = {};
	for (const { name, fm, persona } of SET) {
		if (fm.delegation !== undefined) {
			const declared = Object.keys(fm.delegation as object);
			for (const key of declared) assert.ok(POLICY_KEYS.includes(key), `${name}: delegation.${key} is a policy key`);
			assert.deepEqual(Object.keys(persona.delegation ?? {}), declared, `${name}: no delegation key is silently dropped by the parser`);
			for (const agent of persona.delegation?.verificationAgents ?? []) assert.ok(BUNDLED_AGENTS.has(agent), `${name}: verification agent ${agent} is bundled`);
			policies[name] = persona.delegation;
		}
	}
	// A persona that launches writers carries a call-time gate: capabilities are enforced, never prompt-only.
	assert.deepEqual(policies.swarm, { requireBrief: true, requireDisjointWrites: true });
	assert.deepEqual(policies.multiagent, { requireBrief: true, requireDisjointWrites: true });
	assert.deepEqual(policies.reverser, { requireBrief: true, requireDisjointWrites: true });
	assert.deepEqual(policies.audit, { requireBrief: true });
	assert.deepEqual(policies.data, {
		requireBrief: true,
		requireDisjointWrites: true,
		requireFreshVerification: true,
		verificationAgents: ["verifier"],
	});
	assert.deepEqual(policies.planner, { preferDirect: true });
	assert.deepEqual(policies.researcher, { preferDirect: true });
	assert.deepEqual(policies.minimal, { preferDirect: true });
	assert.deepEqual(policies.dev, {
		requireBrief: true,
		requireDisjointWrites: true,
		requireFreshVerification: true,
		verificationAgents: ["verifier"],
	});
	assert.deepEqual(SET.filter((p) => p.persona.coaching).map((p) => p.name).sort(), ["data", "dev", "multiagent", "planner", "researcher", "reverser", "swarm"]);
});

// The bundled agents and teams as ONE set. `evidence-verifier` is the security chain's agent and, like `elite`,
// is a deliberately separate prompt: it is left out of every size and wording rule here.
const AGENT_FILES = readdirSync(`${ROOT}agents`).filter((f) => f.endsWith(".md") && f !== "evidence-verifier.md");
const agentText = (name: string): string => readFileSync(`${ROOT}agents/${name}.md`, "utf8");
const agentBody = (name: string): string => splitFrontmatter(agentText(name)).body.trim();

test("every bundled agent says BE BRIEF. BE CLEAR. and stays within its size budget", () => {
	// Less context per leg is the point: a ratchet, not a target. Raise one only with a reason.
	const BUDGET: Record<string, number> = { architect: 1600, balthasar: 1500, casper: 1500, melchior: 1500, operator: 3000, research: 2200, reviewer: 2400, scout: 1300, verifier: 2000 };
	assert.deepEqual(AGENT_FILES.map((f) => f.slice(0, -3)).sort(), Object.keys(BUDGET).sort(), "every bundled agent has a size budget");
	for (const [name, max] of Object.entries(BUDGET)) {
		const body = agentBody(name);
		assert.ok(body.includes("**BE BRIEF. BE CLEAR.**"), `${name}: says BE BRIEF. BE CLEAR.`);
		assert.ok(Buffer.byteLength(body) <= max, `${name}: body is ${Buffer.byteLength(body)} B, budget ${max} B`);
	}
});

test("architect plans and never edits; reviewer critiques code AND plans without being strict", () => {
	const architect = parseAgent(agentText("architect"), "architect.md")!;
	assert.deepEqual(architect.tools, ["read", "grep", "find", "ls", "code_outline"], "architect stays read-only while gaining syntax-only outlines");
	for (const heading of ["Goal", "Non-goals", "Steps", "Risks", "Open decisions"]) assert.ok(agentBody("architect").includes(`**${heading}:**`), `architect reports ${heading}`);
	const reviewer = agentBody("reviewer");
	assert.match(reviewer, /\*\*PLAN\*\* \(a plan or document\)/, "reviewer has a plan/document lens");
	assert.match(reviewer, /`LGTM` whenever nothing must-fix remains/, "a plan with no must-fix item passes");
	assert.match(reviewer, /nits go in a separate optional list and never block `LGTM`/);
});

test("only the bundled read-only scout, reviewer, and architect receive code_outline", () => {
	for (const [name, tools] of [
		["scout", ["read", "grep", "find", "ls", "code_outline"]],
		["reviewer", ["read", "grep", "find", "code_outline"]],
		["architect", ["read", "grep", "find", "ls", "code_outline"]],
	] as const) assert.deepEqual(parseAgent(agentText(name), `${name}.md`)?.tools, tools, `${name} retains its exact narrow tool list`);
	for (const name of AGENT_FILES.map((file) => file.slice(0, -3)).filter((name) => !["scout", "reviewer", "architect"].includes(name))) {
		assert.ok(!parseAgent(agentText(name), `${name}.md`)?.tools?.includes("code_outline"), `${name} was not granted code_outline`);
	}
});

test("Audit's review team starts with correctness and keeps the review lenses independent", () => {
	const audit = SET.find(({ name }) => name === "audit")!.persona;
	assert.equal(audit.council?.params?.peers, undefined, "Audit leaves cross-talk off");
	assert.equal(knownParams("synthesize")?.peers?.default, false, "synthesis defaults to independent gatherers");
	const review = TEAMS.review!.map(rosterSpec);
	assert.equal(review.length, 4);
	assert.ok(review.every((m) => m.agent === "reviewer"));
	assert.deepEqual(review.map((m) => /Focus ONLY on the (\w+) lens/.exec(m.role ?? "")?.[1]), ["CORRECTNESS", "SECURITY", "PERFORMANCE", "TESTS"]);
	for (const lens of review.map((m) => /Focus ONLY on the (\w+) lens/.exec(m.role ?? "")![1])) assert.ok(agentBody("reviewer").includes(`**${lens}:**`), `reviewer defines the ${lens} lens`);
	assert.deepEqual(TEAMS.design?.map((m) => rosterSpec(m).agent), ["architect", "reviewer"], "design is the critic-loop pair: generator, then critic");
});

test("operator keeps the surrender markers the runtime scans for, and the sentence that says so", () => {
	const operator = agentBody("operator");
	assert.ok(operator.includes("`[BLOCKED: need X]` (X = the missing external capability) and `FLAG: UNKNOWN` (a flag or secret objective you did not obtain)"));
	assert.ok(operator.includes("The runtime scans the whole report for both and flags the result to the supervisor for verification: write them only to surrender, never in quotes or prose."));
});
