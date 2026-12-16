/**
 * The flow a tool call belongs to. A flow's script calls tools through Pi (`ctx.executeTool`); a tool
 * that launches a run reads this scope to wait for the run and return its result, where a call from
 * the model returns a receipt and wakes the supervisor later.
 *
 * Two facts together mark a script's call. The scope follows the async call chain, and Pi names a
 * nested call `<calling id>/<n>`. Neither is enough alone: nested ids restart at every `agent_end`, and
 * the async chain also covers what a tool the script called left running (a timer, a worker's wake), so
 * a later call from the supervisor can run inside it.
 */
import { verificationSummary, type VerificationSummary } from "../core/worktree-verification.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import type { AsyncRun, ProgressReading } from "../engine/async.ts";
import type { RunBudget } from "../orchestration/run-budget.ts";
import type { FailureKind } from "../orchestration/types.ts";

export interface FlowScope {
	/** The `flow` call's own id; Pi prefixes the ids of the calls its script makes with it. */
	callId: string;
	/** The flow's tree row; the runs its script launches hang under it. */
	rootId: string;
	/** A run the script launched progressed: feeds the flow's token total and its stall clock. */
	onProgress(leg: string, progress: ProgressReading): void;
	/** Ids of the runs the script waited for. Their spend is billed on the flow's own result. */
	joined: string[];
	/** What every run the script starts draws on: the run count and token total of one tool run. */
	budget: RunBudget;
}

/**
 * Take the runs one call would start from the flow's budget, all of them or none. A refusal is the
 * call's result, so the script decides what to return; nothing is started and nothing running is stopped.
 */
export function admitFlowRuns(flow: FlowScope, runs: number): string | undefined {
	const { limits, remaining } = flow.budget;
	const most = `${limits.maxChildren} run${limits.maxChildren === 1 ? "" : "s"}`;
	const next = "Return what the script has; a new flow starts a new budget.";
	if (runs > remaining.children && remaining.children > 0) {
		return `flow: this call would start ${runs} runs and the flow's budget has ${remaining.children} of ${limits.maxChildren} left. Start fewer, or return what the script has.`;
	}
	for (let taken = 0; taken < runs; taken++) {
		const stop = flow.budget.admit();
		if (!stop) continue;
		return stop.limit === "maxChildren"
			? `flow: the script has started its ${most}, the most one flow may start. ${next}`
			: `flow: ${stop.error}. ${next}`;
	}
	return undefined;
}

/** One joined run as the script receives it: the worker's own text, never the fenced report. */
export interface FlowRunResult {
	ok: boolean;
	verification?: VerificationSummary;
	output: string;
	runId: string;
	error?: string;
	failureKind?: FailureKind;
}

/** A joined tool result carries its runs here. Nested results never reach the transcript. */
export interface FlowResultDetails {
	flowResults: FlowRunResult[];
}

/** A settled tracked run as a script sees it. */
export function flowRunResult(run: AsyncRun): FlowRunResult {
	const error = run.result?.error ?? run.error;
	return {
		ok: run.status === "done",
		output: run.result?.output ?? "",
		runId: run.id,
		...(run.result?.verification ? { verification: verificationSummary(run.result.verification) } : {}),
		...(error ? { error } : {}),
		...(run.result?.failureKind ? { failureKind: run.result.failureKind } : {}),
	};
}

const scope = new AsyncLocalStorage<FlowScope>();
const running = new Set<string>();

export async function runInFlow<T>(flow: FlowScope, work: () => Promise<T>): Promise<T> {
	running.add(flow.callId);
	try {
		return await scope.run(flow, work);
	} finally {
		running.delete(flow.callId);
	}
}

/** The flow whose script issued the tool call `callId`, if one did. */
export function flowOf(callId: string): FlowScope | undefined {
	const flow = scope.getStore();
	return flow && callId.startsWith(`${flow.callId}/`) ? flow : undefined;
}

/** Hooks receive the actual parent id. Other wrappers also issue nested calls. */
export function issuedByFlow(parentToolCallId: string | undefined): boolean {
	return parentToolCallId !== undefined && scope.getStore()?.callId === parentToolCallId && running.has(parentToolCallId);
}

/** Whether a script that is still running issued `callId`. Unlike {@link flowOf}, it answers from anywhere. */
export function inRunningFlow(callId: string): boolean {
	for (const id of running) if (callId.startsWith(`${id}/`)) return true;
	return false;
}
