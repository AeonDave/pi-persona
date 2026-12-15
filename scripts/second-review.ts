/** Checkout-only paired study. No tool registration or model selection in normal Pi sessions. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { parseModel } from "./persona-evals.ts";
import { withEvalWorkspace, type Selection } from "./lib/eval-workspace.ts";
import { pilotProfile, runSession, type Call } from "./lib/recovery-session.ts";
import type { ReviewCase } from "./lib/reviewer-cases.ts";
import { grade, promptFor } from "./lib/reviewer-eval.ts";

type Observation = { answer: string; elapsedMs: number; tokens: number | null; estimatedUsd: number | null; cacheRead: number | null };
export interface Pair { id: string; order: "AB" | "BA"; first: Observation; second: Observation }
const orders = { AB: [0, 1], BA: [1, 0] } as const;

function schedule(cases: readonly ReviewCase[]) {
	assert.ok(cases.length && new Set(cases.map(item => item.id)).size === cases.length);
	const pass = cases.map((item, i) => ({ item, order: i % 2 ? "BA" as const : "AB" as const }));
	return [...pass, ...pass];
}

/** Each arm consumes a prefix of the same observations. Never inspect the key or
 * the second response to decide whether to pay for that response. */
export function assess(cases: readonly ReviewCase[], pairs: readonly Pair[]) {
	const plan = schedule(cases);
	assert.equal(pairs.length, plan.length);
	function score(policy: "once" | "if-approved" | "always") {
		const charged: Observation[] = [], times: number[] = [];
		const decisions: string[] = [];
		let valid = 0, correct = 0, correctApprovals = 0, falseApprovals = 0, falseRejections = 0;
		let wrongEvidence = 0, unresolved = 0, pairsToInspect = 0;
		const falseApprovalsByPass = [0, 0];
		for (const [i, pair] of pairs.entries()) {
			const { item, order } = plan[i]!;
			assert.equal(pair.id, item.id);
			assert.equal(pair.order, order);
			// A parseable approval still costs a recheck beside a malformed line.
			// The separate all-or-nothing grader cannot award credit for that pair.
			const recheck = policy === "always" || (policy === "if-approved" &&
				pair.first.answer.trim().split(/\r?\n/).some(line => /^APPROVE \[[A-Z]+\d+\]$/.test(line)));
			const first = grade(item, orders[order], "cited", pair.first.answer);
			const second = recheck ? grade(item, orders[order === "AB" ? "BA" : "AB"], "cited", pair.second.answer) : undefined;
			charged.push(pair.first);
			if (recheck) charged.push(pair.second);
			times.push(pair.first.elapsedMs + (recheck ? pair.second.elapsedMs : 0));
			const before = unresolved;
			for (const s of first) {
				if (s.valid) valid++;
				const other = second?.find(row => row.index === s.index);
				if (!s.verdict || (second && (s.verdict !== other?.verdict || s.basis !== other.basis))) {
					unresolved++;
					decisions.push("unresolved");
					continue;
				}
				decisions.push(s.verdict + ":" + s.basis);
				switch (s.issue) {
					case "false-approval":
						falseApprovals++;
						falseApprovalsByPass[Number(i >= cases.length)]!++;
						break;
					case "false-rejection": falseRejections++; break;
					case "wrong-evidence": wrongEvidence++; break;
					case "correct": correct++; if (s.valid) correctApprovals++; break;
				}
			}
			if (unresolved !== before) pairsToInspect++;
		}
		const half = decisions.length / 2;
		const repeatChanges = decisions.slice(half).filter((value, i) => value !== decisions[i]).length;
		times.sort((a, b) => a - b);
		const percentile = (q: number) => times[Math.ceil(q * times.length) - 1]!;
		const total = (key: "tokens" | "estimatedUsd" | "cacheRead") => charged.reduce<number | null>((sum, row) =>
			sum === null || row[key] == null ? null : sum + row[key], 0);
		const estimatedUsd = total("estimatedUsd");
		assert.equal(correct + falseApprovals + falseRejections + wrongEvidence + unresolved, decisions.length);
		return {
			policy, calls: charged.length, duplicateCalls: charged.length - pairs.length, valid, invalid: decisions.length - valid,
			correct, correctApprovals, falseApprovals, falseApprovalsByPass, falseRejections, wrongEvidence, unresolved, pairsToInspect,
			repeatChanges, repeated: half, p50Ms: percentile(0.5), p95Ms: percentile(0.95),
			tokens: total("tokens"), cacheRead: total("cacheRead"), estimatedUsd,
			usdPerCorrectApproval: estimatedUsd !== null && correctApprovals ? estimatedUsd / correctApprovals : null,
		};
	}
	return [score("once"), score("if-approved"), score("always")] as const;
}

export async function collect(cases: readonly ReviewCase[], model?: Selection) {
	return withEvalWorkspace(model, async (root, cwd) => {
		const profile = await pilotProfile(root, "independent review", model);
		const plan = schedule(cases);
		const calls: Call[] = [];
		const pairs: Pair[] = [];
		try {
			for (const { item, order } of plan) {
				await runSession({ ...profile, cwd, documents: false, phase: item.id, maxCalls: plan.length * 2 },
					SessionManager.inMemory(cwd), calls, async ({ infer }) => {
						async function observe(layout: keyof typeof orders): Promise<Observation> {
							const indices = orders[layout];
							const canned = indices.map(i => `${item.valid[i] ? "APPROVE" : "REVISE"} [${item.basis[i]}]`).join("\n");
							const before = calls.length;
							const answer = await infer("review", promptFor(item, indices, "cited"), canned);
							assert.equal(calls.length, before + 1);
							const { elapsedMs, tokens, estimatedUsd, cacheRead } = calls[before]!;
							assert.ok(elapsedMs !== undefined);
							return { answer, elapsedMs, tokens, estimatedUsd, cacheRead: cacheRead ?? null };
						}
						const first = await observe(order);
						const second = await observe(order === "AB" ? "BA" : "AB");
						pairs.push({ id: item.id, order, first, second });
					});
			}
		} catch (error) {
			// Never compare an incomplete model or silently repeat a paid dispatch.
			throw new Error(JSON.stringify({ model: profile.ref, calls, pairs, error: String(error).slice(0, 240) }));
		}
		return { model: profile.ref, pairs };
	});
}

if (import.meta.main) {
	const model = parseModel(process.argv.slice(2));
	const study: { cases: ReviewCase[]; runs: { model: string; pairs: Pair[] }[] } =
		JSON.parse(await readFile(new URL("../docs/reviews/2026-12-15-second-review.json", import.meta.url), "utf8"));
	assert.equal(study.cases.length, 8);
	const runs = model ? [await collect(study.cases, model)] : study.runs;
	assert.ok(runs.length);
	console.log(JSON.stringify(runs.map(run => ({ ...run, summary: assess(study.cases, run.pairs) })), null, 2));
}
