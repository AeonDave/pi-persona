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
import { AsyncLocalStorage } from "node:async_hooks";
import type { AsyncRun, ProgressReading } from "../engine/async.ts";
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
}

/** One joined run as the script receives it: the worker's own text, never the fenced report. */
export interface FlowRunResult {
	ok: boolean;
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

/** Whether a script that is still running issued `callId`. Unlike {@link flowOf}, it answers from anywhere. */
export function inRunningFlow(callId: string): boolean {
	for (const id of running) if (callId.startsWith(`${id}/`)) return true;
	return false;
}
