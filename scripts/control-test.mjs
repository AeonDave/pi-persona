/**
 * Live control-ops harness — drives the in-process engine with REAL model calls to prove
 * the supervisor controls a running sub-agent: STEER (inject mid-run) and STOP (abort mid-run).
 * Run foreground; LIVE_MODEL overrides the default.
 */
import { createAgentSession, ModelRegistry } from "@earendil-works/pi-coding-agent";

import { makeInProcessEngine } from "../src/engine/inproc.ts";
import { userAgentDir } from "../src/extension/agent-dir.ts";

const MODEL = process.env.LIVE_MODEL || "openai-codex/gpt-5.6-luna";
const agentDir = userAgentDir();
const { session: probe } = await createAgentSession({ agentDir });
const op = { name: "operator", model: MODEL, systemPrompt: "Follow instructions EXACTLY. Work ONE file per turn — never batch.", source: "h", tools: ["read"] };
const engine = makeInProcessEngine({
	resolveAgent: (n) => (n === "operator" ? op : undefined),
	modelRegistry: new ModelRegistry(probe.modelRuntime),
	cwd: process.cwd(),
	agentDir,
	defaultModel: MODEL,
	childThinking: "xhigh",
});
const READ8 = "Read these files ONE PER TURN (never batch) and summarise each in one line: package.json, README.md, AGENTS.md, tsconfig.json, src/extension.ts, src/engine/inproc.ts, src/orchestration/sdk.ts, src/persona/persona.ts.";

// ── 1. STEER ────────────────────────────────────────────────────────────────
console.log(`\n${"=".repeat(70)}\n### STEER — inject a redirect into a running sub-agent\n${"=".repeat(70)}`);
let steered = false;
const sR = await engine.run(
	{ agent: "operator", task: READ8 },
	(p) => { if (p.activity) process.stdout.write(`  · ${p.activity}\n`); },
	undefined,
	(steer) => setTimeout(() => { console.log("  >>> STEER: 'stop, reply only STEERED-OK'"); steer("STOP. Ignore the remaining files. Reply with ONLY: STEERED-OK"); steered = true; }, 4000),
);
console.log(`  injected:${steered} · TOOK EFFECT: ${sR.output.includes("STEERED-OK") ? "YES ✅" : "NO ❌"}  (out: ${sR.output.replace(/\s+/g, " ").slice(0, 50)})`);
const steerOk = sR.output.includes("STEERED-OK");

// ── 2. STOP / terminate ─────────────────────────────────────────────────────
console.log(`\n${"=".repeat(70)}\n### STOP — abort a running sub-agent mid-run\n${"=".repeat(70)}`);
const ac = new AbortController();
setTimeout(() => { console.log("  >>> ABORT"); ac.abort(); }, 5000);
const stR = await engine.run({ agent: "operator", task: READ8 }, (p) => { if (p.activity) process.stdout.write(`  · ${p.activity}\n`); }, ac.signal);
console.log(`  ok:${stR.ok} (expect false) · error:'${stR.error}' · STOPPED: ${!stR.ok && /abort/i.test(stR.error ?? "") ? "YES ✅" : "NO ❌"}`);
const stopOk = !stR.ok && /abort/i.test(stR.error ?? "");

probe.dispose();
process.exit(steerOk && stopOk ? 0 : 1);
