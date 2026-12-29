import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { installedContractNames } from "../../../src/core/contract.ts";
import { isAllowed } from "../../../src/core/permissions.ts";
import { loadContracts, loadDefinitions, loadPresets } from "../../../src/loader.ts";
import { parseTeams } from "../../../src/orchestration/roster.ts";
import { checkPersonaDraft, type DraftCatalog } from "../../../src/persona/draft.ts";
import { parsePersona } from "../../../src/persona/persona.ts";

const catalog: DraftCatalog = {
	personas: [{ name: "existing-supervisor" }],
	agents: ["writer", "reader"],
	teams: { panel: ["writer", { agent: "reader" }], magi: ["reader"], broken: ["unlisted-agent"], empty: [] },
	contracts: ["report"],
	presets: { review: { strategy: "judge", roster: "panel", params: { judge: "unlisted-agent", contract: "report" } } },
};

const draft = (extra: string, name = "sample-supervisor", marker = "true", body = "Coordinate the work.") =>
	`---\nname: ${name}\npersona: ${marker}\n${extra}\n---\n${body}`;
const check = (extra: string) => checkPersonaDraft(draft(extra), catalog);

function reports(issues: string[], field: string): void {
	assert.ok(issues.some((issue) => issue.startsWith(`${field}:`)), `Expected an issue for ${field}; got ${JSON.stringify(issues)}`);
}

test("accepts native supervisor syntax without checking installed models or tools", () => {
	assert.deepEqual(check(`
model: provider/future-model
preferredTools: [future-tool]
tools: { allow: [], deny: [future-tool] }
delegate: writer
systemPromptMode: replace
coaching: false
`), []);
	assert.deepEqual(check(`
delegation: { requireBrief: true, outputContract: report, verificationAgents: [reader] }
council: { preset: review, params: { judge: { agent: reader, skills: [future-skill], model: provider/future-model } } }
orchestration: { mode: parallel, roster: panel }
`), []);
});

test("a blocked delegate tool disables a council or required run, not a solo profile", () => {
	const closed = { ...catalog, delegateDefaultAllow: false };
	reports(checkPersonaDraft(draft("council: { strategy: magi }"), closed), "council.roster");
	assert.deepEqual(checkPersonaDraft(draft("delegate: [reader]\ncouncil: { strategy: magi }"), closed), []);
	const blocked = "tools: { deny: [deleg*] }\n";
	reports(check(blocked + "council: { strategy: magi }"), "council");
	reports(check(blocked + "orchestration: { mode: parallel, roster: panel }"), "orchestration");
	assert.deepEqual(check(blocked + "orchestration: { mode: solo }"), []);
	assert.deepEqual(check("tools: { allow: [council] }\ncouncil: { strategy: magi }"), []);
});

test("uses native council fallback and inline roster precedence", () => {
	assert.deepEqual(check("council: { strategy: magi }"), []);
	assert.deepEqual(check("council: { strategy: fanout }\norchestration: { mode: solo, roster: panel }"), []);
	assert.deepEqual(check(`
council:
  strategy: fanout
  roster: ignored-when-inline
  members:
    - writer
    - { agent: reader, role: second perspective }
`), []);
	assert.deepEqual(check("council: { members: [reader] }"), []);
	assert.deepEqual(check("orchestration: { strategy: critic-loop, params: { generator: writer, critic: reader } }"), []);
});

test("requires a name, prompt body and a boolean persona marker; uses the parsed collision name", () => {
	reports(checkPersonaDraft(draft("", "[]"), catalog), "name");
	reports(checkPersonaDraft(draft("", "sample-supervisor", "true", "  \n"), catalog), "body");
	reports(checkPersonaDraft(draft("", "sample-supervisor", '"true"'), catalog), "persona");
	reports(checkPersonaDraft(draft("", '"  existing-supervisor  "'), catalog), "name");
	reports(checkPersonaDraft(draft("", "writer"), catalog), "name");
});

test("previews catch unusable command names and silently discarded settings", () => {
	for (const name of ["off", "reload", "models", "../other", "two/parts", "order:desk"]) {
		reports(checkPersonaDraft(draft("", name), catalog), "name");
	}
	for (const label of ["off", "list", "seed", "models dev", "reload", "restore"]) {
		reports(check(`label: "${label}"`), "label");
	}
	assert.deepEqual(check("label: Office"), []);
	for (const [extra, field] of [
		["systemPromptMode: override", "systemPromptMode"], ["thinking: huge", "thinking"],
		["preferredTools: [read, not valid]", "preferredTools"], ["coaching: sometimes", "coaching"],
		["model: []", "model"], ["delegate: { allow: [missing] }", "delegate.allow"],
	] as const) reports(check(extra), field);
	assert.deepEqual(check("delegate: { allow: [wri*, reader] }"), []);
});

test("reports ignored or invalid permission, policy and orchestration fields", () => {
	for (const [extra, field] of [
		["permissions: { tools: [read] }", "permissions"],
		["otherUnknownKey: true", "frontmatter"],
		["tools: { alow: [future-tool] }", "tools"],
		["tools: { allow: false }", "tools.allow"],
		["delegate: false", "delegate"],
		["delegation: { requireBrieff: true }", "delegation"],
		["delegation: { requireBrief: maybe }", "delegation.requireBrief"],
		["delegation: { verificationAgents: false }", "delegation.verificationAgents"],
		["delegation: { outputContract: unknown }", "delegation.outputContract"],
		["delegation: { verificationAgents: [unknown] }", "delegation.verificationAgents"],
		["orchestration: { mode: parallel, roster: panel, members: [reader] }", "orchestration.members"],
		["orchestration: { mode: unknown }", "orchestration.mode"],
	] as const) reports(check(extra), field);
});

test("reports unusable strategies, presets, rosters, members and strategy params", () => {
	for (const [extra, field] of [
		["orchestration: { mode: strategy }", "orchestration.strategy"],
		["orchestration: { strategy: unknown }", "orchestration.strategy"],
		["orchestration: { mode: pipeline }", "orchestration.roster"],
		["orchestration: { mode: parallel, roster: broken }", "orchestration.roster"],
		["council: { strategy: fanout, params: [] }", "council.params"],
		["council: { roster: panel }", "council.strategy"],
		["council: { stratgy: fanout }", "council"],
		["council: { strategy: unknown }", "council.strategy"],
		["council: { preset: constructor, strategy: fanout }", "council.preset"],
		["council: { strategy: fanout, roster: missing }", "council.roster"],
		["council: { strategy: fanout, roster: empty }", "council.roster"],
		["council: { strategy: fanout, roster: broken }", "council.roster"],
		["council: { strategy: fanout, roster: panel, members: [] }", "council.members"],
		["council: { strategy: fanout, members: [missing] }", "council.members"],
		["council: { strategy: judge, roster: panel }", "council.params"],
		["council: { strategy: judge, roster: panel, params: { judg: reader } }", "council.params"],
		["council: { preset: review }", "council.params.judge"],
		["council: { strategy: judge, roster: panel, params: { judge: reader, contract: unknown } }", "council.params.contract"],
	] as const) reports(check(extra), field);
});

test("draft warnings account for native permissions, minimum roster and default actors", () => {
	reports(check("tools:\n  deny: [write,\n    edit]"), "tools.deny");
	assert.deepEqual(check("delegate: { allow: [reader, mind] }"), []);
	reports(check("delegation: { verificationAgents: [mind] }"), "delegation.verificationAgents");
	for (const strategy of ["pair", "debate", "compete"]) {
		reports(check(`council: { strategy: ${strategy}, members: [reader] }`), "council.members");
		reports(check(`orchestration: { strategy: ${strategy}, roster: magi }`), "orchestration.roster");
	}
	reports(check("council: { strategy: judge, members: [reader], params: { judge: writer } }"), "council.members");
	assert.deepEqual(check("council: { strategy: judge, members: [writer, reader], params: { judge: writer } }"), []);
	const defaults = check("orchestration: { strategy: critic-loop }");
	reports(defaults, "orchestration.params.generator");
	reports(defaults, "orchestration.params.critic");
	reports(check("council: { strategy: critic-loop, members: [reader] }"), "council.params.critic");
	assert.deepEqual(check("council: { strategy: critic-loop, members: [reader], params: { critic: writer } }"), []);
	assert.deepEqual(check("orchestration: { strategy: critic-loop, roster: panel }"), []);
});

test("preview distinguishes catalog membership from a draft's own worker permissions", () => {
	const policy = "delegate: { allow: [reader] }\n";
	reports(check(policy + "council: { strategy: fanout, members: [writer] }"), "council.members");
	reports(check(policy + "council: { strategy: judge, members: [reader, reader], params: { judge: writer } }"), "council.params.judge");
	assert.deepEqual(check(policy + "council: { strategy: fanout, members: [reader] }"), []);
	assert.deepEqual(check(policy + "council: { strategy: critic-loop, roster: panel, params: { generator: reader } }"), [],
		"an override replaces the excluded roster member");
	reports(checkPersonaDraft(draft(policy + "council: { strategy: critic-loop, members: [reader] }"),
		{ ...catalog, agents: [...catalog.agents, "verifier"] }), "council.params.critic");
});

test("map ownership typos cannot silently preview as enforced checks", () => {
	const preview = (value: string) => check(`council: { strategy: map, roster: panel, params: { ownership: ${value} } }`);
	for (const allowed of ["off", "declare", "enforce"]) assert.deepEqual(preview(allowed), []);
	reports(preview("enfore"), "council.params.ownership");
});

test("critic-loop blank actors use the roster position before the named runtime default", () => {
	reports(check("council: { strategy: critic-loop, members: [writer], params: { critic: '' } }"), "council.params.critic");
	assert.deepEqual(check("council: { strategy: critic-loop, members: [writer, reader], params: { critic: '' } }"), []);
});

test("critic-loop defect reviews reject rounds outside the shared runtime bound only when enabled", () => {
	reports(check("council: { strategy: critic-loop, members: [writer, reader], params: { defects: true, rounds: 9 } }"), "council.params.rounds");
	assert.deepEqual(check("council: { strategy: critic-loop, members: [writer, reader], params: { defects: true, rounds: 8 } }"), []);
	assert.deepEqual(check("council: { strategy: critic-loop, members: [writer, reader], params: { rounds: 9 } }"), []);
});

test("preview rejects nested permissions without reinterpreting runtime selectors", () => {
	const nested = draft("tools:\n  deny: [write, [edit, bash]]");
	const permission = parsePersona(nested, "draft")?.tools;
	assert.deepEqual(permission?.deny, ["write", "[edit, bash]"], "runtime names stay literal, never silently flatten");
	assert.equal(isAllowed("write", permission), false);
	for (const name of ["edit", "bash"]) assert.equal(isAllowed(name, permission), true);
	reports(checkPersonaDraft(nested, catalog), "tools.deny");
	for (const item of ["[edit, bash]", "[edit]", "{x: edit}", "[]", "{}"]) {
		reports(check(`tools: { deny: [write, ${item}] }`), "tools.deny");
		reports(check(`tools: [read, ${item}]`), "tools");
		reports(check(`delegate: { deny: [${item}] }`), "delegate.deny");
	}
	reports(check("tools:\n  deny:\n    - write\n    - [edit, bash]"), "tools.deny");
	for (const valid of [
		"tools: { deny: [write, edit, bash] }",
		'tools: { deny: [write, "[edit, bash]", "{x: edit}", review[EU]] }',
		"tools:\n  deny: ['[edit]', '{edit}', review[EU]]",
		"tools:\n  deny:\n    - '[edit, bash]'",
	]) assert.deepEqual(check(valid), [], valid);
});

test("selectors reject accidental edge whitespace but preserve literal bracket names", () => {
	const spaced = draft('tools: { deny: [" write "] }');
	reports(checkPersonaDraft(spaced, catalog), "tools.deny");
	assert.equal(isAllowed("write", parsePersona(spaced, "draft")?.tools), true, "runtime retains array-item spaces, so this deny does not match");

	const clean = draft("tools: { deny: [write] }");
	assert.deepEqual(checkPersonaDraft(clean, catalog), []);
	assert.equal(isAllowed("write", parsePersona(clean, "draft")?.tools), false);

	const leading = draft('delegate: { allow: ["[review"] }');
	assert.equal(isAllowed("[review", parsePersona(leading, "draft")?.delegate), true);
	assert.deepEqual(checkPersonaDraft(leading, { ...catalog, agents: ["[review"] }), []);

	const literal = draft('delegate: { allow: ["review[EU]"] }');
	const literalCatalog = { ...catalog, agents: [...catalog.agents, "review[EU]"] };
	assert.deepEqual(checkPersonaDraft(literal, literalCatalog), []);
	assert.equal(isAllowed("review[EU]", parsePersona(literal, "draft")?.delegate), true);
});

test("draft names and labels warn on cross-persona collisions without comparing the draft's own name and label", () => {
	const namesAndLabels: DraftCatalog = {
		...catalog,
		personas: [...catalog.personas, { name: "other-canonical", label: "Other display" },
			{ name: "earlier", label: "same-as-draft-name" }],
	};
	reports(checkPersonaDraft(draft("", "same-as-draft-name"), namesAndLabels), "name");
	const canonicalPriority = checkPersonaDraft(draft("", "same-as-draft-name"), {
		...namesAndLabels,
		personas: [...namesAndLabels.personas, { name: "same-as-draft-name" }],
	});
	assert.ok(canonicalPriority.includes("name: matches a loaded persona display label."), "a canonical match must not hide a distinct label collision");
	reports(checkPersonaDraft(draft("label: other-canonical"), namesAndLabels), "label");
	reports(checkPersonaDraft(draft("label: Other display"), namesAndLabels), "label");
	assert.deepEqual(checkPersonaDraft(draft("label: self", "self"), namesAndLabels), []);
});

test("malformed frontmatter never throws and diagnostics do not echo draft data", () => {
	for (const content of ["---\nname: sample\npersona: true", draft("hidden-key: |\n  hidden-value"), draft("orchestration: { mode: hidden-value }")]) {
		const issues = checkPersonaDraft(content, catalog);
		assert.ok(issues.length > 0);
		assert.doesNotMatch(issues.join("\n"), /hidden-key|hidden-value/);
	}
	const issues = checkPersonaDraft(draft(`
permissions: hidden-value
hidden-key: true
tools: 3
delegate: false
delegation: { requireBrief: hidden-value, outputContract: hidden-value }
council: { strategy: hidden-value, preset: hidden-value }
`, "writer", "false", ""), catalog);
	assert.equal(issues.length, 5);
	assert.doesNotMatch(issues.join("\n"), /hidden-key|hidden-value|writer/);
});

test("current bundled personas pass against the repository-only catalog (excluding self-collisions)", () => {
	const root = fileURLToPath(new URL("../../../", import.meta.url));
	const bundled = (dir: string) => [{ path: join(root, dir), scope: "builtin" }];
	const files = readdirSync(join(root, "personas")).filter((file) => file.endsWith(".md"));
	assert.ok(files.length > 0);
	const drafts = files.map((file) => {
		const content = readFileSync(join(root, "personas", file), "utf8");
		const persona = parsePersona(content, file);
		assert.ok(persona?.isPersona);
		return { file, content, persona };
	});
	const bundle: DraftCatalog = {
		personas: drafts.map(({ persona }) => persona),
		agents: loadDefinitions(bundled("agents")).agents.map(({ name }) => name),
		teams: parseTeams(readFileSync(join(root, "teams.yaml"), "utf8")),
		contracts: installedContractNames(loadContracts(bundled("contracts")).contracts),
		presets: loadPresets(bundled("presets")).presets,
	};
	for (const { file, content, persona } of drafts) {
		assert.deepEqual(checkPersonaDraft(content, { ...bundle, personas: bundle.personas.filter(other => other !== persona) }), [], file);
	}
});
