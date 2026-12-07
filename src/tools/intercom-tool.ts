/** `intercom` tool registration. */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { failureDetails } from "../extension/shared.ts";
import { deliverPendingNotes, formatPendingNotes } from "../extension/completion-delivery.ts";
import { Text } from "@earendil-works/pi-tui";
import { renderPendingCall } from "../ui/pending-call.ts";
import { compactInlineText, sanitizeTerminalText } from "../ui/presentation.ts";
import { compactVisibleText } from "../ui/presentation.ts";
import { renderLiteralPreview, renderLiteralToolResult } from "../ui/literal-tool-result.ts";
import { createReportBody } from "../ui/report-body.ts";
import { buildCommunicationCardDetails, communicationPreview, parseCommunicationCardDetails } from "../ui/communication-card.ts";
import { buildRunLabelDetails, parseRunLabelDetails } from "../ui/run-labels.ts";
import { statusPreview } from "../ui/run-status.ts";
import { coachingDisabledHint, expandDetailHint, reconcileAnsweredAsk } from "../extension/shared.ts";
import {
	type AsyncRun, AsyncRunTracker, buildPeekDigest,
	dedupeRunsById, getFullRunOutput, IdleCoalescingNotifier,
	isAsyncRunStalled, observedRunModel, runDisplayLabel, runDurationLabel,
} from "../engine/async.ts";
import type { PollGuard } from "../core/nudge.ts";
import { fenceUntrusted } from "../core/fence.ts";
import { sanitizeDisplayLabel } from "../core/display-label.ts";
import { type IntercomOutcome, type IntercomParams, MAX_INTERCOM_MESSAGE_CHARS, MAX_INTERCOM_REF_CHARS, runIntercom } from "./intercom.ts";
import { fenceIntercomOutcome, type PendingAsk } from "../extension/shared.ts";
import type { InProcessBus } from "../bus/inproc.ts";
import type { PersonaController } from "../persona/controller.ts";
import { flowOf } from "../flow/scope.ts";
import { emptyUsage } from "../engine/stream.ts";
import { toolUsageField, type ChildUsageLedger } from "../ui/usage.ts";
import type { TerminalResultArchive } from "../results/archive.ts";
import { pageLiveResult, projectResultPage, resultReceiptHint, runtimeVerificationSummary } from "../results/retrieval.ts";
import type { WorkerConversations } from "../extension/conversations.ts";

export interface IntercomToolDeps {
	conversations?: WorkerConversations;
	get lastCtx(): ExtensionContext | undefined;
	set lastCtx(value: ExtensionContext | undefined);
	tracker: AsyncRunTracker;
	archive(ctx: ExtensionContext): TerminalResultArchive;
	completionNotifier: IdleCoalescingNotifier<AsyncRun>;
	intercomNotifier: IdleCoalescingNotifier<PendingAsk>;
	controller: PersonaController;
	bus: InProcessBus;
	SUPERVISOR: string;
	STALL_FLAG_MS: number;
	waitingRunIds?: () => ReadonlySet<string>;
	/** Refuses an unchanged repeat of peek/result on a running run. Built only when `config.nudge`. */
	pollGuard?: PollGuard | undefined;
	missingRunMessage(id: string, display: string | undefined): string;
	stopAgent(nodeId: string): boolean;
	steerAgent(nodeId: string, text: string): boolean;
	steerRegistry: Map<string, unknown>;
	stopRequested: Set<string>;
	/** The premature-surrender note for a settled report (config-gated), else undefined. */
	scanForSurrender(text: string): string | undefined;
	childUsage: ChildUsageLedger;
	publishPersonaCost(): void;
}

/** Fence only child-authored payloads; missing-message diagnostics remain actionable tool prose. */
export function fenceIntercomToolOutcome(out: IntercomOutcome, action: string, fence: (text: string) => string): string {
	return action === "message" && out.details.ok ? fence(out.text) : fenceIntercomOutcome(out, fence);
}

/** `run-4 (alpha) running, run-3 (scout) done, … (+2 more)` — the one bounded run listing
 *  every id-to-call-sign teaching surface shares (a run miss, a bulk stop). `none` when empty. */
export function describeRuns(runs: readonly AsyncRun[], opts: { status?: boolean; max?: number } = {}): string {
	if (runs.length === 0) return "none";
	const max = opts.max ?? 8;
	const shown = runs.slice(0, max).map((run) => `${run.id} (${runDisplayLabel(run)})${opts.status ? ` ${run.status}` : ""}`);
	return `${shown.join(", ")}${runs.length > max ? `, … (+${runs.length - max} more)` : ""}`;
}

/** Renderer-local state only. The persisted result, not this cache, owns display identity. */
interface IntercomRenderState {
	target?: { id: string; label: string };
	callText?: Text;
	formatCall?: (target: string) => string;
}

export function registerIntercomTool(pi: ExtensionAPI, d: IntercomToolDeps): void {
	const displayBusTarget = (id: string): string => d.bus.displayLabel(id);
	function displayRunTarget(id: string): string {
		const run = d.tracker?.peek(id);
		if (!run) return sanitizeDisplayLabel(id, "run");
		const name = runDisplayLabel(run);
		// An alias is presentation, never a unique address. Disambiguate collisions without rerouting.
		const collision = d.tracker.list().some((other) => other.id !== id && runDisplayLabel(other) === name);
		return collision ? `${name} [${sanitizeDisplayLabel(id, "run")}]` : name;
	}
	/** An id the tracker holds nothing for: teach what exists (and why a stale id dead-ends) instead of
	 *  letting steer/stop fall through to a false "already finished" or "no live steer handle". */
	function missingRun(action: "result" | "steer" | "stop", to: string, display: string | undefined, snapshot: object) {
		return { content: [{ type: "text" as const, text: d.missingRunMessage(to, display) }], details: failureDetails({ action, ok: false, ...snapshot }), isError: true };
	}
	/** `stop { to: "all" }`: request cancellation of every running run, each with the per-run semantics of a
	 *  single stop — except that a run already stopping is reported, never force-cleared, in bulk. */
	function stopAllRuns() {
		const snapshot = { runId: "all", target: "all" };
		const requested: AsyncRun[] = [];
		const already: AsyncRun[] = [];
		const unreachable: AsyncRun[] = [];
		for (const run of d.tracker.running()) {
			const nodeId = `async:${run.id}`;
			if (d.stopRequested.has(nodeId)) already.push(run);
			else (d.stopAgent(nodeId) ? requested : unreachable).push(run);
		}
		const noHandle = unreachable.length > 0 ? `No live stop handle: ${describeRuns(unreachable)}.` : "";
		if (requested.length === 0 && already.length === 0) {
			return { content: [{ type: "text" as const, text: noHandle || "intercom stop: no running runs to stop." }], details: failureDetails({ action: "stop", ok: false, ...snapshot }), isError: true };
		}
		if (requested.length > 0) d.pollGuard?.reset();
		const parts = [
			...(requested.length > 0 ? [`Cancellation requested for ${requested.length} run${requested.length === 1 ? "" : "s"}: ${describeRuns(requested)}. Stopped reports arrive as completion follow-ups; partial output is kept; changes already made are not undone.`] : []),
			...(already.length > 0 ? [`Already stopping: ${describeRuns(already)}.${requested.length === 0 ? " Repeat stop { to: <run id> } on one that stays running to force-clear it." : ""}`] : []),
			...(noHandle ? [noHandle] : []),
		];
		return { content: [{ type: "text" as const, text: parts.join(" ") }], details: { action: "stop", ok: true, ...snapshot }, isError: false };
	}
	/**
	 * An unchanged repeat of a status check learns nothing and holds the turn the idle-gated completion
	 * wake needs: refuse it, and on the second repeat end the turn. The signature is every shown run's
	 * state (status, queued, waiting, stalled), so anything newly informative passes.
	 */
	function pollRefusal(callId: string, action: "peek" | "result", scope: string, runs: readonly AsyncRun[], waiting: ReadonlySet<string> | undefined, snapshot: object) {
		const running = runs.filter((r) => r.status === "running");
		// The guard protects the supervisor's turn. A flow's script holds none, and its checks must not
		// count against the supervisor's own.
		if (!d.pollGuard || running.length === 0 || flowOf(callId)) return undefined;
		const now = Date.now();
		const sig = runs.map((r) => [r.id, r.status, r.queued === true, waiting?.has(r.id) === true, isAsyncRunStalled(r, now, d.STALL_FLAG_MS)].join("|")).sort().join(",");
		const verdict = d.pollGuard.check(scope, sig);
		if (verdict === "ok") return undefined;
		const text = `intercom ${action}: no run settled, started, queued, began waiting or stalled since your last ${action} (${running.map((r) => r.id).join(", ")} still running). Checking again blocks your own completion follow-ups and the operator's steering — end your turn; a finished run or batch wakes you. Use steer or stop only to intervene.`;
		return {
			content: [{ type: "text" as const, text }],
			details: failureDetails({ action, ok: false, ...snapshot }),
			isError: true,
			...(verdict === "terminate" ? { terminate: true } : {}),
		};
	}
	// ── intercom tool (supervisor side of the comm plane: read/answer children) ───
	const IntercomToolParams = Type.Object({
		action: Type.Union(
			[
				Type.Literal("peek"),
				Type.Literal("result"),
				Type.Literal("results"),
				Type.Literal("conversations"),
				Type.Literal("forget"),
				Type.Literal("steer"),
				Type.Literal("stop"),
				Type.Literal("list"),
				Type.Literal("inbox"),
				Type.Literal("message"),
				Type.Literal("reply"),
				Type.Literal("send"),
			],
			{
				description:
					"peek = status of async sub-agents · results = bounded archive summaries (cursor/limit) · result = page a settled live result by run id or a saved report by ref · steer = soft redirect by run id (it may ignore it) · stop = request engine cancellation by run id · message = retrieve one drained bus message by message id · list/inbox/reply/send = bus messages",
			},
		),
		to: Type.Optional(Type.String({ maxLength: MAX_INTERCOM_REF_CHARS, description: "result/steer/stop/peek: exact async run id (e.g. 'run-1'); display aliases are labels, not routes · stop: \"all\" cancels every running run · send: exact child bus handle returned by `list`" })),
		ref: Type.Optional(Type.String({ maxLength: 43, description: "result: opaque result:<UUID> archive reference; never a run id. Mutually exclusive with to." })),
		offset: Type.Optional(Type.Integer({ minimum: 0, description: "result: zero-based stored-body UTF-16 offset (default 0); displayed page ranges are zero-based and half-open [start,end); use nextOffset, never split a surrogate pair." })),
		limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 16000, description: "result: 2..16000 UTF-16 units (default 8000). results: 1..50 summaries (default 20)." })),
		cursor: Type.Optional(Type.Integer({ minimum: 0, description: "results: nextCursor from the prior bounded summary page; omit for the first page." })),
		collect: Type.Optional(Type.Boolean({ description: "result with live to only: true acknowledges the whole report and suppresses its pending completion. Paging alone does not collect." })),
		messageId: Type.Optional(Type.String({ maxLength: MAX_INTERCOM_REF_CHARS, description: "message: the drained bus message id shown by `inbox`" })),
		askId: Type.Optional(Type.String({ maxLength: MAX_INTERCOM_REF_CHARS, description: "reply: the message id of the child's pending question" })),
		message: Type.Optional(Type.String({ maxLength: MAX_INTERCOM_MESSAGE_CHARS, description: "steer/reply/send: the text to deliver" })),
	});
	pi.registerTool({
		name: "intercom",
		label: "intercom",
		description: [
			"Steer, stop and inspect your background sub-agents; a finished run or batch wakes you with a completion follow-up.",
			"Never `peek` healthy children; use it only for status you need. `result { to: runId }` pages a live settled payload by run id (8000 units default, 16000 maximum).",
			"`results { cursor?, limit? }` lists saved terminal summaries across this session's branches (20 default, 50 maximum); pass nextCursor for the next page.",
			"`conversations` lists this branch's saved worker conversations and whether they can continue. Use delegate { resume: '<latest run id>', task: '<follow-up>' }. `forget { to: '<latest run id>' }` explicitly discards a saved worker conversation and its retained isolated worktree, including unapplied changes; archived reports remain. Never forget work you still need.",
			"`result { ref: 'result:<UUID>', offset?, limit? }` reads a saved report, including after reload, without collecting, billing, restarting a worker or waking the model. Memory-only references last only for this activation. Run ids route only the current runtime; never guess a historical run by id.",
			"Use nextOffset for more UTF-16 pages. Page ranges are zero-based, half-open [start,end) UTF-16 units. Only a whole live body returned in one read, or explicit live collect:true, suppresses a pending completion. Archive ref reads reject collect.",
			"`steer` sends a soft course-correction to one (by run id); in-process async runs can receive it mid-run,",
			"while child-engine (MCP/worktree) async runs receive it as a brokered follow-up. After remaining tools return, Pi can consume steering; arbitrary active tool work is not promised to stop immediately.",
			"For `steer`/`stop`/`peek` and live `result`, `to` is the exact run ID; a displayed run alias is presentation only. `send` needs the exact child bus handle returned by `list`.",
			"In-process children get `contact_supervisor` with coaching enabled, or `contact_peer` when the strategy has peer opt-in. Child-process `contact_supervisor` uses the broker whenever bus capability is allowed, independently of coaching; `contact_peer` still requires peer opt-in.",
			"`message` retrieves a drained bus message by its message id; `list`/`inbox`/`reply`/`send` work with the bus messages available to this persona.",
		].join(" "),
		parameters: IntercomToolParams,
		async execute(callId, params, _signal, _onUpdate, ctx) {
			d.lastCtx = ctx;
			if (params.action === "conversations") {
				const rows = d.conversations?.entries(ctx) ?? [];
				const text = rows.length ? rows.map((r) => `${r.id} · ${sanitizeDisplayLabel(r.label)} · ${r.available ? "ready to continue" : `unavailable: ${sanitizeDisplayLabel(r.reason ?? "unknown", "unknown", 180)}`}`).join("\n") : "No saved worker conversations on this branch.";
				return { content: [{ type: "text", text }], details: { action: "conversations", count: rows.length }, isError: false };
			}
			if (params.action === "forget") {
				const forgotten = params.to && d.conversations ? await d.conversations.forget(ctx, params.to) : undefined;
				const text = forgotten?.ok ? "Worker conversation and retained isolated workspace discarded. Archived reports remain." : forgotten?.error ?? "intercom forget requires the latest saved worker run id in to.";
				return { content: [{ type: "text", text }], details: { action: "forget", ok: forgotten?.ok === true }, isError: forgotten?.ok !== true };
			}
			// `to` comes from model-authored tool arguments. Use the exact value for routing, but never
			// interpolate it into trusted prose without reducing it to compact identifier metadata.
			const displayTarget = params.to === undefined ? undefined : sanitizeDisplayLabel(params.to, "run");
			const targetSnapshot = params.to === undefined || params.action === "send" ? {} : { runId: params.to, target: displayRunTarget(params.to) };
			// peek + result + steer + stop are supervisor→child controls over the async tracker /
			// steer handles — available to EVERY persona (no dependency on the coaching bus).
			if (params.action === "peek") {
				// No `to` → running legs PLUS any settled-but-not-yet-delivered ones (the settle→deliver
				// gap), so a peek right after a leg finishes shows its result instead of "No async runs".
				const runs = params.to
					? [d.tracker.peek(params.to)].filter((r): r is AsyncRun => !!r)
					: dedupeRunsById([...d.tracker.running(), ...d.completionNotifier.peekPending()]);
				const waiting = d.waitingRunIds?.();
				const refusal = pollRefusal(callId, "peek", params.to ?? "*", runs, waiting, targetSnapshot);
				if (refusal) return refusal;
				return { content: [{ type: "text", text: buildPeekDigest(runs, { now: Date.now(), stallMs: d.STALL_FLAG_MS, ...(waiting ? { waitingForSupervisor: waiting } : {}) }) }], details: { action: "peek", ok: true, ...targetSnapshot, ...buildRunLabelDetails(runs) }, isError: false };
			}
			if (params.action === "results" || (params.action === "result" && params.ref !== undefined)) {
				const invalid = params.to !== undefined || params.collect !== undefined || (params.action === "results" && (params.ref !== undefined || params.offset !== undefined)) || (params.action === "result" && params.cursor !== undefined);
				if (invalid) return { content: [{ type: "text", text: "Archive reads accept ref/offset/limit; results accepts cursor/limit. to and collect are live-only." }], details: failureDetails({ action: params.action }), isError: true };
				const archive = d.archive(ctx);
				if (params.action === "results") {
					const page = archive.list({ ...(params.cursor !== undefined ? { cursor: params.cursor } : {}), ...(params.limit !== undefined ? { limit: params.limit } : {}) });
					const text = page.ok ? ["Saved terminal reports (not live workers):", ...page.results.map((r) => `${r.ref} · ${sanitizeDisplayLabel(r.label ?? r.agent)} · ${r.status} · ${r.storage}${r.truncated ? " · truncated" : ""}${r.verification ? ` · ${runtimeVerificationSummary(r.verification)}` : ""}`), ...(page.nextCursor !== undefined ? [`nextCursor: ${page.nextCursor}`] : []), ...(page.warnings.length ? [`Storage warnings: ${page.warnings.join(", ")}`] : [])].join("\n") : page.message;
					return { content: [{ type: "text", text }], details: { action: "results", ...page }, isError: !page.ok };
				}
				const page = archive.read({ ref: params.ref!, ...(params.offset !== undefined ? { offset: params.offset } : {}), ...(params.limit !== undefined ? { limit: params.limit } : {}) });
				if (!page.ok) {
					return { content: [{ type: "text", text: page.message }], details: { action: "result", ...page }, isError: true };
				}
				// Bounded-page rule: the fenced body is delivered once, in content; details stay
				// bounded metadata exactly like the live result path (no whole page hidden there).
				const { body: _pageBody, ...pageMeta } = page;
				return {
					content: [{ type: "text", text: `${page.summary.ref} · ${page.summary.status} · ${page.summary.storage}${page.summary.truncated ? " · saved body truncated" : ""}\n${projectResultPage(page, page.summary.error, page.summary.verification)}` }],
					details: { action: "result", ...pageMeta }, isError: false,
				};
			}
			if (params.action === "result") {
				if (!params.to || params.cursor !== undefined) {
					return { content: [{ type: "text", text: "intercom result needs { to: <run id> }." }], details: failureDetails({ action: "result", ok: false }), isError: true };
				}
				const run = d.tracker.peek(params.to);
				if (!run) return missingRun("result", params.to, displayTarget, targetSnapshot);
				if (run.status === "running") {
					const refusal = pollRefusal(callId, "result", `result:${params.to}`, [run], d.waitingRunIds?.(), targetSnapshot);
					if (refusal) return refusal;
					return {
						content: [{ type: "text", text: `${targetSnapshot.target} is still running; a finished run or batch wakes you with a completion follow-up. End your turn if nothing else remains.` }],
						details: failureDetails({ action: "result", ok: false, status: run.status, ...targetSnapshot }),
						isError: true,
					};
				}
				// Paging alone does not collect. Build the complete successful response before committing
				// either inbox consumption or completion suppression, so a formatter failure loses neither.
				const full = getFullRunOutput(run);
				const page = pageLiveResult(full, params.offset, params.limit);
				if (!page) return { content: [{ type: "text", text: "Invalid result offset/limit; use nextOffset and 2..16000 units." }], details: failureDetails({ action: "result", ...targetSnapshot }), isError: true };
				const collecting = params.collect === true || (page.offset === 0 && page.endOfStoredBody);
				const body = projectResultPage(page, run.error);
				const receipt = resultReceiptHint(run.resultReceipt);
				const displayRun = displayRunTarget(run.id);
				const modelUsed = observedRunModel(run);
				// The wall time this leg took: an explicit collection is one of the paths a completion reaches
				// the supervisor through, so it carries the same reading the passive completion report does.
				const took = runDurationLabel(run);
				// A flow's script made this call: its result is not the supervisor's. It is a read, not a
				// collection (the supervisor's completion and unread notes stay), and it bills nothing: the
				// flow's own result claims the run (see `BackgroundRuns.settle`).
				const flow = flowOf(callId);
				flow?.joined.push(run.id);
				// The follow-up suppressed by collection would have carried the premature-surrender note, so
				// a collected DONE report must carry it itself (a failed leg is already a failure report).
				// A script's read is data, never patched with a reminder for the model.
				const note = run.status === "done" && !flow ? d.scanForSurrender(full) : undefined;
				const billed = flow ? emptyUsage() : d.childUsage.accountMany([{ key: run.id, usage: run.result?.usage ?? emptyUsage() }]);
				d.publishPersonaCost();
				const response = {
					content: [{ type: "text" as const, text: `${run.id} (${displayRun}) · ${run.status}${took ? ` · ${took}` : ""}${modelUsed ? `\nObserved model: ${modelUsed}` : ""}\n${body}${receipt ? `\n${receipt}` : ""}${note ? `\n\n${note}` : ""}` }],
					details: { action: "result", ok: true, status: run.status, ...targetSnapshot, ...(modelUsed ? { modelUsed } : {}), page: { offset: page.offset, nextOffset: page.nextOffset, endOfStoredBody: page.endOfStoredBody }, ...(run.resultReceipt ? { resultReceipt: { ...run.resultReceipt } } : {}) },
					isError: false,
					...toolUsageField(billed),
				};
				if (collecting && !flow) {
					// Final non-ask notes share THIS tool response, not another wake. Bound only the notes:
					// capping page + notes together would silently corrupt the advertised result page.
					deliverPendingNotes(d.bus, d.SUPERVISOR, (unread) => {
						response.content[0]!.text += `\n\n${formatPendingNotes("[pi-persona]", unread)}`;
					});
					// All construction succeeded synchronously. Suppress the duplicate passive completion
					// and prioritize this read copy for eviction. The host owns persistence after return;
					// this is a tool-response hand-off, not an acknowledgement of durable host storage.
					d.completionNotifier.discard((pending) => pending.id === run.id);
					d.tracker.markCollected(run.id);
				}
				return response;
			}
			if (params.action === "steer") {
				if (!params.to || params.message === undefined) {
					return { content: [{ type: "text", text: "intercom steer needs { to: <run id>, message }." }], details: failureDetails({ action: "steer", ok: false }), isError: true };
				}
				const nodeId = `async:${params.to}`;
				const knownRun = d.tracker.peek(params.to);
				if (!knownRun) return missingRun("steer", params.to, displayTarget, targetSnapshot);
				if (knownRun.status !== "running") {
					return {
						content: [{ type: "text", text: `Cannot steer "${targetSnapshot.target}" — this run is already settled (${knownRun.status}). Use intercom result with to="${displayTarget}" to inspect its retained result.` }],
						details: failureDetails({ action: "steer", ok: false, status: knownRun.status, ...targetSnapshot }),
						isError: true,
					};
				}
				if (!d.steerRegistry.has(nodeId)) {
					return {
						content: [{ type: "text", text: `Cannot steer "${targetSnapshot.target}" — no live steer handle is available (the run may not have started yet, or its engine/broker does not expose steering).` }],
						details: failureDetails({ action: "steer", ok: false, ...targetSnapshot }),
						isError: true,
					};
				}
				// Routed through the guarded steerAgent so a just-finished/disposed handle can't throw.
				const steered = d.steerAgent(nodeId, params.message);
				// An intervention changes the child's state without moving any flag the guard compares.
				if (steered) d.pollGuard?.reset();
				return steered
					? { content: [{ type: "text", text: `Steering queued for ${targetSnapshot.target} (${displayTarget}).` }], details: { action: "steer", ok: true, ...targetSnapshot, message: params.message }, isError: false }
					: { content: [{ type: "text", text: `Could not steer "${targetSnapshot.target}" — it may have just finished, or the message was empty.` }], details: failureDetails({ action: "steer", ok: false, ...targetSnapshot }), isError: true };
			}
			if (params.action === "stop") {
				if (params.to === "all") return stopAllRuns();
				if (!params.to) {
					return { content: [{ type: "text", text: "intercom stop needs { to: <run id> }." }], details: failureDetails({ action: "stop", ok: false }), isError: true };
				}
				if (!d.tracker.peek(params.to)) return missingRun("stop", params.to, displayTarget, targetSnapshot);
				// Abort the real run signal. The child backend can kill its process tree; the
				// in-process backend requests host cancellation and settles its lifecycle separately.
				const nodeId = `async:${params.to}`;
				const repeated = d.stopRequested.has(nodeId);
				const stopped = d.stopAgent(nodeId);
				if (stopped) d.pollGuard?.reset();
				if (stopped && !repeated) {
					return { content: [{ type: "text", text: `Cancellation requested for ${targetSnapshot.target}; its stopped report arrives with the completion follow-up (its batch's, if it has one). Changes already made are not undone.` }], details: { action: "stop", ok: true, ...targetSnapshot }, isError: false };
				}
				// A repeated stop has just invoked the REAL cancel handle again. Only now force-clear
				// tracker state if engine settlement is still lagging; the handle remains registered
				// until onComplete so cancellation can never be replaced by UI-only bookkeeping.
				if (stopped && repeated && d.tracker.forceSettle(params.to, "force-stopped by supervisor after repeated engine cancellation")) {
					return {
						content: [{ type: "text", text: `Force-cleared ${targetSnapshot.target} after repeating the engine cancellation; it will no longer be tracked as running.` }],
						details: { action: "stop", ok: true, ...targetSnapshot },
						isError: false,
					};
				}
				return {
					content: [{ type: "text", text: `Cannot stop "${targetSnapshot.target}" — no such running run (it already finished).` }],
					details: failureDetails({ action: "stop", ok: false, ...targetSnapshot }),
					isError: true,
				};
			}

			// The message bus (coaching): list / inbox / message / reply / send.
			const out = runIntercom(params as IntercomParams, d.bus, d.SUPERVISOR);
			// An answered ask is settled on every surface it reached — never woken again, never
			// re-listed (the ask envelope is NOT drained by the peek path, which skips expectsReply).
			if (params.action === "reply" && out.details.ok && params.askId) {
				reconcileAnsweredAsk(params.askId, d.intercomNotifier, d.bus, d.SUPERVISOR);
			}
			// Child-authored inbox bodies are untrusted, exactly like the automatic drain and peek copies.
			// A retrieved body is child-authored even though it is no longer an inbox batch; keep the
			// same trust fence around it as inbox and automatic drain surfaces.
			let text = fenceIntercomToolOutcome(out, params.action, fenceUntrusted);
			if ((params.action === "list" || params.action === "inbox") && !d.controller.activePersona?.coaching) {
				text += `\n\n${coachingDisabledHint(d.controller.activePersona?.name)}`;
			}
			const messages = out.details.messages ?? (out.details.message ? [out.details.message] : []);
			const communication = messages.length ? buildCommunicationCardDetails("intercom", messages.map((message) => ({ from: message.fromLabel ?? message.from, text: message.text, id: message.id, kind: message.kind }))) : {};
			return { content: [{ type: "text", text }], details: out.details.ok ? { ...out.details, ...communication } : failureDetails(out.details), isError: !out.details.ok };
		},
		renderCall(args, theme, context) {
			const pending = renderPendingCall("intercom", theme, context);
			if (pending) return pending;
			const state = context?.state as IntercomRenderState | undefined;
			const action = compactInlineText(args.action ?? "?", { maxChars: 24 }) || "?";
			let target = "";
			const runTarget = typeof args.to === "string"
				? state?.target?.id === args.to ? state.target.label : action === "send" ? displayBusTarget(args.to) : displayRunTarget(args.to)
				: undefined;
			if (action === "peek") target = runTarget ?? "all";
			else if (action === "forget") target = typeof args.to === "string" ? sanitizeDisplayLabel(args.to, "run") : "?";
			else if (action === "result" && typeof args.ref === "string") target = compactInlineText(args.ref, { maxChars: 80 }) || "?";
			else if (["result", "steer", "stop"].includes(action)) target = runTarget ?? "?";
			else if (action === "send") target = runTarget ?? "?";
			else if (action === "message") target = compactInlineText(args.messageId ?? "?", { maxChars: 80 }) || "?";
			else if (action === "reply") {
				const savedTarget = state?.target;
				target = savedTarget && savedTarget.id === args.askId ? savedTarget.label : compactInlineText(args.askId ?? "?", { maxChars: 80 }) || "?";
			}
			const formatCall = (label: string) => `${theme.fg("toolTitle", theme.bold("intercom "))}${theme.fg("accent", action)}${label ? theme.fg("dim", ` ${compactInlineText(label, { maxChars: 80 })}`) : ""}`;
			const component = new Text(formatCall(target), 0, 0);
			if (state) { state.callText = component; state.formatCall = formatCall; }
			return component;
		},
		renderResult(result, { expanded }, theme, context) {
			const details = (result.details ?? {}) as {
				action?: string; ok?: boolean; runId?: string; busId?: string; askId?: string; target?: string; message?: string; sentMessage?: string; modelUsed?: string;
				results?: Array<{ truncated?: boolean }>;
				summary?: { ref?: string; storage?: string; storedChars?: number; truncated?: boolean; error?: string };
				offset?: number; nextCursor?: number; nextOffset?: number; warnings?: readonly string[];
			};
			const state = context?.state as IntercomRenderState | undefined;
			const action = details.action ?? context?.args?.action;
			const savedId = action === "reply" ? details.askId ?? context?.args?.askId : details.busId ?? details.runId ?? context?.args?.to;
			const legacyCompleted = !details.target && context !== undefined && context.isPartial !== true
				&& ["steer", "stop", "result", "peek", "send"].includes(action ?? "");
			if (state && typeof savedId === "string" && (details.target || legacyCompleted)) {
				// Old receipts have no display snapshot. A new session may reuse their run ID;
				// the current tracker cannot supply a historical alias for that unrelated execution.
				state.target = { id: savedId, label: details.target ? compactInlineText(details.target, { maxChars: 80 }) : sanitizeDisplayLabel(savedId, "run") };
				// Pi renders the call before the result. Update that same Text rather than causing a
				// recursive invalidation, so restored history uses its saved alias on its first frame.
				if (state.callText && state.formatCall) state.callText.setText(state.formatCall(state.target.label));
			}
			const first = result.content[0];
			const full = sanitizeTerminalText(first?.type === "text" ? first.text : "(no output)");
			const failed = (context?.isError ?? result.isError) || details.ok === false;
			const prefix = failed ? `${theme.fg("error", theme.bold("failed"))}\n` : "";
			const communication = parseCommunicationCardDetails(result.details);
			if (!failed && communication?.plane === "intercom" && communication.messages.length) {
				const overflow = communication.omitted || communication.truncated;
				if (expanded) return new Text(theme.fg("toolOutput", full), 0, 0);
				return {
					render(width: number) {
						const short = communicationPreview(communication, width);
						return new Text(`${theme.fg("toolOutput", short.text)}${short.truncated || overflow || short.text !== full ? `\n${theme.fg("dim", expandDetailHint(context))}` : ""}`, 0, 0).render(width);
					},
					invalidate() {},
				};
			}
			if (!failed && !expanded && action === "peek") {
				const project = statusPreview(full, parseRunLabelDetails(result.details));
				if (project) {
					const compact = project(100);
					return new Text(`${theme.fg("toolOutput", compact.text)}\n${theme.fg("dim", expandDetailHint(context))}`, 0, 0);
				}
			}
			if (!failed && (action === "steer" || action === "send" || action === "reply") && details.ok === true) {
				const replying = action === "reply";
				const steering = action === "steer";
				const target = compactInlineText(details.target ?? state?.target?.label ?? (legacyCompleted && typeof savedId === "string" ? sanitizeDisplayLabel(savedId, "run") : details.runId ? displayRunTarget(details.runId) : ""), { maxChars: 80 });
				const savedMessage = steering ? details.message : details.sentMessage;
				const message = typeof savedMessage === "string" ? savedMessage : context?.args?.message;
				const receipt = replying ? `Replied${target ? ` to ${target}` : ""}`
					: steering ? `Steering queued${target ? ` for ${target}` : ""}` : `Sent${target ? ` to ${target}` : ""}`;
				const askId = replying && typeof savedId === "string" ? sanitizeDisplayLabel(savedId, "ask") : undefined;
				if (expanded) {
					const diagnostics = [
						...(askId ? [`Ask: ${askId}`] : []),
						...(details.busId ? [`Bus handle: ${sanitizeDisplayLabel(details.busId, "peer")}`] : []),
						...(details.runId ? [`Run: ${sanitizeDisplayLabel(details.runId, "run")}`] : []),
					];
					const text = typeof message === "string" ? [`${receipt}.`, ...diagnostics, "", sanitizeTerminalText(message)].join("\n") : full;
					return new Text(theme.fg("toolOutput", text), 0, 0);
				}
				const title = compactInlineText(`${replying ? "reply sent" : steering ? "steering queued" : "message sent"}${target ? ` · ${target}` : ""}`, { maxChars: 100 });
				if (typeof message !== "string") return new Text(theme.fg("success", title), 0, 0);
				// The native call row already identifies the action and target of the outgoing message.
				return renderLiteralPreview(message, theme, context, {
					...(state?.callText ? {} : { heading: theme.fg("success", title) }),
					maxLines: 3,
					hasDetails: Boolean(askId || details.busId || details.runId),
				});
			}
			// Archive views are listings/diagnostics, never Markdown reports. A successful archive
			// read carries no runId (live results do) and a summary (its own receipt); the invalid
			// argument mix and failed reads fall through to the literal failure rendering below.
			const listing = details.action === "results" && details.ok === true && Array.isArray(details.results) ? details.results : undefined;
			const archivedPage = details.action === "result" && details.ok === true
				&& typeof details.summary === "object" && details.summary !== null && details.runId === undefined
				? details.summary
				: undefined;
			if (expanded) {
				// Archive pages/listings stay literal via the shared renderer — complete sanitized
				// content, no Markdown re-render of a quote-fenced page or a ref listing.
				if (!failed && (listing || archivedPage)) {
					return renderLiteralToolResult(result, { expanded }, theme, context);
				}
				// Explicit report/message actions only; missing/running diagnostics and control
				// receipts remain literal. Older history with no action is not guessed from prose.
				if (!failed && ["result", "message", "inbox"].includes(action ?? "")) {
					return createReportBody(full, theme, {}, context?.lastComponent);
				}
				const receipt = details.action === "send" && details.busId ? `${full}\nBus handle: ${sanitizeDisplayLabel(details.busId, "peer")}` : full;
				return new Text(`${prefix}${theme.fg("toolOutput", receipt)}`, 0, 0);
			}
			if (!failed && listing) {
				// Purpose line first (count + paging/truncation/storage honesty), then a bounded
				// listing preview; the payload's own header line is replaced by the purpose line.
				const truncated = listing.filter((entry) => entry?.truncated === true).length;
				const flags = [
					...(details.nextCursor !== undefined ? [`next page: cursor ${details.nextCursor}`] : []),
					...(truncated > 0 ? [`${truncated} truncated`] : []),
					...(details.warnings?.length ? [`warnings: ${details.warnings.join(", ")}`] : []),
				];
				const purpose = compactInlineText(`results · ${listing.length} retained${flags.length ? ` · ${flags.join(" · ")}` : ""}`, { maxChars: 100 });
				const preview = compactVisibleText(full.split("\n").slice(1).join("\n"), { maxLines: 3, maxLineChars: 100 });
				return new Text(`${theme.fg("success", purpose)}\n${theme.fg("toolOutput", preview.text)}${preview.truncated ? `\n${theme.fg("dim", expandDetailHint(context))}` : ""}`, 0, 0);
			}
			if (!failed && archivedPage) {
				// Page position reads against the STORED body (originals may be truncated); honesty
				// flags surface collapsed so a memory-only or truncated receipt is never mistaken
				// for a durable whole report without expanding.
				const start = details.offset ?? 0;
				const total = archivedPage.storedChars ?? 0;
				const end = details.nextOffset ?? total;
				const flags = [
					...(archivedPage.truncated ? ["truncated"] : []),
					...(archivedPage.storage === "memory-only" ? ["memory-only"] : []),
					...(details.warnings?.length ? [`warnings: ${details.warnings.join(", ")}`] : []),
				];
				const purpose = compactInlineText(`result · ${archivedPage.ref ?? "?"} · UTF-16 ${start}–${end}/${total}`, { maxChars: 100 });
				const flagLine = flags.length > 0 ? `\n${theme.fg("dim", compactInlineText(flags.join(" · "), { maxChars: 100 }))}` : "";
				// The payload's receipt header and paging diagnostic line are replaced by the purpose
				// line; the fence wrapper is dropped by the preview, leaving the page body quoted.
				const previewSource = start === end && !archivedPage.error ? "(empty page)" : full.split("\n").slice(2).join("\n");
				const preview = compactVisibleText(previewSource, { maxLines: 3, maxLineChars: 100 });
				return new Text(`${theme.fg("success", purpose)}${flagLine}\n${theme.fg("toolOutput", preview.text)}${preview.truncated ? `\n${theme.fg("dim", expandDetailHint(context))}` : ""}`, 0, 0);
			}
			const lines = full.split("\n");
			const hiddenModel = !failed && action === "result" && details.runId !== undefined && typeof details.modelUsed === "string" && lines[1] === `Observed model: ${details.modelUsed}`;
			if (hiddenModel) lines.splice(1, 1);
			const preview = compactVisibleText(lines.join("\n"), { maxLines: 4, maxLineChars: 100 });
			const hint = preview.truncated || hiddenModel ? `\n${theme.fg("dim", expandDetailHint(context))}` : "";
			return new Text(`${prefix}${theme.fg("toolOutput", preview.text)}${hint}`, 0, 0);
		},
	});
}
