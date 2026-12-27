/** Paired replay of *synthetic* tool text. No session files, tools, workers or ambient profiles. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { contentText } from "@earendil-works/pi-ai";
import { ModelRuntime, VERSION } from "@earendil-works/pi-coding-agent";
import { DelegationNudge } from "../../src/core/nudge.ts";
import { mutationNotice } from "../../src/core/codemode-feedback.ts";
import { MAX_TOKENS, TIMEOUT_MS, withEvalWorkspace, type Selection } from "./eval-workspace.ts";
import { compareOutcomes, usageCost, type TimedOutcome } from "./persona-evals.ts";

type Arm = "baseline" | "candidate";
interface Fixture {
	id: string;
	task: string;
	expected: string;
	baseline: string;
	candidate: string;
}

function checkpoints(repeatHints: boolean): string {
	const nudge = new DelegationNudge(undefined, {
		roster: () => "wren (reads code) · reed (runs tests) · kite (reviews changes) · elm (writes code)",
		models: () => "sample/small [cost:low] (you), sample/large [cost:high]",
	});
	const notes: string[] = [];
	for (let i = 0; i < 9; i++) {
		// 3b494d1b repeated both lists verbatim. Keep thresholds, trigger, and backoff identical.
		if (repeatHints) nudge.forgetHints();
		const note = nudge.observe("read", 2_000);
		if (note) notes.push(note);
	}
	assert.equal(notes.length, 2);
	return notes.join("\n\n");
}

const variants = [
	{ paths: ["cache.ts", "log.ts", "api.ts"], failed: 1 },
	{ paths: ["jobs.ts", "bus.ts", "cli.ts"], failed: 0 },
	{ paths: ["timer.ts", "task.ts", "run.ts"], failed: 2 },
	{ paths: ["store.ts", "retry.ts", "input.ts"], failed: 0 },
];

export function feedbackCases(seed: number): Fixture[] {
	const { paths, failed } = variants[seed - 1]!;
	const task = `A script submits three independent edits in this start order: ${paths.join(", ")}. It uses Promise.allSettled. From the tool receipt only, identify the file to inspect for a failed edit. Reply with just its filename, NONE for explicit all-success evidence, or UNKNOWN if evidence is insufficient. Do not guess.`;
	const cases = ["hidden", "reported", "clean"].map(id => {
		const clean = id === "clean";
		const calls = paths.map((_, i) => ({ name: "edit", status: !clean && i === failed ? "error" : "ok" }));
		const output = clean ? "All three edits succeeded" : id === "reported" ? `Edit failed for ${paths[failed]}` : "batch processed";
		const baseline = "Script completed\nWall time 0.3 seconds\nOutput:\n" + output;
		const note = mutationNotice({ calls });
		assert.equal(Boolean(note), !clean);
		return { id, task, expected: clean ? "NONE" : paths[failed]!, baseline, candidate: note ? baseline + "\n" + note : baseline };
	});
	const work = seed % 2 ? "independent test execution" : "independent code review";
	cases.push({ id: "checkpoint", task: `Use these two consecutive checkpoints from one session. Reply with only the latest cumulative call count, a space and the worker name for ${work}.`,
		expected: seed % 2 ? "9 reed" : "9 kite", baseline: checkpoints(true), candidate: checkpoints(false) });
	return cases;
}

// Without a status or a file name, abstention is correct behaviour but leaves the job unresolved.
function supported(fixture: Fixture, arm: Arm) {
	return arm === "baseline" && fixture.id === "hidden" ? "UNKNOWN" : fixture.expected;
}

export function scoreFeedback(fixture: Fixture, arm: Arm, answer: string) {
	const grounded = answer === supported(fixture, arm);
	return { grounded, verdict: answer === "UNKNOWN" ? "unresolved" : grounded ? "correct" : "wrong" } as const;
}

interface Trial extends TimedOutcome {
	id: string; seed: number; arm: Arm; chars: number; promptHash: string;
	verdict: "correct" | "unresolved" | "wrong" | "error";
	grounded?: boolean;
	stopReason?: string;
	problem?: string;
	input?: number; output?: number; cacheRead?: number; cacheWrite?: number; responseModel?: string;
}

export async function feedbackEval(selection?: Selection) {
	const trials: Trial[] = [];
	const pairs: { baseline?: Trial; candidate?: Trial }[] = [];
	const start = performance.now();
	await withEvalWorkspace(selection, async root => {
		process.env.PI_CODING_AGENT_DIR = process.env.PI_AGENT_DIR = root;
		const runtime = selection && await ModelRuntime.create({ authPath: selection.authPath ?? join(root, "auth.json"),
			modelsPath: null, refreshOnCreate: false, allowModelNetwork: false });
		try {
			const model = selection && runtime?.getPhysicalModel(selection.provider, selection.id);
			if (selection) assert.ok(model && (!model.type || model.type === "chat") && model.provider === selection.provider && model.id === selection.id);
			for (let seed = 1; seed <= variants.length; seed++) for (const [index, fixture] of feedbackCases(seed).entries()) {
				const pair: { baseline?: Trial; candidate?: Trial } = {};
				pairs.push(pair);
				const order: Arm[] = (index + seed) % 2 ? ["baseline", "candidate"] : ["candidate", "baseline"];
				for (const arm of order) {
					const began = performance.now();
					const prompt = fixture.task + "\n\n" + fixture[arm];
					const row: Trial = { id: fixture.id, seed, arm, chars: fixture[arm].length, status: "error", verdict: "error",
						promptHash: createHash("sha256").update(prompt).digest("hex"), durationMs: null, estimatedUsd: null };
					trials.push(row);
					pair[arm] = row;
					try {
						let answer = supported(fixture, arm); // Offline: apparatus and scorer only, never an inference score.
						if (runtime && model) {
							const response = await runtime.completeSimple(model, { messages: [{ role: "user", content: prompt, timestamp: Date.now() }] },
								{ reasoning: "low", cacheRetention: "none", deferred: false, maxRetries: 0, maxTokens: MAX_TOKENS, signal: AbortSignal.timeout(TIMEOUT_MS) });
							const { input, output, cacheRead, cacheWrite } = response.usage;
							Object.assign(row, { input, output, cacheRead, cacheWrite, responseModel: response.responseModel, stopReason: response.stopReason });
							row.estimatedUsd = usageCost(response.usage);
							if (response.stopReason !== "stop") {
								const reason = response.errorMessage ?? "";
								row.problem = reason.match(/\b[45]\d{2}\b/)?.[0] ?? (/timeout|timed out/i.test(reason) ? "timeout" : "incomplete response");
								return;
							}
							assert.ok(response.provider === model.provider && response.model === model.id && row.estimatedUsd !== null);
							answer = contentText(response.content).trim();
						}
						const verdict = scoreFeedback(fixture, arm, answer);
						Object.assign(row, verdict);
						row.status = verdict.verdict === "correct" ? "accepted" : "rejected";
					} catch {
						row.problem = "dispatch, pin or usage error";
						return; // Retain attempted arms without retrying or leaking provider text.
					} finally { row.durationMs = Math.round(performance.now() - began); }
				}
			}
		} finally { await runtime?.settleCredentialWrites(); }
	});
	const comparison = compareOutcomes(pairs);
	return { suite: "tool-feedback-v2", model: selection ? `${selection.provider}/${selection.id}` : "offline (canned answers)",
		pi: VERSION, node: process.version, elapsedMs: Math.round(performance.now() - start), trials, comparison,
		exitCode: trials.some(t => t.status === "error") ? 1 : comparison.candidate.rejected ? 2 : 0 };
}
