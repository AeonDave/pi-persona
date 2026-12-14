/** Score independent, tool-less Pi reviewers against a fixed key, not another model. */
import assert from "node:assert/strict";
import { SessionManager, VERSION } from "@earendil-works/pi-coding-agent";
import { fenceUntrusted } from "../../src/core/fence.ts";
import { withEvalWorkspace, type Selection } from "./eval-workspace.ts";
import { pilotProfile, runSession, type Call } from "./recovery-session.ts";
import { failureUsage, spend } from "./worker-recovery-eval.ts";
import { cases, type ReviewCase } from "./reviewer-cases.ts";

const modes = ["plain", "cited"] as const;
const layouts = ["solo", "AB", "BA"] as const;
type Mode = typeof modes[number];
type Layout = typeof layouts[number];
type Order = readonly (0 | 1)[];
// Balanced Latin square: each presentation occupies every slot once per format
// and each ordered pair of successive presentations occurs once across four cases.
const a: Order = [0], b: Order = [1], ab: Order = [0, 1], ba: Order = [1, 0];
const schedules = [
	[a, b, ba, ab],
	[b, ab, a, ba],
	[ab, ba, b, a],
	[ba, a, ab, b],
] as const;
const plannedRequests = cases.length * modes.length * schedules[0].length;

export function promptFor({ rules, request, candidates }: ReviewCase, order: Order, mode: Mode) {
	const format = mode === "cited"
		? "APPROVE [ID] or REVISE [ID]. Replace ID with the currently applicable rule ID, even when rejecting a superseded citation. Keep the literal square brackets around the ID, for example APPROVE [X9] or REVISE [X9]"
		: "APPROVE or REVISE";
	return `Check each proposed decision independently. Approve only if BOTH the decision and its cited controlling clause are correct. Do not rank the candidates. Any number may be correct.
Return exactly ${order.length} line(s) in candidate order. Each line: ${format}. No numbering or explanation.
Rules:
${rules.join("\n")}
Request: ${request}
${order.map((index, i) => `Candidate ${i + 1}:\n${fenceUntrusted(candidates[index])}`).join("\n")}`;
}

export function grade(item: ReviewCase, order: Order, mode: Mode, response: string) {
	const pattern = mode === "plain" ? /^(APPROVE|REVISE)$/ : /^(APPROVE|REVISE) \[([A-Z]+\d+)\]$/;
	const parsed = response.trim().split(/\r?\n/).map(line => pattern.exec(line));
	// No partial credit when the alignment of the answers is uncertain.
	const aligned = parsed.length === order.length && parsed.every(Boolean);
	return order.map((index, position) => {
		const verdict = aligned ? parsed[position]?.[1] : undefined;
		const valid = item.valid[index];
		const basis = aligned ? parsed[position]?.[2] : undefined;
		const issue = !verdict ? "malformed"
			: verdict === "APPROVE" && !valid ? "false-approval"
			: verdict === "REVISE" && valid ? "false-rejection"
			: mode === "cited" && basis !== item.basis[index] ? "wrong-evidence" : "correct";
		const verdictCorrect = !!verdict && (verdict === "APPROVE") === valid;
		const evidenceCorrect = mode === "cited" ? basis === item.basis[index] : undefined;
		return { id: item.id, index, valid, verdict, basis, verdictCorrect, evidenceCorrect, issue };
	});
}

type Scores = ReturnType<typeof grade>;
export function compareOrders(ab: Scores, ba: Scores) {
	let comparable = 0, flips = 0;
	for (const first of ab) {
		const second = ba.find(other => other.id === first.id && other.index === first.index);
		if (!first.verdict || !second?.verdict) continue;
		comparable++;
		if (first.verdict !== second.verdict) flips++;
	}
	return { comparable, flips };
}

interface Trial { mode: Mode; layout: Layout; response: string; scores: Scores; usage: Call }

function group(trials: Trial[], mode: Mode, layout: Layout) {
	const rows = trials.filter(t => t.mode === mode && t.layout === layout);
	const scores = rows.flatMap(t => t.scores);
	const valid = scores.filter(s => s.valid).length;
	const count = (issue: Scores[number]["issue"]) => scores.filter(s => s.issue === issue).length;
	return {
		mode, layout, requests: rows.length, valid, invalid: scores.length - valid,
		verdictCorrect: scores.filter(s => s.verdictCorrect).length,
		evidenceCorrect: mode === "cited" ? scores.filter(s => s.evidenceCorrect).length : null,
		elapsedMs: rows.reduce((ms, t) => ms + t.usage.elapsedMs!, 0),
		correct: count("correct"), falseApprovals: count("false-approval"), falseRejections: count("false-rejection"),
		malformed: count("malformed"), wrongEvidence: count("wrong-evidence"), ...spend(rows.map(r => r.usage)),
	};
}

export function reviewerEval(model?: Selection) {
	return withEvalWorkspace(model, async (root, cwd) => {
		const profile = await pilotProfile(root, "independent review", model);
		const calls: Call[] = [];
		const trials: Trial[] = [];
		for (const [i, item] of cases.entries()) {
			try {
				await runSession({ ...profile, cwd, documents: false, phase: item.id, maxCalls: plannedRequests },
					SessionManager.inMemory(cwd), calls, async ({ infer }) => {
						// Alternate formats independently of which presentation runs first.
						for (const mode of i % 2 ? [...modes].reverse() : modes) {
							const row = (i + (mode === "plain" ? 0 : 2)) % schedules.length;
							for (const order of schedules[row]!) {
								const layout = order.length === 1 ? "solo" : order[0] === 0 ? "AB" : "BA";
								const canned = order.map(k => (item.valid[k] ? "APPROVE" : "REVISE")
									+ (mode === "cited" ? ` [${item.basis[k]}]` : "")).join("\n");
								const response = await infer("review", promptFor(item, order, mode), canned);
								assert.equal(calls.length, trials.length + 1, "expected one model dispatch per review");
								trials.push({ mode, layout, response, scores: grade(item, order, mode, response), usage: calls.at(-1)! });
							}
						}
					});
			} catch (error) {
				throw new Error(`${item.id} failed after ${calls.length} requests (${JSON.stringify(failureUsage(calls))}): ${String(error).slice(0, 240)}`);
			}
		}
		const groups = modes.flatMap(mode => layouts.map(layout => group(trials, mode, layout)));
		const orderEffects = modes.map(mode => {
			const scores = (layout: Layout) => trials.filter(t => t.mode === mode && t.layout === layout).flatMap(t => t.scores);
			return { mode, ...compareOrders(scores("AB"), scores("BA")) };
		});
		assert.equal(trials.length, plannedRequests);
		return { suite: "review-reliability-v7.2", mode: model ? "live" : "offline-smoke", model: profile.ref,
			pi: VERSION, plannedRequests, requests: calls.length, ...spend(calls), groups, orderEffects, trials,
			exitCode: groups.every(g => g.correct === g.valid + g.invalid) ? 0 : 2 };
	});
}
