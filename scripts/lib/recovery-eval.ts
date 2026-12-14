/** Offline experiment, not a workflow executor. Only these two immutable local inputs
 * participate. The strategy and its budget are real; the workers are deterministic. */
import assert from "node:assert/strict";
import { fenceUntrusted } from "../../src/core/fence.ts";
import { emptyUsage } from "../../src/engine/stream.ts";
import { makeSDK } from "../../src/orchestration/sdk.ts";
import { criticLoop } from "../../src/orchestration/strategies/critic-loop.ts";

const keys = ["red", "blue"] as const;
type Key = typeof keys[number];
type Sources = Readonly<Record<Key, string>>;
const original = { red: "R1: 7", blue: "B1: 4" };
const current = { ...original, red: "R2: 9" };

export function preview(previous: Partial<Sources>, next: Sources): string[] {
	const stale = keys.filter((key) => previous[key] !== next[key]);
	return stale.length ? [...stale, "synthesis", "review"] : [];
}

// A separate answer key, never given to the analyst. Check citations independently
// of correctness: a fresh reference with the old conclusion is still a defect.
export function review(draft: string): string[] {
	const match = /^red=(\d+) \[(R\d+)\]\nblue=(\d+) \[(B\d+)\]$/.exec(draft);
	if (!match) return ["format"];
	const open: string[] = [];
	if (match[1] !== "9") open.push("red:claim");
	if (match[2] !== "R2") open.push("red:citation");
	if (match[3] !== "4") open.push("blue:claim");
	if (match[4] !== "B1") open.push("blue:citation");
	return open;
}

function readClaim(key: Key, source: string) {
	const [id, locker] = source.split(": ");
	return `${key}=${locker} [${id}]`;
}

async function checkReport(claims: string, calls: string[], initial = claims, ignoreFeedback = false) {
	const rounds: { open: string[]; fixed: string[]; added: string[] }[] = [];
	let draft = initial;
	let feedback = "";
	const sdk = makeSDK({
		limits: { maxChildren: 4, maxConcurrency: 1, timeoutMs: 1000, budgetTokens: 1000 },
		roster: { team: () => [] },
		engine: { async run({ agent, task }) {
			calls.push(agent);
			const leg = { agent, ok: true, usage: emptyUsage() };
			if (agent === "synthesis") {
				if (feedback && !ignoreFeedback && task.includes(fenceUntrusted(feedback)) && task.includes(fenceUntrusted(draft))) draft = claims;
				return { ...leg, output: draft };
			}
			assert.equal(agent, "review");
			assert.ok(task.includes(fenceUntrusted(draft)), "critic did not receive the current draft");
			const open = review(draft);
			const previous = rounds.at(-1)?.open ?? [];
			rounds.push({ open, fixed: previous.filter(id => !open.includes(id)), added: open.filter(id => !previous.includes(id)) });
			feedback = open.length ? `Correct these defects: ${open.join(", ")}` : "Approved";
			return { ...leg, output: feedback, structured: { stance: open.length ? "revise" : "approve" } };
		} },
	});
	const result = await criticLoop.run({ task: "Report both locker assignments with their current citations.",
		params: { generator: "synthesis", critic: "review", rounds: 2 } }, sdk);
	return { calls, rounds, status: result.structured?.status, ok: result.ok, output: result.output };
}

/** Score the trace independently of the invalidation decision. */
export function assertRecovery(attempt: Awaited<ReturnType<typeof checkReport>>, selective: boolean) {
	assert.ok(attempt.ok && attempt.status === "approved" && review(attempt.output).length === 0, "invalid recovery");
	const expected = selective ? ["red"] : ["red", "blue"];
	assert.deepEqual(attempt.calls, [...expected, "synthesis", "review"], "unexpected calls");
}

export async function recoveryEval() {
	// Simulate a pause after both independent source reads, before synthesis.
	const saved = { red: readClaim("red", original.red), blue: readClaim("blue", original.blue) };
	const stale = preview(original, current);
	const run = (policy: "restart" | "prefix" | "selective") => {
		const calls: string[] = [];
		let prefixValid = true;
		const claims = keys.map(key => {
			if (stale.includes(key)) prefixValid = false;
			if ((policy === "prefix" && prefixValid) || (policy === "selective" && !stale.includes(key))) return saved[key];
			calls.push(key);
			return readClaim(key, current[key]);
		});
		return checkReport(claims.join("\n"), calls);
	};
	const restart = await run("restart");
	const prefix = await run("prefix");
	const selective = await run("selective");
	assertRecovery(restart, false);
	assertRecovery(prefix, false);
	assertRecovery(selective, true);
	// Inject the obsolete draft, first with a responsive writer and then one
	// that ignores feedback. A strategy that rubber-stamps either fails the pilot.
	const oldDraft = keys.map(key => saved[key]).join("\n");
	const repaired = await checkReport(selective.output, [], oldDraft);
	const stuck = await checkReport(selective.output, [], oldDraft, true);
	assert.ok(repaired.ok && repaired.rounds.length === 2 && repaired.output === selective.output, "repair failed");
	assert.ok(!stuck.ok && stuck.status === "exhausted" && stuck.rounds.length === 2, "stale draft escaped review");
	return { suite: "locker-recovery-v1", mode: "offline", original, current, stale, restart, prefix, selective,
		savedSteps: restart.calls.length - selective.calls.length, repaired, stuck };
}
