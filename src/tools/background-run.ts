/**
 * `council` and `flow` as ONE tracked run (the same machinery `delegate` uses): a visible strategy or
 * flow is launched into the {@link AsyncRunTracker}, rooted in the agent tree at `async:<runId>`, and
 * reachable through the stop key `async:<runId>`: `intercom stop`, stop all, and `x` on the run's root row
 * in the f9 overlay all end the whole run. Interactive sessions get a receipt at once and ONE completion
 * follow-up (`renderCompletion`); headless sessions join the same run before the tool returns, so the
 * single turn carries the result.
 *
 * Which semaphore gates what:
 *  - `slots` is the launch pool `delegate` already uses (`maxConcurrency`). A council takes ONE slot
 *    for the whole run, exactly like one delegate leg, and shows `queued` until it has it.
 *  - The strategy SDK's own per-run semaphore (`orchestration/sdk.ts`) gates the legs INSIDE the run, so
 *    a council's members never compete with delegate legs for these slots and cannot deadlock on them.
 *  - A flow takes NO slot: its script only calls tools, and the runs those calls launch take their own.
 *    A flow that held one would deadlock on its first worker at `maxConcurrency` 1.
 *  - Token budgets, the child limit and the fork-bomb guard live in that SDK and the engine, untouched.
 *    A flow has a budget of its own for the runs its script starts (`FlowScope.budget`).
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { END_TURN_NOTE } from "../core/brief.ts";
import type { ChildUsage } from "../engine/stream.ts";
import { emptyUsage } from "../engine/stream.ts";
import type { AgentResult } from "../orchestration/types.ts";
import type { Semaphore } from "../orchestration/parallel.ts";
import { madeHeadway, type AsyncRun, type AsyncRunTracker, type IdleCoalescingNotifier, type ProgressReading } from "../engine/async.ts";
import type { AgentTree } from "../ui/agent-tree.ts";
import type { ChildUsageLedger } from "../ui/usage.ts";
import type { FlowScope } from "../flow/scope.ts";

/** What a visible runner is handed when it works for a tracked run (absent ⇒ it roots and stops itself). */
export interface TrackedRun {
	/** The tree root of this run: `async:<runId>`. Its nodes hang under it. */
	rootId: string;
	/** Fires when the run is stopped — by key, by `intercom stop`, or by the headless tool call's abort. */
	signal: AbortSignal;
	/** Interactive: the launching turn has ended and the supervisor is idle, so a coached leg may block on an
	 *  ask (the run's engines are built `async`). Headless: the call is parked in the turn and could not answer. */
	background: boolean;
	/** One leg progressed: feeds the run's cumulative tokens, and its stall clock when the leg made headway. */
	onProgress(leg: string, progress: ProgressReading): void;
	/** The run is blocked on the operator (the model picker) — or released again (`undefined`). */
	onAwaiting(label: string | undefined): void;
}

export interface BackgroundRunDeps {
	tracker: AsyncRunTracker;
	agentTree: AgentTree;
	stopRegistry: Map<string, () => void>;
	/** The launch pool shared with `delegate` (see the module comment). */
	slots: Semaphore;
	completionNotifier: Pick<IdleCoalescingNotifier<AsyncRun>, "discard">;
	startPeek(): void;
	reportLaunchWarnings?(ctx: ExtensionContext, expectedReports: number): string[];
	childUsage: ChildUsageLedger;
	publishPersonaCost(): void;
}

/** `inline` (headless) skips the status monitor: the launching call joins the run and nobody reads a status card. */
export interface LaunchMeta {
	kind: "council" | "flow";
	label: string;
	task: string;
	inline: boolean;
	/** The flow whose script made this call: the run reports its progress to that flow too. */
	flow?: FlowScope | undefined;
}

type RunWork = (run: TrackedRun) => Promise<AgentResult>;

/** The receipt an interactive `council`/`flow` launch returns. `wake` finishes "you will be woken ONCE ...". */
export function launchReceipt(kind: LaunchMeta["kind"], id: string, subject: string, wake: string): string {
	return `Launched ${kind} ${id} (${subject}) in the background — you will be woken ONCE ${wake} (${END_TURN_NOTE}).`;
}

export function storageAdvisory(ctx: ExtensionContext, runs: BackgroundRuns, expectedReports: number, transcriptWarnings: readonly string[] = []) {
	const storageWarnings = [...transcriptWarnings];
	try { storageWarnings.unshift(...runs.reportLaunchWarnings?.(ctx, expectedReports) ?? []); }
	catch { storageWarnings.unshift("Terminal report storage could not be inspected; archiving is not guaranteed."); }
	if (storageWarnings.length > 0 && ctx.hasUI) {
		try { ctx.ui.notify(`Before launch: ${storageWarnings.join(" ")}`, "warning"); }
		catch { /* An operator notification must not deny a launch. */ }
	}
	return {
		note: storageWarnings.map((warning) => `\n\n[pi-persona] Before launch: ${warning}`).join(""),
		details: storageWarnings.length ? { storageWarnings } : {},
	};
}

export interface BackgroundRuns {
	reportLaunchWarnings?(ctx: ExtensionContext, expectedReports: number): string[];
	/** Launch `work` as one tracked run and return its id. */
	launch(meta: LaunchMeta, work: RunWork): string;
	/** Join launched runs (headless): wait for all of them, stop them if `signal` aborts, drop the follow-ups
	 *  this return replaces, and bill their usage once. `onSettled` sees each settle as (done, total).
	 *  For a call a `flow`'s script made, it bills nothing: a nested result is not stored, and Pi folds its
	 *  usage into the calling result only while that call is open. The flow's own result claims the run
	 *  (`FlowScope.joined`); its budget is charged here, which bills nothing. */
	settle(ids: readonly string[], signal: AbortSignal | undefined, onSettled?: (done: number, total: number) => void, flow?: FlowScope): Promise<{ runs: AsyncRun[]; usage: ChildUsage }>;
}

export function createBackgroundRuns(d: BackgroundRunDeps): BackgroundRuns {
	function launch(meta: LaunchMeta, work: RunWork): string {
		// `mutates`: a strategy's legs and their tool grants are decided leg by leg inside the run, so the run
		// is classed as a potential writer — the fail-closed answer for a persona's fresh-verification policy
		// (whose refusal says "may mutate", which is all this classification knows). A flow is not: each
		// run its script launches is tracked and classed by itself, and a flow that counted as an undeclared
		// writer would make a persona's ownership rule refuse the flow's own first writer.
		const id = d.tracker.launch({
			agent: meta.label, task: meta.task, label: meta.label, mutates: meta.kind !== "flow", queued: true,
			...(meta.flow ? { delivery: "flow" } : {}),
		}, (onProgress, runId) => {
			const rootId = `async:${runId}`;
			const ac = new AbortController();
			d.stopRegistry.set(rootId, () => ac.abort());
			const legSeen = new Map<string, ProgressReading>();
			const legTokens = new Map<string, number>();
			const snapshot = (output = ""): { output: string; turns: number; tokens: number } => ({ output, turns: 0, tokens: [...legTokens.values()].reduce((a, b) => a + b, 0) });
			const run: TrackedRun = {
				rootId,
				signal: ac.signal,
				background: !meta.inline,
				onProgress: (leg, progress) => {
					// Headway is judged per leg - the run's own snapshot is only their token sum - by the same rule a
					// delegate leg is held to, so one chatty tool in one leg cannot keep the whole run looking alive.
					if (madeHeadway(legSeen.get(leg), progress)) d.tracker.advance(runId);
					legSeen.set(leg, progress);
					legTokens.set(leg, progress.tokens ?? legTokens.get(leg) ?? 0);
					onProgress(snapshot());
					meta.flow?.onProgress(`${runId}/${leg}`, progress);
				},
				onAwaiting: (label) => {
					d.tracker.setAwaiting(runId, label);
				},
			};
			const admitted = async (): Promise<AgentResult> => {
				d.tracker.markAdmitted(runId);
				const result = await work(run);
				// A ruling that did not complete lives in `result.output`, but a failed or stopped run's
				// report salvages the tracker's `progress.output` — hand it over so that work is not lost.
				if (!result.ok && result.output) onProgress(snapshot(result.output));
				return result;
			};
			return (meta.kind === "flow" ? admitted() : d.slots.with(admitted, ac.signal))
				.catch((error: unknown): AgentResult => {
					if (!ac.signal.aborted) throw error;
					return { agent: meta.label, output: "", usage: emptyUsage(), ok: false, error: "run aborted", failureKind: "abort" };
				});
		});
		// Visible while queued, so `x` and the tree's stop work before the pool grants a slot; the visible runner
		// upserts this same row when it starts. A flow waits for no slot; a run a script launched sits under the flow.
		d.agentTree.add({
			id: `async:${id}`, label: meta.label, kind: meta.kind, status: "running",
			...(meta.kind === "flow" ? {} : { detail: "queued" }),
			...(meta.flow ? { parentId: meta.flow.rootId } : {}),
		});
		if (!meta.inline) d.startPeek();
		return id;
	}

	async function settle(ids: readonly string[], signal: AbortSignal | undefined, onSettled?: (done: number, total: number) => void, flow?: FlowScope): Promise<{ runs: AsyncRun[]; usage: ChildUsage }> {
		flow?.joined.push(...ids);
		const runs = ids.flatMap((id) => d.tracker.peek(id) ?? []); // launch() registers each, and a running entry is never evicted
		const stopAll = (): void => {
			for (const id of ids) d.stopRegistry.get(`async:${id}`)?.();
		};
		if (signal?.aborted) stopAll();
		else signal?.addEventListener("abort", stopAll, { once: true });
		try {
			if (runs.some((run) => !run.settled)) {
				await new Promise<void>((resolve) => {
					const off = d.tracker.onComplete(() => {
						const done = runs.filter((run) => run.settled).length;
						onSettled?.(done, runs.length);
						if (done === runs.length) {
							off();
							resolve();
						}
					});
				});
			}
		} finally {
			signal?.removeEventListener("abort", stopAll);
		}
		d.completionNotifier.discard((pending) => ids.includes(pending.id)); // this return IS the delivery
		if (flow) {
			for (const run of runs) flow.budget.charge(run.result?.usage ?? emptyUsage());
			return { runs, usage: emptyUsage() };
		}
		const usage = d.childUsage.accountMany(runs.map((run) => ({ key: run.id, usage: run.result?.usage ?? emptyUsage() })));
		d.publishPersonaCost();
		return { runs, usage };
	}

	return { launch, settle, ...(d.reportLaunchWarnings ? { reportLaunchWarnings: d.reportLaunchWarnings } : {}) };
}
