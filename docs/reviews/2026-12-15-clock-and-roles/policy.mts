// Counterexamples to a name-preserving migration. No SDK, models or credentials.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { loadDefinitions, loadTeams } from "../../../src/loader.ts";
import { canDelegateTo, resolveCapabilities } from "../../../src/core/capabilities.ts";
import { freshVerificationConflict } from "../../../src/core/fresh-verification.ts";
import { collectModelParticipants } from "../../../src/persona/model-participants.ts";
import { rosterSpec } from "../../../src/orchestration/roster.ts";
import { buildDelegationBrief } from "../../../src/core/brief.ts";

const file = (name: string) => fileURLToPath(new URL("../../../" + name, import.meta.url));
const { agents, personas, warnings } = loadDefinitions(["agents", "personas"].map(name => ({ path: file(name), scope: "builtin" })));
assert.deepEqual(warnings, []);
const { teams } = loadTeams([file("teams.yaml")]);
const dev = personas.find(p => p.name === "dev")!;
const magi = personas.find(p => p.name === "magi")!;
assert.equal(dev.council?.roster, "repair");
assert.equal(magi.council?.roster, "magi");
const names = agents.map(a => a.name);
const rosters = Object.fromEntries(Object.entries(teams).map(([k, members]) => [k, members.map(m => rosterSpec(m).agent)]));
const available = (catalog: string[]) => Object.keys(rosters).filter(k => rosters[k]!.every(a => catalog.includes(a)));
assert.deepEqual(available(names), Object.keys(teams));
assert.deepEqual(available(["operator"]), ["build"]);
assert.deepEqual(available([]), []);

const grants = resolveCapabilities({ allToolNames: ["delegate"], knownAgents: names, permissions: { delegate: { allow: ["reviewer"] } } });
assert.ok(canDelegateTo(grants, "reviewer"));
assert.ok(!canDelegateTo(grants, "operator"));

const assignments = { assigned: { reviewer: "fixture/assigned" }, sessionModel: "fixture/session" };
const models = collectModelParticipants({ ...assignments, members: [
	"reviewer", { agent: "reviewer", role: "one-off" }, { agent: "operator", role: "one-off" },
] });
assert.deepEqual(models.map(m => m.model), ["fixture/assigned", "fixture/assigned", "fixture/session"]);

const verification = dev.delegation!.verificationAgents!;
const activeWriter = [{ agent: "operator", id: "busy", mutates: true }];
const conflict = (agent: string) => freshVerificationConflict([{ agent, mayWrite: false }], activeWriter, verification, 1, 1);
assert.equal(conflict("verifier")?.kind, "live-writer");
assert.equal(conflict("operator"), undefined); // A read-only operator is not a verifier, whatever its role text.

const brief = (workers: typeof agents, teams: Record<string, string[]>) =>
	buildDelegationBrief({ agents: workers, teams, standing: true, background: false, ...dev.delegation })!;
const full = brief(agents, rosters);
const withoutHints = brief(agents.map(({ description, ...agent }) => agent), rosters);
const extraBody = brief(agents.map(a => ({ ...a, systemPrompt: "p".repeat(10000) })), rosters);
assert.equal(extraBody, full);
const lines = full.split("\n");
console.log({ workers: names.length, teams: available(names), operatorOnly: available(["operator"]),
	brief: full.length, workerLines: lines.filter(line => line.startsWith("- ")).join("\n").length,
	teamLine: lines.find(line => line.startsWith("Teams ("))?.length, descriptionDelta: full.length - withoutHints.length });
