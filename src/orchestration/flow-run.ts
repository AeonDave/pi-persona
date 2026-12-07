/**
 * Flow runner (v0.5) — execute a {@link FlowSpec} DAG: run every phase's strategy in
 * dependency order, fanning out phases whose `needs` are all satisfied in parallel,
 * threading each upstream phase's output into its dependents' task. Journals every
 * completed phase (one JSONL line) so a later run can RESUME by skipping done phases. A
 * failed phase blocks its dependents (they can't run without their input). The strategy
 * runner is injected (`deps.runPhase`), so the DAG logic is engine-agnostic and tested
 * with a stub.
 */

import { fenceUntrusted } from "../core/fence.ts";
import { formatOperatorNote } from "../core/plan-approval.ts";
import { emptyUsage } from "../engine/stream.ts";
import { type FlowPhase, type FlowSpec, topoOrder } from "./flow.ts";
import type { AgentResult, FailureKind } from "./types.ts";

export type PhaseStatus = "running" | "done" | "failed";

/** One phase ready to run: its spec, the built task, its upstream phases' results, and — in
 *  reference mode — the DIRECT upstream refs granted to this phase's legs (nothing transitive). */
export interface FlowPhaseRun {
	phase: FlowPhase;
	task: string;
	upstream: Record<string, AgentResult>;
	/** Empty in inline mode; the phase's direct needs' archived refs in reference mode. */
	resultRefs: readonly string[];
}

export type RunPhaseFn = (run: FlowPhaseRun) => Promise<AgentResult>;

/** Saving elsewhere ends the invocation at the plan checkpoint. */
export interface ApprovedPlanHandoff { planId: string; open: "fresh" | "later" }
type PlanStop = ApprovedPlanHandoff | { error: string };
export type GateDecision = boolean | { operatorNote: string } | PlanStop;

/** One journal line — appended as each phase completes (for resume). */
export interface FlowJournalEntry {
	phase: string;
	hash: string;
	ok: boolean;
	output: string;
	/** A gated phase whose checkpoint was approved — so a resume doesn't re-prompt. */
	gateApproved?: boolean;
	operatorNote?: string;
	/** Reference handoff: the archived `result:<UUID>` this phase's output lives under — the
 *  body itself is NOT journaled in that mode (resume reads it back via the archive). */
	resultRef?: string;
	/** The archive-record schema version the `resultRef` line was written against. */
	resultVersion?: 1;
}

/** A resume map value: a phase result plus whether its checkpoint gate was already approved. */
export type ResumedResult = AgentResult & {
	gateApproved?: boolean;
	operatorNote?: string;
	resultVersion?: 1;
	/** Reference handoff: the archived ref this phase was journaled under (from the journal). */
	resultRef?: string;
	/** The archived body for a phase's ref could not be read back (resume, or a live capture
	 *  that produced no ref) — dependents block on this need; nothing re-runs or falls back. */
	refUnavailable?: string;
};

export interface FlowRunDeps {
	/** Run one phase's strategy → its result (wraps `runPersonaStrategy` in prod). */
	runPhase: RunPhaseFn;
	/** The pinned run identity (I3: `flowRunHash` = flow + task + cwd) — recorded in every journal line. */
	hash: string;
	signal?: AbortSignal;
	/** Reference handoff: read a journaled ref's stored body back from the terminal archive —
	 *  how a RESUME rebuilds a done phase's output without re-running it. Required for a
	 *  reference-mode resume that has refs to restore; absent ⇒ every ref reads unavailable. */
	readArchivedResult?: (ref: string) => { ok: true; body: string; status: "done" | "failed" | "stopped"; truncated?: boolean } | { ok: false; error: string };
	/** Grace an aborted flow gets to unwind cooperatively before its still-running phases are
	 *  force-settled (defaults to {@link ABORT_GRACE_MS}); shrinkable in tests. */
	abortGraceMs?: number;
	/** Append one entry as each phase completes. */
	journal?: (entry: FlowJournalEntry) => void;
	/** A cancelled flow can still journal late phase results after the run returns. */
	onJournalDrain?: (settled: Promise<unknown>) => void;
	/** Phases already completed (from a prior run's journal) — skipped, output reused. */
	resume?: Record<string, ResumedResult>;
	/** Live UI: phase lifecycle. */
	onPhase?: (id: string, status: PhaseStatus, result?: AgentResult) => void;
	/** Decide a completed phase before admitting dependents. Without a handler a plan stops.
	 *  The Pi adapter supplies a handler for both gate kinds and rejects either one headlessly. */
	approveGate?: (phase: FlowPhase, result: AgentResult, inheritedNotes: string) => Promise<GateDecision>;
}

export interface FlowOutcome {
	ok: boolean;
	results: Record<string, AgentResult>;
	/** The terminal (sink) phases' combined output — the flow's answer. */
	output: string;
	/** The first phase that failed, when a settled result identifies one. */
	failedPhase?: string;
	/** The actionable cause of the flow's first failure, or the cancellation cause. */
	error?: string;
	/** The machine-readable cause of the flow failure. */
	failureKind?: FailureKind;
	/** The run signal fired before every phase settled ok. A cancelled flow is NOT the same as one
	 *  that merely finished without an answer, and callers report it differently. */
	cancelled?: boolean;
	/** The first checkpoint (in spec order) that was not approved, when that is the ONLY reason the
	 *  flow did not finish: a stop the operator chose, not a failure. `ok` stays false and `error`
	 *  stays "blocked: …" (a mandatory flow must keep failing closed); `output` is the gated
	 *  phase's own answer plus a stop note. */
	stoppedAtGate?: string;
	approvedPlan?: ApprovedPlanHandoff;
	/** Notes approved on terminal checkpoints, which have no next worker to carry them. Operator-authored:
	 *  kept out of `output`, which every caller fences as untrusted worker prose, and delivered beside it. */
	operatorNotes?: string;
}

/** What a finished flow IS to a reader. A checkpoint the operator declined is a STOP, their choice, never a
 *  failure: the one predicate the tool result, the tree row and the cards share. */
export function flowDisposition(outcome: { ok: boolean; stoppedAtGate?: string | undefined }): "done" | "stopped" | "failed" {
	return outcome.ok ? "done" : outcome.stoppedAtGate !== undefined ? "stopped" : "failed";
}

/** The operator moved this work out of the session, so nothing here reports or continues it. A phase
 *  that failed beside the checkpoint (the flow then has no `stoppedAtGate`) is still this session's
 *  news, unless the operator is leaving it. */
export function flowParked(outcome: { approvedPlan?: ApprovedPlanHandoff | undefined; stoppedAtGate?: string | undefined }): boolean {
	return outcome.approvedPlan !== undefined && (outcome.stoppedAtGate !== undefined || outcome.approvedPlan.open === "fresh");
}

/** How long an aborted flow is given to unwind COOPERATIVELY before its still-running phases are
 *  force-settled as cancelled. A strategy that consults the run signal returns its own (more
 *  informative) result — the last good draft, the upstream step's output, the usage already
 *  billed — inside this window; a strategy that ignores the signal must not be able to hold the
 *  whole run open. Sized for the cooperative path to actually WIN it: a strategy notices at a
 *  round boundary, and only once its in-flight legs have settled through the engine's abort path
 *  (an in-process session stop, or a child process tree kill), which is seconds rather than
 *  milliseconds. The full wait is paid only by a phase that never unwinds at all. */
const ABORT_GRACE_MS = 5_000;

const CANCELLED_ERROR = "cancelled: the flow run was aborted";

/** A phase or a UI prompt can outlive cancellation. Drop its listener on either outcome. */
async function untilAborted<T>(work: Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
	if (!signal) return work;
	let onAbort!: () => void;
	const aborted = new Promise<undefined>(resolve => {
		onAbort = () => resolve(undefined);
		if (signal.aborted) onAbort();
		else signal.addEventListener("abort", onAbort, { once: true });
	});
	try { return await Promise.race([work, aborted]); }
	finally { signal.removeEventListener("abort", onAbort); }
}

/** Await `p`, but give up after `ms`. The timer is unref'd: a pending grace must never be the
 *  reason a process stays alive. */
function within(p: Promise<unknown>, ms: number): Promise<void> {
	return new Promise((resolve) => {
		const timer = setTimeout(resolve, ms);
		timer.unref?.();
		const settle = (): void => {
			clearTimeout(timer);
			resolve();
		};
		void p.then(settle, settle);
	});
}

/** Reference handoff: how much of an upstream body is embedded as a PREVIEW (contract 2).
 *  The full report stays in the archive; the dependent pages it with `read_result`. */
export const RESULT_PREVIEW_CHARS = 1200;

function checkpointNote(id: string, note: string): string {
	return `Plan checkpoint ${JSON.stringify(id)}\n${formatOperatorNote(note)}`;
}

/** Operator instructions travel along dependency edges independently of worker output and ref grants.
 * Walk only when a note exists. A visited ancestor contributes once even through a diamond. */
function inheritedNotes(phase: FlowPhase, byId: ReadonlyMap<string, FlowPhase>, approvedNotes: ReadonlyMap<string, string>): string[] {
	if (!approvedNotes.size) return [];
	const pending = [...(phase.needs ?? [])];
	const ancestors = new Set<string>();
	while (pending.length) {
		const id = pending.pop()!;
		if (ancestors.has(id)) continue;
		ancestors.add(id);
		for (const parent of byId.get(id)?.needs ?? []) pending.push(parent);
	}
	const blocks: string[] = [];
	// Declaration order makes the reviewed text and receipt independent of parallel completion order.
	for (const id of byId.keys()) {
		const note = approvedNotes.get(id);
		if (note !== undefined && ancestors.has(id)) blocks.push(checkpointNote(id, note));
	}
	return blocks;
}

/** Build a phase's task. Inline (the default, first-class): the base task plus each upstream
 *  phase's FULL fenced output. Reference: per upstream phase ONLY a bounded fenced preview +
 *  the archived ref + its status + how to read more — never the full body. */
function buildPhaseTask(baseTask: string, spec: FlowSpec, phase: FlowPhase, upstream: Record<string, AgentResult>): string {
	const parts = [`Flow "${spec.name}" — phase "${phase.id}" (strategy: ${phase.strategy}).`, baseTask];
	if (phase.gate === "plan") parts.push("Produce a self-contained implementation plan for operator approval. Include decisions and constraints, concrete steps, and how to verify the outcome. Leave execution for after approval.");
	const ups = Object.entries(upstream);
	if (ups.length === 0) return parts.join("\n");
	if (spec.handoff === "reference") {
		parts.push("\nUpstream results (archived references — read more with the read_result tool):");
		for (const [id, r] of ups) {
			const ref = r.resultReceipt?.ref;
			parts.push(`\n--- ${id} ---`);
			parts.push(`status: ${r.ok ? "done" : "failed"}`);
			if (ref === undefined) {
				const preview = r.output.slice(0, 200);
				parts.push(preview
					? `result reference unavailable:\n${fenceUntrusted(preview)}`
					: "result reference unavailable: (no output)");
				continue;
			}
			parts.push(`result ref: ${ref}`);
			if (r.resultReceipt?.truncated) parts.push("Archive retention truncated the original report; the stored body is partial even after reading every page.");
			parts.push(`preview (first ${RESULT_PREVIEW_CHARS} of ${r.output.length} chars):\n${fenceUntrusted(r.output.slice(0, RESULT_PREVIEW_CHARS))}${r.output.length > RESULT_PREVIEW_CHARS ? "\n(preview truncated — use read_result for the rest)" : ""}`);
			parts.push(`Read the full report with the read_result tool, e.g. {"ref":"${ref}","offset":0,"limit":8000}; follow each reply's nextOffset until endOfStoredBody.`);
		}
		return parts.join("\n");
	}
	parts.push("\nUpstream results to build on:");
	for (const [id, r] of ups) parts.push(`\n--- ${id} ---\n${fenceUntrusted(r.output)}`);
	return parts.join("\n");
}

/** A checkpoint ends its dependency level for the whole invocation: a saved plan can transfer
 * control to a fresh session. Between checkpoints, each phase waits only for its own inputs.
 * A resume skips work at its original depth so it cannot move a branch across a checkpoint. */
function checkpointStages(byId: ReadonlyMap<string, FlowPhase>, done: ReadonlyMap<string, ResumedResult>): FlowPhase[][] {
	const phases = [...byId.values()];
	const topo = topoOrder(phases);
	if (!topo.ok) throw new Error(topo.error);
	const depths = new Map<string, number>();
	for (const id of topo.order) {
		let depth = 0;
		for (const need of byId.get(id)!.needs ?? []) depth = Math.max(depth, (depths.get(need) ?? -1) + 1);
		depths.set(id, depth);
	}
	const levels: FlowPhase[][] = [];
	for (const phase of phases) {
		(levels[depths.get(phase.id)!] ??= []).push(phase);
	}
	const stages: FlowPhase[][] = [];
	let stage: FlowPhase[] = [];
	for (const level of levels) {
		const pending = level.filter(p => !done.has(p.id));
		for (const phase of pending) stage.push(phase);
		if (pending.some(p => p.gate)) {
			stages.push(stage);
			stage = [];
		}
	}
	if (stage.length) stages.push(stage);
	return stages;
}

export async function runFlow(spec: FlowSpec, baseTask: string, deps: FlowRunDeps): Promise<FlowOutcome> {
	const byId = new Map(spec.phases.map((p) => [p.id, p]));
	const reference = spec.handoff === "reference";
	/** One journal write, mode-aware: reference lines carry the ref (+version marker) and never
	 *  the body; inline lines stay byte-identical to the historical format. */
	const journalSettled = (id: string, r: AgentResult, gateApproved = false, operatorNote?: string): void => {
		if (!deps.journal) return;
		const ref = r.resultReceipt?.ref;
		deps.journal({
			phase: id, hash: deps.hash, ok: r.ok, output: reference ? "" : r.output,
			...(reference && r.ok && ref !== undefined ? { resultRef: ref, resultVersion: 1 as const } : {}),
			...(gateApproved ? { gateApproved: true } : {}), ...(operatorNote !== undefined ? { operatorNote } : {}),
		});
	};
	/** Reference resume: rebuild a done phase's output from the terminal archive. A ref that
	 *  cannot be read back marks the phase `refUnavailable` — its dependents BLOCK (no respawn,
	 *  no inline fallback, no re-run of the done phase); the error says why. */
	const restoreResumed = (r: ResumedResult): ResumedResult => {
		if (r.refUnavailable) return { ...r, output: "" };
		const ref = r.resultRef;
		if (ref === undefined) {
			return { ...r, output: "", refUnavailable: "the phase was journaled without an archived result reference" };
		}
		if (r.resultVersion !== 1) return { ...r, output: "", refUnavailable: "unsupported or missing archived result journal version" };
		const read = deps.readArchivedResult?.(ref);
		if (!read) return { ...r, output: "", refUnavailable: `archived result ${ref} is unreadable (no archive reader is wired for this run)` };
		if (!read.ok) return { ...r, output: "", refUnavailable: `archived result ${ref} is unreadable (${read.error})` };
		if (read.status !== "done") return { ...r, output: "", refUnavailable: `archived result ${ref} has status ${read.status}; expected done` };
		return { ...r, output: read.body, resultReceipt: { ...(r.resultReceipt ?? {}), ref, ...(read.truncated === undefined ? {} : { truncated: read.truncated }) } };
	};
	// A gated phase only satisfies its dependents once its checkpoint is "passed" (or it blocks
	// them once "rejected"). Resume pre-seeds gates the journal already recorded as approved.
	const gateState = new Map<string, "passed" | "rejected">();
	const approvedNotes = new Map<string, string>();
	const done = new Map<string, ResumedResult>();
	for (const [id, r0] of Object.entries(deps.resume ?? {})) {
		const gated = !!byId.get(id)?.gate;
		// A gated phase resumed as ok but WITHOUT a recorded approval (the process died between
		// journaling its completion and its gate decision) must RE-RUN, not be treated as done —
		// otherwise it sits in `done` with an unresolved gate and its dependents can never run.
		let r: ResumedResult = r0;
		if (reference && r0.ok) {
			const restored = restoreResumed(r0);
			r = restored.resultReceipt?.ref !== undefined ? restored : { ...restored, refUnavailable: restored.refUnavailable ?? "the phase has no archived result reference" };
		}
		// An invalid reference cannot turn this historical checkpoint into newly paid work.
		if (gated && r.ok && !r.gateApproved && !r.refUnavailable) continue;
		done.set(id, r);
		if (gated && r0.gateApproved) gateState.set(id, "passed");
		if (byId.get(id)?.gate === "plan" && r0.gateApproved && r0.operatorNote !== undefined) approvedNotes.set(id, r0.operatorNote);
	}
	let cancelled = false;
	// A blocked dependent may be declared before the phase that actually failed.
	const blockedPhaseIds = new Set<string>();
	let planStop: { phase: string; decision: PlanStop } | undefined;

	for (const stage of checkpointStages(byId, done)) {
		if (deps.signal?.aborted) { cancelled = true; break; }
		const active = new Set<string>();
		let forced = false;

		const execute = async (p: FlowPhase): Promise<void> => {
			if (deps.signal?.aborted) return;
			const needs = p.needs ?? [];
			const rejected = needs.some(id => gateState.get(id) === "rejected");
			const unavailable = needs.find(id => done.get(id)?.refUnavailable);
			if (rejected || unavailable !== undefined || needs.some(id => !done.get(id)?.ok)) {
				const error = rejected ? "blocked: a checkpoint gate was not approved"
					: unavailable !== undefined ? `blocked: upstream phase "${unavailable}" result reference is unavailable (${done.get(unavailable)?.refUnavailable})`
					: "blocked: an upstream phase failed";
				const r: AgentResult = { agent: p.id, output: "", usage: emptyUsage(), ok: false, error };
				blockedPhaseIds.add(p.id);
				done.set(p.id, r);
				deps.onPhase?.(p.id, "failed", r);
				journalSettled(p.id, r);
				return;
			}

			active.add(p.id);
			deps.onPhase?.(p.id, "running");
			const upstream = Object.fromEntries(needs.map(id => [id, done.get(id)!]));
			// Only direct needs grant archive reads. Operator notes follow ancestry separately.
			const resultRefs = reference
				? needs.map(id => done.get(id)?.resultReceipt?.ref).filter((ref): ref is string => ref !== undefined)
				: [];
			const notes = inheritedNotes(p, byId, approvedNotes).join("\n\n");
			const task = [buildPhaseTask(baseTask, spec, p, upstream), notes].filter(Boolean).join("\n\n");
			let r: ResumedResult;
			try {
				r = await deps.runPhase({ phase: p, task, upstream, resultRefs });
			} catch (err) {
				const error = err instanceof Error ? err.message : String(err);
				r = { agent: p.id, output: "", usage: emptyUsage(), ok: false, error };
			}
			if (reference && r.ok && r.resultReceipt?.ref === undefined) {
				r = { ...r, refUnavailable: "the phase completed without an archived result reference" };
			}
			active.delete(p.id);
			if (forced) {
				// The UI and outcome are final. A late success is still reusable on resume.
				if (r.ok) journalSettled(p.id, r);
				return;
			}
			done.set(p.id, r);
			deps.onPhase?.(p.id, r.ok ? "done" : "failed", r);
			journalSettled(p.id, r);
		};

		// Register dependency promises in topological order. Previously completed needs
		// (resume or an earlier checkpoint) already have their result in done.
		const pending = new Map<string, Promise<void>>();
		for (const phase of stage) {
			const waits = (phase.needs ?? []).map(id => pending.get(id)).filter((p): p is Promise<void> => p !== undefined);
			pending.set(phase.id, waits.length ? Promise.all(waits).then(() => execute(phase)) : execute(phase));
		}
		const drain = Promise.allSettled(pending.values());
		deps.onJournalDrain?.(drain);
		await untilAborted(Promise.all(pending.values()), deps.signal);
		if (deps.signal?.aborted) {
			await within(drain, deps.abortGraceMs ?? ABORT_GRACE_MS);
			forced = true;
			for (const id of active) {
				const r: AgentResult = { agent: id, output: "", usage: emptyUsage(), ok: false, error: CANCELLED_ERROR, failureKind: "abort" };
				done.set(id, r);
				deps.onPhase?.(id, "failed", r);
			}
			cancelled = spec.phases.some(p => done.get(p.id)?.ok !== true || (p.gate && !gateState.has(p.id)));
			break;
		}

		// All checkpoint peers have settled. Prompt in declaration order and hold every
		// later level until these decisions are complete, including independent branches.
		for (const phase of stage) {
			const r = done.get(phase.id);
			if (!phase.gate || !r?.ok) continue;
			const notes = phase.gate === "plan" ? inheritedNotes(phase, byId, approvedNotes).join("\n\n") : "";
			const approved = deps.approveGate ? await untilAborted(deps.approveGate(phase, r, notes), deps.signal) : phase.gate !== "plan";
			if (approved === undefined || deps.signal?.aborted) { cancelled = true; break; }
			if (typeof approved !== "boolean" && !("operatorNote" in approved)) {
				planStop = { phase: phase.id, decision: approved };
				break;
			}
			gateState.set(phase.id, approved ? "passed" : "rejected");
			if (approved) {
				const note = typeof approved === "object" ? approved.operatorNote : undefined;
				if (note !== undefined) approvedNotes.set(phase.id, note);
				journalSettled(phase.id, r, true, note);
			}
		}
		if (planStop || cancelled) break;
	}

	// Missing reference evidence is a failed resume, even when the saved phase is a sink
	// with no dependent to expose the problem. Retain it in done to prevent any respawn.
	for (const [id, result] of done) {
		if (result.refUnavailable) done.set(id, {
			...result, ok: false, error: `Archived result reference is unavailable: ${result.refUnavailable}`, failureKind: "contract",
		});
	}
	const results: Record<string, AgentResult> = Object.fromEntries(
		spec.phases.filter(p => done.has(p.id)).map(p => [p.id, done.get(p.id)!]),
	);
	const needed = new Set(spec.phases.flatMap((p) => p.needs ?? []));
	const terminals = spec.phases.filter((p) => !needed.has(p.id));
	const operatorNotes = terminals.flatMap((p) => {
		const note = approvedNotes.get(p.id);
		return note === undefined ? [] : [checkpointNote(p.id, note)];
	}).join("\n\n");
	const terminalOutput = terminals
		.map((p) => {
			const result = done.get(p.id);
			return `${result?.output ?? ""}${result?.resultReceipt?.truncated ? "\n[pi-persona] Archive retention truncated this report; this is the partial stored body." : ""}`;
		})
		.filter((s) => s.trim())
		.join("\n\n---\n\n");
	const ok = !planStop && !cancelled && spec.phases.every((p) => (done.get(p.id)?.ok ?? false) && !(p.gate === "plan" && gateState.get(p.id) === "rejected"));
	const failures = spec.phases
		.map((phase) => ({ phase, result: done.get(phase.id) }))
		.filter((entry): entry is { phase: FlowPhase; result: AgentResult } => entry.result !== undefined && !entry.result.ok);
	const rootFailures = failures.filter((entry) => !blockedPhaseIds.has(entry.phase.id));
	const cancellation = cancelled;
	// Cancellation is authoritative: a normal failure from an earlier phase must not replace the
	// user's stop with an ordinary failure classification. Prefer an explicitly aborted phase when
	// one settled, otherwise keep the cancellation at flow level without inventing a failed phase.
	const failure = cancellation
		? failures.find((entry) => entry.result.failureKind === "abort")
		: rootFailures[0] ?? failures[0];
	// A rejected checkpoint is a STOP, not a failure, only when nothing else went wrong: a real phase
	// failure or a cancellation is the more important fact and keeps its ordinary report. A rejected
	// gate with no dependents blocks nothing, so the flow is still `ok` and was not stopped.
	const handoff = planStop && "planId" in planStop.decision ? planStop.decision : undefined;
	const saveError = planStop && "error" in planStop.decision ? planStop.decision.error : undefined;
	const stoppedAtGate = !cancellation && !ok && rootFailures.length === 0 && !saveError
		? (handoff ? planStop?.phase : spec.phases.find((p) => gateState.get(p.id) === "rejected")?.id)
		: undefined;
	const failedPhase = failure?.phase.id ?? (saveError ? planStop?.phase : undefined);
	const error = cancellation ? (failure?.result.error ?? CANCELLED_ERROR) : (failure?.result.error ?? saveError ?? (handoff ? `approved plan saved; open with /plans ${handoff.planId}` : undefined));
	const failureKind = cancellation ? "abort" as const : (failure?.result.failureKind ?? (saveError ? "contract" : undefined));
	const failureText = failedPhase
		? `Flow failed at phase "${failedPhase}": ${error ?? "the phase failed"}`
		: `Flow failed: ${error ?? "the flow did not complete successfully"}`;
	const cancellationText = `Flow cancelled${failedPhase ? ` at phase "${failedPhase}"` : ""}: ${error ?? CANCELLED_ERROR}`;
	const outputAlreadySignalsCancellation = /\b(?:cancel(?:led|lation)?|abort(?:ed)?|stopp?ed)\b/i.test(terminalOutput);
	const terminalReport = (): string => {
		if (planStop) {
			const message = handoff ? `Approved plan saved. Open it in a clean session with /plans ${handoff.planId}. This flow stopped before the next phase.` : saveError;
			return [...spec.phases.map(p => done.get(p.id)?.output ?? ""), message, ...(failure ? [failureText] : [])].filter(Boolean).join("\n\n");
		}
		// A rejected checkpoint answers with the gated phase's own output: that is what the operator was
		// asked to approve, and dropping it on a "no" would throw away work already paid for. Another
		// branch that finished keeps its answer beside it.
		if (stoppedAtGate !== undefined) {
			return [
				terminals.some(p => p.id === stoppedAtGate) ? "" : done.get(stoppedAtGate)?.output ?? "",
				terminalOutput,
				`- flow stopped at checkpoint "${stoppedAtGate}": not approved (declined, dismissed, or no interactive session).${needed.has(stoppedAtGate) ? " Dependent phases were blocked." : ""}`,
			].filter((part) => part.trim()).join("\n\n");
		}
		if (cancellation) {
			if (!terminalOutput.trim()) return cancellationText;
			return outputAlreadySignalsCancellation ? terminalOutput : `${terminalOutput}\n\n${cancellationText}`;
		}
		if (!failure) return terminalOutput;
		// A failed phase's partial output is work already paid for: keep it beside the failure, as a
		// rejected checkpoint keeps its gated output. Parallel roots drain one shared budget, so several
		// can fail at once; each keeps its own. A failed terminal is already in `terminalOutput`.
		const partials = rootFailures
			.filter((entry) => !terminals.includes(entry.phase))
			.map((entry) => entry.result.output);
		return [...partials, terminalOutput, failureText].filter((part) => part.trim()).join("\n\n");
	};
	return {
		ok,
		results,
		output: terminalReport(),
		...(failedPhase ? { failedPhase } : {}),
		...(error ? { error } : {}),
		...(failureKind ? { failureKind } : {}),
		...(cancelled ? { cancelled: true } : {}),
		...(stoppedAtGate !== undefined ? { stoppedAtGate } : {}),
		// The operator saved the plan whether or not a sibling phase failed beside it.
		...(handoff && !cancellation ? { approvedPlan: handoff } : {}),
		...(operatorNotes ? { operatorNotes } : {}),
	};
}
