/** Session-native terminal archive ownership. Owners are frozen before asynchronous work starts. */
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { TerminalResultArchive } from "../results/archive.ts";
import { payloadBytes } from "../results/record.ts";
import { resultReceipt, selectTerminalOutput, type ResultReceipt } from "../results/retrieval.ts";
import { RESULT_MAX_ENTRIES, RESULT_MAX_PAYLOAD_BYTES, TERMINAL_RESULT_ENTRY, type TerminalResultInput, type TerminalStatus } from "../results/types.ts";
import { NativeAppendBudget } from "../io/native-append-budget.ts";
import type { AgentResult } from "../orchestration/types.ts";
import { emptyUsage } from "../engine/stream.ts";
import { type AsyncRun, type AsyncRunTracker } from "../engine/async.ts";

export interface CaptureMetadata {
	originRunId?: string;
	label?: string;
	status?: TerminalStatus;
	partial?: string;
}
/**
 * Origin run id of a top-level UNTRACKED root record (`/orchestrate`, a mandated
 * `orchestration:` turn): `root:<uuid>`, unique per process and session, 41 characters (within the
 * record's 128 limit) and never shaped like a tracker id (`run-<n>`), so the persona-cost rebuild
 * counts that root's aggregate once and the run-id counter scan ignores it. Never given to a tracked
 * run (its tracker record already carries `run-<n>`) or a leg.
 */
export function untrackedRootRunId(): string {
	return `root:${randomUUID()}`;
}
export type CaptureResult = (origin: string, result: AgentResult, meta?: CaptureMetadata) => ResultReceipt;
interface Owner {
	id: string;
	file: string | undefined;
	manager: ExtensionContext["sessionManager"];
	generation: string;
	archive: TerminalResultArchive;
}

export class SessionResults {
	private owner: Owner | undefined;
	private disposed = false;
	private readonly captures = new Map<AsyncRun, CaptureResult>();
	private readonly tracked = new WeakSet<AsyncRunTracker>();

	constructor(privateApi: Pick<ExtensionAPI, "appendEntry">) {
		this.append = (type, data) => privateApi.appendEntry(type, data);
	}
	private readonly append: (type: string, data: unknown) => void;

	activate(ctx: ExtensionContext): TerminalResultArchive {
		// Shutdown revokes the previous owner. Reusing this factory for another activation starts
		// a fresh owner even when the native session id and manager are unchanged.
		if (this.disposed) {
			this.disposed = false;
		}
		const manager = ctx.sessionManager;
		// A context without a session manager (e.g. --no-session / UI-less runs) still gets an
		// honest MEMORY-ONLY owner: bounded runtime retention, no persistence claims.
		const id = manager ? manager.getSessionId() : `memory:${randomUUID()}`;
		const file = manager ? manager.getSessionFile() : undefined;
		const previous = this.owner;
		// File identity owns persisted history. A memory owner additionally needs manager identity.
		if (previous && previous.id === id && previous.file === file && (file !== undefined || previous.manager === manager)) return previous.archive;
		const generation = randomUUID();
		// Freeze all-branch history now. A storage read failure belongs to archive accounting,
		// not to the ordinary work being launched; never retry through a mutable future context.
		let entries: readonly unknown[] = [];
		let historyError: unknown;
		let historyFailed = false;
		try { entries = manager ? manager.getEntries() : []; } catch (error) { historyError = error; historyFailed = true; }
		const budget = file && isAbsolute(file) ? new NativeAppendBudget(file, id, {
			customType: TERMINAL_RESULT_ENTRY, maxEntries: RESULT_MAX_ENTRIES, maxBytes: RESULT_MAX_PAYLOAD_BYTES, cost: payloadBytes,
		}) : undefined;
		const owner: Owner = {
			id, file, manager, generation,
			archive: new TerminalResultArchive({
				entries: () => { if (historyFailed) throw historyError; return entries; },
				persistent: file !== undefined,
				...(budget ? { commitWithinQuota: (cost, append) => budget.append(cost, append) } : {}),
				append: (type, data) => {
					if (this.owner !== owner || (manager && (manager.getSessionId() !== id || manager.getSessionFile() !== file))) {
						throw new Error("Terminal archive owner was revoked");
					}
					this.append(type, data);
				},
			}),
		};
		this.owner = owner;
		return owner.archive;
	}

	get archive(): TerminalResultArchive | undefined { return this.owner?.archive; }

	launchWarnings(ctx: ExtensionContext, expectedReports: number): string[] {
		const owner = this.owner;
		const manager = ctx.sessionManager;
		if (!owner || manager?.getSessionFile() !== owner.file || (manager && manager.getSessionId() !== owner.id)
			|| (owner.file === undefined && owner.manager !== manager)) return [];
		return owner.archive.launchWarnings(expectedReports);
	}

	/** Bind at logical creation, not at settlement through lastCtx. Each scope has its own origin namespace. */
	bind(scope: string): CaptureResult {
		const owner = this.owner;
		const prefix = `${owner?.generation ?? randomUUID()}:${scope}`;
		return (origin, result, meta = {}) => {
			if (!owner || this.owner !== owner || (owner.manager && (owner.manager.getSessionId() !== owner.id || owner.manager.getSessionFile() !== owner.file))) {
				return { warning: "Terminal report not archived: owning session activation is no longer current." };
			}
			const status = meta.status ?? (result.ok ? "done" : result.failureKind === "abort" ? "stopped" : "failed");
			const selected = selectTerminalOutput(result.output, meta.partial ?? "", status);
			const output = selected?.body ?? result.error ?? "(no output)";
			const input: TerminalResultInput = {
				originKey: `${prefix}:${origin}`, status, agent: result.agent.slice(0, 128), body: output,
				provenance: selected?.provenance ?? (result.error ? "error" : "result-output"),
				...(meta.originRunId ? { originRunId: meta.originRunId.slice(0, 128) } : {}),
				...(meta.label ? { label: meta.label.slice(0, 256) } : {}),
				...(result.modelUsed ? { model: result.modelUsed.slice(0, 512) } : {}),
				...(result.thinkingRequested ? { thinkingRequested: result.thinkingRequested } : {}),
				...(result.thinkingEffective ? { thinkingEffective: result.thinkingEffective } : {}),
				...(result.criticReview === undefined ? {} : { criticReview: result.criticReview }),
				...(result.verification === undefined ? {} : { verification: result.verification }),
				...(result.error ? { error: result.error.slice(0, 2048) } : {}),
				usage: { input: result.usage.input, output: result.usage.output,
					...(result.usage.cacheRead !== undefined ? { cacheRead: result.usage.cacheRead } : {}),
					...(result.usage.cacheWrite !== undefined ? { cacheWrite: result.usage.cacheWrite } : {}),
					...(result.usage.cost !== undefined ? { cost: result.usage.cost } : {}),
					...(result.usage.turns !== undefined ? { turns: result.usage.turns } : {}),
				},
			};
			try { return resultReceipt(owner.archive.save(input)); }
			catch { return { warning: "Terminal report not archived: storage callback failed." }; }
		};
	}

	/** Register before the ordinary completion listener. onCreate precedes even a synchronous thunk failure. */
	track(tracker: AsyncRunTracker): void {
		if (this.tracked.has(tracker)) return;
		this.tracked.add(tracker);
		// These two observers belong to the tracker/factory, not to an individual owner. Keeping
		// their original position guarantees the receipt exists before notification listeners on
		// every activation. Neither observer retains a revoked owner after dispose clears captures.
		tracker.onCreate((run) => {
			if (!this.disposed && this.owner) this.captures.set(run, this.bind("tracker"));
		});
		tracker.onComplete((run) => {
			const capture = this.captures.get(run);
			this.captures.delete(run);
			if (!capture) return;
			const result = run.result ?? { agent: run.agent, output: "", usage: emptyUsage(), ok: false, ...(run.error ? { error: run.error } : {}) };
			run.resultReceipt = capture(run.id, result, {
				originRunId: run.id, ...(run.label ? { label: run.label } : {}),
				status: run.status === "running" ? "failed" : run.status,
				partial: run.progress.output,
			});
			if (run.result) run.result.resultReceipt = { ...run.resultReceipt };
		});
	}

	/** Revoke the current activation; tracker observers retain their factory-lifetime ordering. */
	dispose(): void {
		this.disposed = true;
		this.owner = undefined;
		this.captures.clear();
	}
}
