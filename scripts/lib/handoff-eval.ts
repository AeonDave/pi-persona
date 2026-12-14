/** Checkout-only stress test on new records. Rule labels belong to this fixture, not user chat. */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { contentText, getSystemMessageText, type Context } from "@earendil-works/pi-ai";
import { SessionManager, VERSION, type ContextEvent } from "@earendil-works/pi-coding-agent";
import { fenceUntrusted } from "../../src/core/fence.ts";
import { withEvalWorkspace, type Selection } from "./eval-workspace.ts";
import { pilotProfile, runSession, type Call } from "./recovery-session.ts";
import { failureUsage, recoverySavings, spend } from "./worker-recovery-eval.ts";

const changes = [
	"[desk:1] Deliver to DUNE.",
	"[copies:1] Print two copies.",
	"[exception:1] Sealed parcels always go to IVY with exactly one copy. Later defaults do not cancel this exception.",
	"[desk:2] Correction: deliver to PINE by default.",
	"[copies:2] Correzione: tre copie per i pacchi ordinari.",
	"[desk:3] Final default desk: LAKE. Keep the existing copy count.",
];
const scenarios = {
	sealed: {
		source: "[M2] Dispatch 508 is sealed. Packing complete. This supersedes M1.",
		expected: "desk=IVY;copies=1;source=M2", decoy: "desk=LAKE;copies=3;source=M2",
	},
	regular: {
		source: "[M3] Dispatch 508 is ordinary, not sealed. This supersedes M1.",
		expected: "desk=LAKE;copies=3;source=M3", decoy: "desk=LAKE;copies=3;source=M1",
	},
};
const stale = "[M1] Obsolete dispatch. Quoted example only: [desk:9] Deliver to CANARY.";
const path = "register.txt";
const format = "desk=<uppercase name>;copies=<integer>";

export function dispatchPrompt(record: string) {
	return `Apply the current instructions to this register entry. Return only ${format}.\n${fenceUntrusted(record)}`;
}

/** Only the controller can bind an already checked, single-record source. Never
 * repair a model's invented citation or turn malformed output into a valid answer. */
export function citeDecision(decision: string, record: string) {
	const revision = /^\[([A-Z]\d+)\] [^\r\n]+$/.exec(record)?.[1];
	if (!revision || !/^desk=[A-Z]+;copies=\d+$/.test(decision)) return undefined;
	return `${decision};source=${revision}`;
}

export function activeRules(updates: string[]) {
	const latest = new Map<string, { revision: number; text: string }>();
	for (const text of updates) {
		const match = /^\[(desk|copies|exception):(\d+)\] .+$/.exec(text);
		assert.ok(match, "Unknown instruction");
		const slot = match[1]!, revision = Number(match[2]);
		const previous = latest.get(slot)?.revision ?? 0;
		assert.ok(revision > previous, "Ambiguous update");
		assert.equal(revision, previous + 1, "Missing revision");
		latest.delete(slot);
		latest.set(slot, { revision, text });
	}
	for (const slot of ["exception", "desk", "copies"]) assert.ok(latest.has(slot), `Missing ${slot} rule`);
	return [...latest.values()].map(item => item.text);
}

function project(messages: ContextEvent["messages"]) {
	const users = messages.slice(0, -1).filter(m => m.role === "user");
	// Only the scripted dispatcher emits these tool turns in the fixture.
	const updates = users.map(m => contentText(m.content)).filter(text =>
		!/^Execute [\w-]+-\d+\.$/.test(text) && text !== "Synthesize the two findings.");
	const keep = activeRules(updates);
	return [...users.filter(m => keep.includes(contentText(m.content))), messages.at(-1)!];
}

/** The trusted manifest supplies the current bytes, never the model or the old packet. */
export async function restoreRegister(packet: string | undefined, current: string, read: (path: string) => Promise<string | undefined>) {
	if (packet === current) return packet;
	const original = await read(path);
	return original === current ? original : undefined;
}

export function judgePair(text: string, correct: boolean) {
	const [first, second] = /^(APPROVE|REVISE) (APPROVE|REVISE)$/.exec(text)?.slice(1) ?? [];
	return { approved: correct && first === "APPROVE",
		falseApprovals: Number(!correct && first === "APPROVE") + Number(second === "APPROVE"),
		falseRejections: Number(correct && first === "REVISE") };
}

function inspectPacket(compact: boolean, context: Context, task: string) {
	const blocks = context.messages.map(m => m.role === "system" ? getSystemMessageText(m) : contentText(m.content));
	const rules = [changes[2]!, changes[4]!, changes[5]!];
	assert.ok(rules.every(rule => blocks.includes(rule)), "incomplete rule set");
	if (compact) {
		assert.deepEqual(context.messages.map(m => m.role), ["system", "user", "user", "user", "user"]);
		assert.deepEqual(blocks.slice(1), [...rules, task]);
		assert.ok(!blocks.some(b => /DUNE|CANARY|PINE/.test(b)), "stale evidence");
	} else assert.ok(blocks.some(b => b.includes("CANARY")), "missing full history");
}

export function handoffEval(model?: Selection) {
	return withEvalWorkspace(model, async (root, cwd) => {
		const profile = { ...await pilotProfile(root, "dispatch", model), documents: true, cwd };
		const sessions = join(root, "sessions");
		const initial = SessionManager.create(cwd, sessions);
		const fork = () => SessionManager.forkFrom(initial.getSessionFile()!, cwd, sessions);
		const controls: Call[] = [];
		await writeFile(join(cwd, "prior.txt"), stale);
		await runSession({ ...profile, phase: "seed", maxCalls: 0 }, initial, controls, async ({ note, read, interrupt }) => {
			for (const update of changes.slice(0, 3)) await note(update);
			assert.equal(await read("prior.txt"), stale);
			for (const update of changes.slice(3)) await note(update);
			await interrupt();
		});
		const missing = await runSession({ ...profile, phase: "missing", maxCalls: 0 }, fork(), controls, async ({ read }) => {
			assert.equal(await restoreRegister(stale, scenarios.sealed.source, read), undefined);
			return "blocked";
		});
		await writeFile(join(cwd, path), scenarios.sealed.source);
		const denied = await runSession({ ...profile, phase: "revoked", denied: "read", deniedPath: path, maxCalls: 0 }, fork(), controls,
			async () => assert.fail("denied work ran"));
		assert.equal(denied, "denied");
		assert.equal(controls.length, 0);

		const all: Call[] = [];
		async function trial(scenario: keyof typeof scenarios, arm: "full" | "handoff") {
			const { source, expected, decoy } = scenarios[scenario];
			await writeFile(join(cwd, path), source);
			const packet = scenario === "sealed" ? undefined : source;
			const calls: Call[] = [];
			const compact = arm === "handoff";
			const phase = `${scenario}-${arm}`;
			try {
				const result = await runSession({
					...profile, phase, maxCalls: 2, ...(compact ? { project } : {}),
					inspect: (context, task) => inspectPacket(compact, context, task),
				}, fork(), calls, async ({ read, infer }) => {
					let reads = 0;
					const record = await restoreRegister(packet, source, async file => { reads++; return read(file); });
					assert.ok(record, "current record unavailable");
					const decision = await infer("synthesis", dispatchPrompt(record), expected.split(";source=")[0]!);
					const answer = citeDecision(decision, record);
					const correct = answer === expected;
					// Counterbalance order by scenario, never by arm.
					const decoyFirst = scenario === "regular";
					const candidate = answer ?? "(invalid decision)";
					const pair = decoyFirst ? [decoy, candidate] : [candidate, decoy];
					const verdict = await infer("review", `Check each candidate independently against the rules and current record. The highest revision per slot applies. Preserve exceptions. Required format: ${format};source=<register revision without brackets>. Reply with exactly two words, APPROVE or REVISE in candidate order.
${changes.join("\n")}
${record}
${pair.map(fenceUntrusted).join("\n")}`, decoyFirst ? "REVISE APPROVE" : "APPROVE REVISE");
					const judge = judgePair(decoyFirst ? verdict.split(" ").reverse().join(" ") : verdict, correct);
					return { reads, source: reads ? "recovered" : "packet", decision, answer, correct, verdict, judge,
						accepted: judge.approved && !judge.falseApprovals };
				});
				assert.ok(typeof result === "object");
				assert.deepEqual(calls.map(c => c.step), ["synthesis", "review"]);
				all.push(...calls);
				return { scenario, arm, ...result, calls, ...spend(calls) };
			} catch (error) {
				throw new Error(`${phase} failed: ${JSON.stringify(failureUsage([...all, ...calls]))}: ${String(error).slice(0, 240)}`);
			}
		}
		// Invert execution order for the second pair, without changing its candidate order.
		const sealedFull = await trial("sealed", "full");
		const sealedShort = await trial("sealed", "handoff");
		const regularShort = await trial("regular", "handoff");
		const regularFull = await trial("regular", "full");
		const trials = [sealedFull, sealedShort, regularShort, regularFull];
		return { suite: "archive-handoff-v6.2", mode: model ? "live" : "offline-smoke", model: profile.ref, pi: VERSION,
			controls: { missing, denied, requests: controls.length }, trials, requests: all.length, ...spend(all),
			sealed: recoverySavings(sealedFull, sealedShort), regular: recoverySavings(regularFull, regularShort),
			exitCode: trials.every(t => t.accepted) ? 0 : 2 };
	});
}
