/** Offline counterfactuals from one two-source checkpoint. The strategy and
 * budget are real; the workers are deterministic. No workflow replay. */
import assert from "node:assert/strict";
import { fenceUntrusted } from "../../src/core/fence.ts";
import { emptyUsage } from "../../src/engine/stream.ts";
import { makeSDK } from "../../src/orchestration/sdk.ts";
import { criticLoop } from "../../src/orchestration/strategies/critic-loop.ts";
import { interruptedSources, keys, reusableClaims, snapshot, type SourcePlan } from "./recovery-sources.ts";

const original = { red: "R1: 7", blue: "B1: 4" };
const bothChanged = "red=9 [R2]\nblue=4 [B1]";
const cases = [
	{ change: "none", sources: original, expected: "red=7 [R1]\nblue=4 [B1]", recheck: [] },
	{ change: "citation", sources: { ...original, red: "R2: 7" }, expected: "red=7 [R2]\nblue=4 [B1]", recheck: ["red"] },
	{ change: "claim", sources: { ...original, red: "R1: 9" }, expected: "red=9 [R1]\nblue=4 [B1]", recheck: ["red"] },
	{ change: "both", sources: { ...original, red: "R2: 9" }, expected: bothChanged, recheck: ["red"] },
	{ change: "second", sources: { ...original, blue: "B2: 6" }, expected: "red=7 [R1]\nblue=6 [B2]", recheck: ["blue"] },
] as const;

// A separate answer key, never given to the analyst. Check citations independently
// of correctness: a fresh reference with the old conclusion is still a defect.
export function review(draft: string, expected: string): string[] {
	const format = /^red=(\d+) \[(R\d+)\]\nblue=(\d+) \[(B\d+)\]$/;
	const match = format.exec(draft);
	if (!match) return ["format"];
	const answer = format.exec(expected);
	assert.ok(answer, "invalid answer key");
	const open: string[] = [];
	if (match[1] !== answer[1]) open.push("red:claim");
	if (match[2] !== answer[2]) open.push("red:citation");
	if (match[3] !== answer[3]) open.push("blue:claim");
	if (match[4] !== answer[4]) open.push("blue:citation");
	return open;
}

async function checkReport(expected: string, calls: string[], generate: (round: number) => string | undefined, limit = 2, stopOnRepeat = true) {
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
				draft = generate(rounds.length) ?? draft;
				return { ...leg, output: draft };
			}
			assert.equal(agent, "review");
			assert.ok(task.includes(fenceUntrusted(draft)), "critic did not receive the current draft");
			const open = review(draft, expected);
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
export function assertRecovery(attempt: Awaited<ReturnType<typeof checkReport>>, expected: string, analyses: readonly string[]) {
	assert.ok(attempt.ok && attempt.status === "approved" && attempt.output === expected, "invalid recovery");
	assert.deepEqual(attempt.calls, [...analyses, "synthesis", "review"], "unexpected calls");
}

function synthesize(findings: readonly ReturnType<typeof snapshot>[]) {
	return () => findings.map(row => row.claim).join("\n");
}

export async function runPolicy(
	policy: "restart" | "prefix" | "selective",
	{ current, saved, captured }: Pick<SourcePlan, "current" | "saved" | "captured">,
	expected: string,
) {
	const calls: string[] = [];
	const prior = reusableClaims(policy, saved);
	function analyze(key: typeof keys[number]) {
		calls.push(key);
		return { ...snapshot(key, current[key]), origin: "analysis" as const };
	}
	const findings = keys.map(key => {
		if (prior[key] === undefined) return analyze(key);
		const row = captured.find(entry => entry.key === key);
		assert.ok(row && row.claim === prior[key], "checkpoint claim mismatch");
		return { ...row, origin: "checkpoint" as const };
	});
	return { findings, result: await checkReport(expected, calls, synthesize(findings)) };
}

async function compare(fixture: typeof cases[number], plan: SourcePlan, oldDraft: string) {
	const { change, expected, recheck } = fixture;
	const { current, reusable, stale, readerPid } = plan;
	assert.deepEqual(stale, recheck.length ? [...recheck, "synthesis", "review"] : []);
	assert.deepEqual(reusable, keys.filter(key => !recheck.some(item => item === key)));
	const { result: restart } = await runPolicy("restart", plan, expected);
	const { result: prefix } = await runPolicy("prefix", plan, expected);
	const { result: selective, findings } = await runPolicy("selective", plan, expected);
	assertRecovery(restart, expected, keys);
	assertRecovery(prefix, expected, recheck[0] === "red" ? keys : recheck);
	assertRecovery(selective, expected, recheck);
	const savedSteps = { vsRestart: restart.calls.length - selective.calls.length, vsPrefix: prefix.calls.length - selective.calls.length };
	return { change, readerPid, current, reusable, stale, priorDefects: review(oldDraft, expected), findings,
		restart, prefix, selective, savedSteps };
}

export async function recoveryEval() {
	const { checkpoint, plans } = await interruptedSources(original, cases.map(c => c.sources));
	const initial = cases[0].expected.split("\n");
	assert.deepEqual(checkpoint.findings, keys.map((key, i) => snapshot(key, original[key], initial[i]!)));
	const oldDraft = checkpoint.findings.map(row => row.claim).join("\n");
	const trials = [];
	for (const [i, fixture] of cases.entries()) trials.push(await compare(fixture, plans[i]!, oldDraft));

	// Keep the repair controls on the case where both claim and citation changed.
	const { selective } = trials.find(t => t.change === "both")!;
	const replay = (drafts: string[], limit = 2, stopOnRepeat = true) =>
		checkReport(bothChanged, [], round => drafts[round], limit, stopOnRepeat);
	const repaired = await replay([oldDraft, selective.output], 4);
	const stuck = await replay([oldDraft, oldDraft]);
	// Same inputs and limit, changing only the guard. The counterexample is why
	// a repeated draft should not automatically cancel an ordinary council.
	const delayed = [oldDraft, oldDraft, selective.output];
	const blocked = await replay(delayed, 4);
	const lateRepair = await replay(delayed, 4, false);
	assert.ok(lateRepair.ok && lateRepair.rounds.length === 3 && lateRepair.output === selective.output);
	const regression = await replay([oldDraft, "red=9 [R1]\nblue=4 [B1]", "red=7 [R2]\nblue=4 [B1]", selective.output], 4);
	assert.ok(!blocked.ok && blocked.status === "cancelled" && blocked.rounds.length === 2 && blocked.output === oldDraft);
	assert.deepEqual(blocked.rounds, lateRepair.rounds.slice(0, 2));
	assert.deepEqual(regression.rounds[2]?.reopened, ["red:claim"]);
	assert.ok(regression.ok && regression.output === selective.output);
	assert.ok(repaired.ok && repaired.rounds.length === 2 && repaired.output === selective.output, "repair failed");
	assert.ok(!stuck.ok && stuck.status === "exhausted" && stuck.rounds.length === 2, "stale draft escaped review");
	return { suite: "locker-invalidation-v8", mode: "offline", original, checkpoint, trials, repaired, stuck, blocked, lateRepair, regression };
}
