/** Offline experiment, not a workflow executor. Only these two immutable local inputs
 * participate. The strategy and its budget are real; the workers are deterministic. */
import assert from "node:assert/strict";
import { fenceUntrusted } from "../../src/core/fence.ts";
import { emptyUsage } from "../../src/engine/stream.ts";
import { makeSDK } from "../../src/orchestration/sdk.ts";
import { criticLoop } from "../../src/orchestration/strategies/critic-loop.ts";
import { interruptedSources, keys, readClaim, suite } from "./recovery-sources.ts";

const original = { red: "R1: 7", blue: "B1: 4" };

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

async function checkReport(calls: string[], drafts: string[], limit = 2, stopOnRepeat = true) {
	const rounds: { open: string[]; fixed: string[]; added: string[]; reopened: string[] }[] = [];
	const seen = new Set<string>();
	const stop = new AbortController();
	let previousDraft: string | undefined;
	let draft = "";
	let feedback = "";
	const sdk = makeSDK({
		signal: stop.signal,
		limits: { maxChildren: 2 * limit, maxConcurrency: 1, timeoutMs: 1000, budgetTokens: 1000 },
		roster: { team: () => [] },
		engine: { async run({ agent, task }) {
			calls.push(agent);
			const leg = { agent, ok: true, usage: emptyUsage() };
			if (agent === "synthesis") {
				if (feedback) {
					assert.ok(task.includes(fenceUntrusted(feedback)), "writer did not receive feedback");
					assert.ok(task.includes(fenceUntrusted(draft)), "writer did not receive the previous draft");
				}
				draft = drafts[rounds.length] ?? draft;
				return { ...leg, output: draft };
			}
			assert.equal(agent, "review");
			assert.ok(task.includes(fenceUntrusted(draft)), "critic did not receive the current draft");
			const open = review(draft);
			const previous = rounds.at(-1)?.open ?? [];
			const added = open.filter(id => !seen.has(id));
			const reopened = open.filter(id => seen.has(id) && !previous.includes(id));
			rounds.push({ open, added, reopened, fixed: previous.filter(id => !open.includes(id)) });
			for (const id of open) seen.add(id);
			// Only in this frozen fixture does the same draft imply identical evidence.
			// Do not cancel a completed review or turn a spent budget into an early stop.
			if (stopOnRepeat && open.length && rounds.length < limit && draft === previousDraft) stop.abort();
			previousDraft = draft;
			feedback = open.length ? `Correct these defects: ${open.join(", ")}` : "Approved";
			return { ...leg, output: feedback, structured: { stance: open.length ? "revise" : "approve" } };
		} },
	});
	const result = await criticLoop.run({ task: "Report both locker assignments with their current citations.",
		params: { generator: "synthesis", critic: "review", rounds: limit } }, sdk);
	const status = result.structured?.status;
	return { calls, rounds, limit, status, outcome: stop.signal.aborted ? "blocked" : status, ok: result.ok, output: result.output };
}

/** Score the trace independently of the invalidation decision. */
export function assertRecovery(attempt: Awaited<ReturnType<typeof checkReport>>, selective: boolean) {
	assert.ok(attempt.ok && attempt.status === "approved" && attempt.output === "red=9 [R2]\nblue=4 [B1]", "invalid recovery");
	const expected = selective ? ["red"] : ["red", "blue"];
	assert.deepEqual(attempt.calls, [...expected, "synthesis", "review"], "unexpected calls");
}

export async function recoveryEval() {
	const { saved, reusable, stale, current, writerPid, readerPid, exitCode } = await interruptedSources(original, "R2: 9");
	const run = (policy: "restart" | "prefix" | "selective") => {
		const calls: string[] = [];
		let prefixValid = true;
		const claims = keys.map(key => {
			const claim = saved[key];
			if (claim === undefined) prefixValid = false;
			else if (policy === "selective" || (policy === "prefix" && prefixValid)) return claim;
			calls.push(key);
			return readClaim(key, current[key]);
		});
		return checkReport(calls, [claims.join("\n")]);
	};
	const restart = await run("restart");
	const prefix = await run("prefix");
	const selective = await run("selective");
	assertRecovery(restart, false);
	assertRecovery(prefix, false);
	assertRecovery(selective, true);
	// First repair an obsolete draft, then replay it through the round limit.
	const oldDraft = keys.map(key => readClaim(key, original[key])).join("\n");
	const repaired = await checkReport([], [oldDraft, selective.output], 4);
	const stuck = await checkReport([], [oldDraft, oldDraft]);
	// Same inputs and limit, changing only the guard. The counterexample is why
	// a repeated draft should not automatically cancel an ordinary council.
	const delayed = [oldDraft, oldDraft, selective.output];
	const blocked = await checkReport([], delayed, 4);
	const lateRepair = await checkReport([], delayed, 4, false);
	assert.ok(lateRepair.ok && lateRepair.rounds.length === 3 && lateRepair.output === selective.output);
	const regression = await checkReport([], [oldDraft, "red=9 [R1]\nblue=4 [B1]", "red=7 [R2]\nblue=4 [B1]", selective.output], 4);
	assert.ok(!blocked.ok && blocked.status === "cancelled" && blocked.rounds.length === 2 && blocked.output === oldDraft);
	assert.deepEqual(blocked.rounds, lateRepair.rounds.slice(0, 2));
	assert.deepEqual(regression.rounds[2]?.reopened, ["red:claim"]);
	assert.ok(regression.ok && regression.output === selective.output);
	assert.ok(repaired.ok && repaired.rounds.length === 2 && repaired.output === selective.output, "repair failed");
	assert.ok(!stuck.ok && stuck.status === "exhausted" && stuck.rounds.length === 2, "stale draft escaped review");
	return { suite, mode: "offline", checkpoint: { writerPid, readerPid, exitCode, reusable }, original, current, stale, restart, prefix, selective,
		savedSteps: restart.calls.length - selective.calls.length, repaired, stuck, blocked, lateRepair, regression };
}
