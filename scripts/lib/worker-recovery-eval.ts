/** Fixed-policy recovery comparisons over independent forks of one interrupted Pi session. */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SessionManager, VERSION } from "@earendil-works/pi-coding-agent";
import { fenceUntrusted } from "../../src/core/fence.ts";
import { PERSONA, settings, withEvalWorkspace, type Selection } from "./eval-workspace.ts";
import { keys, preview, readClaim, reusableClaims, snapshot } from "./recovery-sources.ts";
import { checkDelivery, contextSuite, correction, route, type ContextArm } from "./recovery-context.ts";
import { offline, runPhase, type Call, type Inference, type Phase, type Workspace } from "./recovery-session.ts";
import { analysisPrompt, cases, documentInputs, documents, documentSuite, expectedPlan,
	planPrompt, reviewOutcome, reviewPrompt, scorePlan, synthesisPrompt, type Change, type Policy } from "./recovery-documents.ts";

type LockerChange = Exclude<Change, "shared">;
const answers = {
	red: "red=9 [R2]\nblue=4 [B1]",
	blue: "red=7 [R1]\nblue=6 [B2]",
	none: "red=7 [R1]\nblue=4 [B1]",
};
/** The model reviewer has no authority to override the fixed answer key. */
export function scoreRecovery(claims: string[], draft: string, verdict: string, change: LockerChange = "red") {
	const expected = answers[change];
	return claims.length === 2 && claims.join("\n") === expected && draft === expected && verdict === "APPROVE";
}

function checkpoint(manager: SessionManager, suite: string, inputs: Record<typeof keys[number], string>) {
	const entries = manager.getBranch().filter(entry => entry.type === "custom" && entry.customType === suite);
	const entry = entries[0];
	assert.ok(entries.length === 1 && entry?.type === "custom" && Array.isArray(entry.data), "missing or ambiguous checkpoint");
	return preview(entry.data, inputs, new Set(keys));
}

async function investigate(
	{ ref, change, documents: detailed, context }: Workspace, manager: SessionManager, phase: Phase, calls: Call[],
	sources: Record<typeof keys[number], string>, infer: Inference, interrupt: () => Promise<void>,
) {
	assert.ok(phase !== "deny-read" && phase !== "deny-delegate");
	const suite = context ? contextSuite : detailed ? documentSuite : "locker-workers-v3";
	const inputs = detailed ? documentInputs(sources, ref)
		: { red: JSON.stringify([suite, ref, sources.red]), blue: JSON.stringify([suite, ref, sources.blue]) };
	const expected = cases[phase === "capture" ? "none" : change].report;
	const finding = (key: typeof keys[number]) => detailed ? expected.split("\n")[keys.indexOf(key)]! : readClaim(key, sources[key]);
	const analyze = (key: typeof keys[number]) => infer(key, detailed ? analysisPrompt(key, sources)
		: `The ${key} key has record <revision>: <locker number> = ${sources[key]}. Return only ${key}=<number> [<revision>].`, finding(key));
	if (phase === "capture") {
		const rows = [];
		for (const key of keys) {
			const claim = await analyze(key);
			assert.equal(claim, finding(key), "invalid initial claim");
			rows.push(snapshot(key, inputs[key], claim));
		}
		manager.appendCustomEntry(suite, rows);
		await interrupt();
		return "captured" as const;
	}
	const plan = checkpoint(manager, suite, inputs);
	if (phase === "refresh") {
		// Freeze the updated findings once so model variance in analysis cannot
		// masquerade as an effect of changing supervisor context.
		const rows = [];
		for (const key of keys) {
			const claim = plan.saved[key] ?? await analyze(key);
			rows.push(snapshot(key, inputs[key], claim));
		}
		manager.appendCustomEntry(suite + "-current", rows);
		return "refreshed" as const;
	}
	const prior = reusableClaims(phase, plan.saved);
	const reused = Object.keys(prior);
	// The proposal is scored, never used as permission to recover a branch.
	const required = expectedPlan(phase, change);
	assert.deepEqual(plan.reusable, cases[change].valid, "incorrect freshness decision");
	assert.deepEqual(reused, required, "incorrect reuse");
	const proposal = detailed ? await infer("plan", planPrompt(phase, plan.reusable), "REUSE " + (required.join(",") || "none")) : undefined;
	const decision = proposal === undefined ? undefined : scorePlan(proposal, phase, change);
	const claims: string[] = [];
	if (context) {
		const updated = checkpoint(manager, suite + "-current", inputs);
		assert.deepEqual(updated.stale, [], "changed or missing paired findings");
		for (const key of keys) claims.push(updated.saved[key]!);
	} else {
		for (const key of keys) claims.push(prior[key] ?? await analyze(key));
	}
	const records = claims.join("\n");
	const draft = await infer("synthesis", detailed ? synthesisPrompt(records, !!context)
		: `Return these records verbatim, red then blue, one per line. No prose.\n${fenceUntrusted(records)}`, detailed ? expected + (context ? route : "") : records);
	const target = detailed ? expected : change === "shared" ? assert.fail("not a locker scenario") : answers[change];
	const deliveryCorrect = context ? checkDelivery(draft, target) : draft === target;
	const verdict = await infer("review", detailed ? reviewPrompt(sources, draft, context ? correction : "")
		: `Records: red ${sources.red}; blue ${sources.blue}. Check both values and citations. Reply only APPROVE or REVISE.\n${fenceUntrusted(draft)}`,
		deliveryCorrect ? "APPROVE" : "REVISE");
	const fresh = context ? [] : keys.filter(key => !required.includes(key));
	assert.deepEqual(calls.map(c => c.step), [...(context === "native" ? ["compact"] : []), ...(detailed ? ["plan"] : []), ...fresh, "synthesis", "review"]);
	const review = detailed ? reviewOutcome(change, claims, draft, verdict, context ? route : "") : undefined;
	const evidencePresent = !context || calls.find(c => c.step === "synthesis")?.context?.hasCorrection === true;
	const accepted = detailed
		? decision?.correct === true && review === "accepted" && evidencePresent
		: change !== "shared" && scoreRecovery(claims, draft, verdict, change);
	return { answer: draft, deliveryCorrect, evidencePresent, verdict, reused, claims, accepted, ...(decision ? { decision, proposal, review } : {}) };
}

function spend(calls: Call[]) {
	const total = (key: "estimatedUsd" | "tokens") => calls.reduce<number | null>((sum, c) =>
		sum === null || c[key] === null ? null : sum + c[key], 0);
	return { totalTokens: total("tokens"), estimatedUsd: total("estimatedUsd") };
}

/** A missing observation invalidates its total, not the measurements from earlier calls. */
export function failureUsage(calls: Call[]) {
	return {
		...spend(calls),
		knownTokens: calls.reduce((sum, c) => sum + (c.tokens ?? 0), 0),
		knownUsd: calls.reduce((sum, c) => sum + (c.estimatedUsd ?? 0), 0),
		missingTokens: calls.filter(c => c.tokens === null).length,
		missingPrices: calls.filter(c => c.estimatedUsd === null).length,
	};
}

type Measured = ReturnType<typeof spend> & { accepted: boolean };

export function recoverySavings(base: Measured, selective: Measured) {
	if (!base.accepted || !selective.accepted) return null;
	return {
		tokens: base.totalTokens === null || selective.totalTokens === null ? null : base.totalTokens - selective.totalTokens,
		estimatedUsd: base.estimatedUsd === null || selective.estimatedUsd === null ? null : Number((base.estimatedUsd - selective.estimatedUsd).toFixed(12)),
	};
}

export function workerRecoveryEval(model?: Selection, change: LockerChange = "red") {
	return compare(model, change, "locker");
}

export function documentRecoveryEval(model?: Selection, change: Change = "red") {
	return compare(model, change, "documents");
}

export function contextRecoveryEval(model?: Selection, change: Change = "red") {
	return compare(model, change, "context");
}

function compare(model: Selection | undefined, change: Change, experiment: "locker" | "documents" | "context") {
	const detailed = experiment !== "locker";
	const compareContext = experiment === "context";
	const suite = compareContext ? contextSuite : detailed ? documentSuite : "locker-workers-v3";
	return withEvalWorkspace(model, async (root, cwd) => {
		const agentDir = join(root, "agent");
		process.env.PI_AGENT_DIR = process.env.PI_CODING_AGENT_DIR = agentDir;
		const agents = join(agentDir, "persona", "agents");
		await mkdir(agents, { recursive: true });
		await writeFile(join(agentDir, "settings.json"), JSON.stringify(settings));
		await writeFile(join(agents, `${PERSONA}.md`), `---\nname: ${PERSONA}\npersona: true\n---\nInvestigate the ${detailed ? "transit" : "locker"} records.`);
		await writeFile(join(agents, "analyst.md"), "---\nname: analyst\ntools: []\n---\nUse only the supplied data. Return exactly the requested format.");
		const initialFiles = detailed ? documents("none") : { red: "R1: 7", blue: "B1: 4" };
		for (const key of keys) await writeFile(join(cwd, key), initialFiles[key]);
		const pin = model ?? offline;
		const ref = `${pin.provider}/${pin.id}`;
		const sessions = join(root, "sessions");
		const initial = SessionManager.create(cwd, sessions);
		let path = initial.getSessionFile()!;
		const capture: Call[] = [];
		const workspace = { cwd, agentDir, model, ref, change, documents: detailed };
		const attempted: Call[][] = [];
		async function run(manager: SessionManager, phase: Phase, calls: Call[], context?: ContextArm) {
			const arm = context ? { ...workspace, context } : workspace;
			attempted.push(calls);
			try {
				return await runPhase(arm, manager, phase, calls, (sources, infer, interrupt) =>
					investigate(arm, manager, phase, calls, sources, infer, interrupt));
			} catch (error) {
				const partial = attempted.flat();
				throw new Error(`${context && phase !== "capture" ? context : phase} failed after ${partial.length} model requests (${JSON.stringify(failureUsage(partial))}): ${String(error).slice(0, 240)}`);
			}
		}
		const interrupted = await run(initial, "capture", capture, compareContext ? "full" : undefined) === "captured";
		assert.ok(interrupted);
		if (change !== "none") {
			const key = change === "shared" ? "red" : change;
			await writeFile(join(cwd, key), detailed ? documents(change)[key] : key === "red" ? "R2: 9" : "B2: 6");
		}
		// Native forks of one closed session prevent contamination between trials.
		const fork = () => SessionManager.forkFrom(path, cwd, sessions);
		const deniedCalls: Call[] = [];
		const revoked = await run(fork(), "deny-read", deniedCalls);
		const delegationRevoked = await run(fork(), "deny-delegate", deniedCalls);
		assert.equal(revoked, "denied");
		assert.equal(delegationRevoked, "denied");
		const refresh: Call[] = [];
		if (compareContext) {
			const prepared = fork();
			assert.equal(await run(prepared, "refresh", refresh, "full"), "refreshed");
			assert.deepEqual(refresh.map(c => c.step), keys.filter(key => !cases[change].valid.includes(key)));
			path = prepared.getSessionFile()!;
		}
		const setup = [...capture, ...refresh];
		async function trial(policy: Policy, context?: ContextArm) {
			const calls: Call[] = [];
			const result = await run(fork(), policy, calls, context);
			assert.ok(typeof result === "object");
			const byRole = (role: Call["role"]) => {
				const group = calls.filter(c => c.role === role);
				return { requests: group.length, ...spend(group) };
			};
			return { policy, context, calls, status: result.accepted ? "accepted" : "rejected", ...result, ...spend(calls),
				supervisor: byRole("supervisor"), workers: byRole("worker"),
				withCapture: { requests: setup.length + calls.length, ...spend([...setup, ...calls]) } };
		}
		// Rotate the first arm without changing the paired capture.
		const trials: Awaited<ReturnType<typeof trial>>[] = [];
		const offset = change === "red" ? 0 : change === "blue" ? 1 : 2;
		const arms = compareContext ? ["full", "native", "handoff"] as const : ["restart", "prefix", "selective"] as const;
		for (const arm of [...arms.slice(offset), ...arms.slice(0, offset)]) {
			trials.push(arm === "full" || arm === "native" || arm === "handoff" ? await trial("selective", arm) : await trial(arm));
		}
		const byName = (name: Policy | ContextArm) => trials.find(t => (t.context ?? t.policy) === name)!;
		const first = byName(arms[0]), second = byName(arms[1]), last = byName(arms[2]);
		const all = attempted.flat();
		const requests = all.length;
		const accepted = trials.filter(t => t.accepted).length;
		const passed = accepted === trials.length;
		const total = spend(all);
		const totals = { requests, ...total, accepted, rejected: trials.length - accepted,
			usdPerCorrectAccepted: accepted && total.estimatedUsd !== null ? total.estimatedUsd / accepted : null };
		const reuse = {
			// The context arms share one refresh, so don't count reuse three times.
			executed: compareContext ? first.reused.length : trials.reduce((sum, t) => sum + t.reused.length, 0),
			proposedStale: trials.reduce((sum, t) => sum + (t.decision?.stale.length ?? 0), 0),
		};
		return { suite, mode: model ? "live" : "offline-smoke", model: ref, pi: VERSION,
			capture, refresh, change, interrupted, revoked, delegationRevoked, revokedRequests: deniedCalls.length, requests, trials, totals, reuse,
			vsRestart: compareContext ? undefined : recoverySavings(first, last),
			vsPrefix: compareContext ? undefined : recoverySavings(second, last),
			handoffVsFull: compareContext ? recoverySavings(first, last) : undefined,
			nativeVsFull: compareContext ? recoverySavings(first, second) : undefined,
			savedRequests: passed ? first.calls.length - last.calls.length : null, exitCode: passed ? 0 : 2 };
	});
}
