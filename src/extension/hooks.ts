/**
 * Host lifecycle hooks: session, settlement, prompt composition, tool gate, mandatory orchestration.
 */
import { existsSync } from "node:fs";

import { isBashToolResult, isPowerShellToolResult, isWriteToolResult, type ExtensionAPI, type ExtensionContext, type ToolResultEvent } from "@earendil-works/pi-coding-agent";
import { compactLog } from "../core/progress.ts";

import type { PiPersonaConfig } from "../core/config.ts";
import { mutationNotice } from "../core/codemode-feedback.ts";
import { CodemodeSetup, HANDOFF_TOOL_NAMES, longWaitSeconds, type DelegationNudge, type PersistenceNudge, type PollGuard } from "../core/nudge.ts";
import type { SeedResult } from "../core/seed.ts";
import { highestIssuedRun, makeRunsEntry, restoreNotice, RUNS_ENTRY_CUSTOM_TYPE, workOpenAtCrash } from "../core/session-runs.ts";
import { parseNativePersonaDefault } from "../core/settings.ts";
import { withCurrentRunHistory } from "./run-history.ts";
import { nativeRunOrdinals } from "./run-ordinals.ts";
import { startConversationMaintenance } from "../conversations/maintenance.ts";
import { appendSupervisorPrompt, applySupervisorPrompt } from "../core/supervisor-prompt.ts";
import { buildSupervisorPrompt, type DelegationPromptSections } from "./supervisor-prompt.ts";
import { MANDATORY_HANDOFF_CUSTOM_TYPE, mandatoryHandoff, type MandatoryOutcome } from "./mandatory-handoff.ts";
import { readClockSnapshot } from "../io/clock.ts";
import { buildSessionAnchor } from "../core/time.ts";
import { drainUntil, type AsyncRun, type AsyncRunTracker, type IdleCoalescingNotifier, type PeekWatcher } from "../engine/async.ts";
import { settleLegGuard } from "../engine/inproc.ts";
import { drainEngineRuns } from "./engine.ts";
import { constrainedTurnAllows } from "../exocom/gate.ts";
import type { LedgerClaim } from "../exocom/ledger.ts";
import type { DisplayPeer } from "../exocom/plane.ts";
import { peerClaimFor, WRITE_TOOLS, writeWarningKey, writeWarningReason, writeWarningToastReason } from "../exocom/write-guard.ts";
import { inRunningFlow, issuedByFlow } from "../flow/scope.ts";
import { canonicalExocomTelemetryTargets } from "../telemetry/exocom-targets.ts";
import { piPersonaToolErrorPatch } from "../tools/shared.ts";
import { sendPersonaFollowUp } from "../io/follow-up.ts";
import type { PendingAsk } from "../tools/intercom.ts";
import type { TimerEntry } from "../core/timer.ts";
import type { MonitorSession } from "../monitor/session.ts";
import { resolveStrategyName } from "../persona/orchestrate.ts";
import type { PersonaController, PersonaHost } from "../persona/controller.ts";
import type { OrchestrationGrammar, Persona } from "../persona/persona.ts";
import type { PersonaConfigStore } from "../persona/config-store.ts";
import { TELEMETRY_EVENT_NAME } from "../telemetry/contract.ts";
import { TelemetryProducer, TelemetryWriterBusy, type TelemetryAgentInput } from "../telemetry/producer.ts";
import { isNonAgentNode, type AgentTree, type AgentNode } from "../ui/agent-tree.ts";
import type { ActivityIngress } from "./companion.ts";
import type { MemoryOwnerControl } from "../engine/memory-owner.ts";
import { compactInlineText, compactNameList, toastCause } from "../ui/presentation.ts";
import { DEFERRED_INPUT_CUSTOM_TYPE, programWakeIds } from "../ui/session-cards.ts";
import type { FailureKind } from "../orchestration/types.ts";
import type { ExocomInstall } from "../exocom/install.ts";
import type { SessionIdentity } from "./identity.ts";
import type { installTarget } from "./target.ts";
import { pendingHandoff } from "./handoff-window.ts";
import { handoffSelection } from "./handoff.ts";
import type { SessionResults } from "./results.ts";
import type { ResultReceipt } from "../results/retrieval.ts";

/** How long session shutdown waits, in total, for its workers to stop: above the child engine's
 *  kill grace (5000 ms) plus its last-resort kill (5000 ms), and the in-process shutdown handshake. */
export const SHUTDOWN_DRAIN_MS = 12_000;

export interface HookHost {
	readonly target: ReturnType<typeof installTarget>;
	readonly companionActivities: ActivityIngress;
	readonly memoryOwner: MemoryOwnerControl;
	readonly identity: SessionIdentity;
	readonly results: SessionResults;
	config: PiPersonaConfig;
	controller: PersonaController;
	personaHost: PersonaHost;
	get lastCtx(): ExtensionContext | undefined;
	set lastCtx(value: ExtensionContext | undefined);
	get disposed(): boolean;
	set disposed(value: boolean);
	get orchestrating(): boolean;
	set orchestrating(value: boolean);
	get processingDeferredOrchestration(): boolean;
	set processingDeferredOrchestration(value: boolean);
	readonly MAX_DEFERRED_ORCHESTRATIONS: number;
	readonly deferredOrchestrations: Array<{ task: string; orchestration: OrchestrationGrammar }>;
	get telemetry(): TelemetryProducer | undefined;
	set telemetry(value: TelemetryProducer | undefined);
	readonly telemetryToolStartedAt: Map<string, { startedAt: number; name: string }>;
	readonly telemetryExocomPending: Map<string, Array<{ id: string; sessionId: string; target: string; size: number; replyTo?: string }>>;
	readonly telemetryIntercomPending: Map<string, { kind: string; to: string; size: number; replyTo?: string }>;
	readonly lastAgentProjection: Map<string, string>;
	readonly telemetryAskSenders: Map<string, string>;
	readonly agentTree: AgentTree;
	telemetryAgent(node: AgentNode): TelemetryAgentInput;
	delegationNudge: DelegationNudge;
	persistenceNudge: PersistenceNudge;
	/** Refuses an unchanged repeat of an intercom peek/result; absent when the nudge kill switch is off. */
	pollGuard: PollGuard | undefined;
	/** The async-run tracker: what is still running, and the run-id counter a restore continues. */
	tracker: Pick<AsyncRunTracker, "running" | "issued" | "continueFrom" | "useRunOrdinals" | "forceSettle" | "drain">;
	appendNudgeEntry(content: string): void;
	completionNotifier: IdleCoalescingNotifier<AsyncRun>;
	intercomNotifier: IdleCoalescingNotifier<PendingAsk>;
	timerNotifier: IdleCoalescingNotifier<TimerEntry>;
	timerScheduler: { cancelAll(): void; readonly size: number };
	monitors: MonitorSession;
	scripts: MonitorSession;
	peekWatcher: PeekWatcher;
	stopPeek(): void;
	stopRegistry: Map<string, () => void>;
	stopRequested: Set<string>;
	steerRegistry: Map<string, unknown>;
	broker: { close(): Promise<void> };
	/** The total shutdown wait; {@link SHUTDOWN_DRAIN_MS} when absent (tests inject a short one). */
	shutdownDrainMs?: number;
	toolAllowed(name: string, active?: readonly string[]): boolean;
	delegationSections(ctx: ExtensionContext, active: readonly string[]): DelegationPromptSections;
	checkDraft(content: string): string[];
	hasTargets(): boolean;
	get personas(): Persona[];
	reload(ctx: ExtensionContext): void;
	readConfigStore(): PersonaConfigStore;
	get personaConfigs(): PersonaConfigStore;
	set personaConfigs(value: PersonaConfigStore);
	readRememberedPersona(): string | undefined;
	readonly envDefaultPersona: string | undefined;
	runSeed(ctx: ExtensionContext, force: boolean): SeedResult;
	seedMarker(): string;
	personaDataDir(): string;
	reportSeedMigration(ctx: ExtensionContext, result: unknown): void;
	seedMigration: unknown;
	reportDataRootMigration(ctx: ExtensionContext): void;
	reportDefinitionCollisions(ctx: ExtensionContext): void;
	reportNativeToolDefaults(ctx: ExtensionContext): void;
	userAgentDir(): string;
	runStrategyVisible(ctx: ExtensionContext, orch: OrchestrationGrammar, task: string, label: string): Promise<{ output: string; ok: boolean; error?: string; failureKind?: FailureKind; resultReceipt?: ResultReceipt } | undefined>;
	personaGrammarError(err: unknown): string;
	intercomRecipient(input: Record<string, unknown>, askId: string | undefined): string;
	childUsage: { restore(entries: readonly unknown[]): void };
	publishPersonaCost: () => void;
}

/** A settled turn and a released compaction barrier unblock the same delivery queues. */
export function kickNotifications(h: HookHost, exocom: ExocomInstall): void {
	if (h.disposed) return;
	h.completionNotifier.kick();
	h.intercomNotifier.kick();
	h.timerNotifier.kick();
	h.monitors.kick();
	h.scripts.kick();
	exocom.notifier?.kick();
	exocom.waitNotifier?.kick();
}

/** Pi's CLI loads codemode as a builtin, SDK hosts can install its factory inline.
 * In only mode this is the model's sole route to exocom_answer. Every tool the
 * script invokes returns through the call gate with its own name and arguments. */
function isCodemodeRunner(pi: ExtensionAPI, name: string): boolean {
	if (name !== "codemode") return false;
	const tool = pi.getAllTools().find((candidate) => candidate.name === name);
	return tool?.exposure === "model-only" && (tool.sourceInfo.source === "builtin" || tool.sourceInfo.source === "inline");
}

/** Only shorten a native display tail with an existing recovery path. Do not read
 * the spill file, reveal the hidden prefix, or replay data removed by earlier hooks. */
function shellPreview(pi: ExtensionAPI, event: ToolResultEvent) {
	if (event.parentToolCallId || !(isBashToolResult(event) || isPowerShellToolResult(event))) return;
	const path = event.details?.fullOutputPath;
	const tail = event.details?.truncation;
	const [block] = event.content;
	if (!path || !tail?.truncated || !tail.content || event.content.length !== 1 || block?.type !== "text"
		|| !block.text.startsWith(tail.content + "\n\n[Showing ") || !block.text.includes("Full output: " + path, tail.content.length)
		|| pi.getAllTools().find(t => t.name === event.toolName)?.sourceInfo.source !== "builtin") return;
	const preview = compactLog(tail.content);
	if (preview === tail.content) return;
	return {
		content: [{ ...block, text: preview + block.text.slice(tail.content.length) }],
		...(event.structuredContent !== undefined ? { structuredContent: event.structuredContent } : {}),
	};
}

export function installHooks(pi: ExtensionAPI, h: HookHost, exocom: ExocomInstall): void {
	// Only parent ids are retained, never child output. Propagate through wrappers only when they
	// actually relay a surrender marker; the outer model-visible result owns the note and card.
	const pendingSurrenderRelays = new Set<string>();
	const rememberSurrenderRelay = (id: string): void => {
		if (pendingSurrenderRelays.size >= 256) {
			const oldest = pendingSurrenderRelays.values().next().value;
			if (oldest !== undefined) pendingSurrenderRelays.delete(oldest);
		}
		pendingSurrenderRelays.add(id);
	};
	// `delegate`/`council`/`flow` calls (all background launches) whose tool_call passed but whose result has
	// not landed. Pi prepares every call of a batch before any executes, so a same-batch launch + `sleep`
	// would otherwise see no running child yet. A launch that later fails validation counts until its result lands: accepted.
	const launching = new Set<string>();
	const setup = new CodemodeSetup();
	const clearInFlight = (): void => { pendingSurrenderRelays.clear(); launching.clear(); setup.clear(); };
	const { toolAllowed } = h;
	const hasDelegateTarget = (active?: readonly string[]): boolean => toolAllowed("delegate", active) && h.hasTargets();
	// ── restore honesty ───────────────────────────────────────────────────────
	// A reload/resume/`pi -c` ends this instance and with it every background run, armed timer and
	// monitor (memory only). Shutdown records what dies and the run-id counter in a session entry
	// (core/session-runs.ts); the next start tells the restored supervisor once, passively, and
	// continues the ids so they never repeat within one history. Best effort: a failure on either
	// side degrades to the old behaviour, never to a broken shutdown or start.
	let restoredIssued = 0; // the counter this instance started from: unchanged ⇒ nothing new to record
	function recordLostWork(ctx: ExtensionContext): void {
		try {
			const sessionId = ctx.sessionManager.getSessionId();
			if (!sessionId) return;
			const lost = {
				runs: [...new Set([...h.tracker.running(), ...h.completionNotifier.peekPending()].map((run) => run.id))],
				timers: h.timerScheduler.size,
				monitors: h.monitors.list().length,
				scripts: h.scripts.list().length,
				notifications: h.timerNotifier.peekPending().length + h.monitors.pendingCount() + h.scripts.pendingCount(),
			};
			if (lost.runs.length === 0 && lost.timers === 0 && lost.monitors === 0 && lost.scripts === 0 && lost.notifications === 0 && h.tracker.issued <= restoredIssued) return;
			withCurrentRunHistory(ctx.sessionManager, (stored) => {
				if (stored) {
					lost.runs.unshift(...stored.lost.runs);
					lost.timers += stored.lost.timers;
					lost.monitors += stored.lost.monitors;
					lost.scripts += stored.lost.scripts;
					lost.notifications += stored.lost.notifications;
				}
				pi.appendEntry(RUNS_ENTRY_CUSTOM_TYPE, makeRunsEntry(sessionId, Math.max(h.tracker.issued, stored?.issued ?? 0), lost));
			});
		} catch { /* shutdown must complete */ }
	}
	function announceLostWork(ctx: ExtensionContext): void {
		try {
			const manager = ctx.sessionManager;
			const entries = manager.getEntries();
			// Before any launch: past every run id the FILE names (a fork or a crash leaves no entry for
			// this session id), then past this session's own shutdown entry (the normal resume path).
			h.tracker.continueFrom(highestIssuedRun(entries));
			restoredIssued = h.tracker.issued;
			withCurrentRunHistory(manager, (stored) => {
				if (!stored) return;
				h.tracker.continueFrom(stored.issued);
				restoredIssued = h.tracker.issued;
				const notice = restoreNotice(stored.lost);
				if (!notice) return;
				pi.sendMessage({ customType: "pi-persona", content: notice, display: true }, { deliverAs: "nextTurn" }); // passive: never starts a turn
				pi.appendEntry(RUNS_ENTRY_CUSTOM_TYPE, makeRunsEntry(stored.sessionId, stored.issued, { runs: [], timers: 0, monitors: 0, scripts: 0, notifications: 0 }));
			});
		} catch { /* the session start must complete */ }
	}

	/** A crash skipped `recordLostWork`; the unclosed telemetry says so, and the session file what was open. */
	function announceCrash(ctx: ExtensionContext): void {
		try {
			const manager = ctx.sessionManager;
			const entries = manager.getEntries();
			const notice = restoreNotice(workOpenAtCrash(entries, programWakeIds(entries)), true);
			if (!notice) return;
			withCurrentRunHistory(manager, (stored) => {
				pi.sendMessage({ customType: "pi-persona", content: notice, display: true }, { deliverAs: "nextTurn" });
				// Acknowledged like any loss, without hiding one another window has just recorded.
				pi.appendEntry(RUNS_ENTRY_CUSTOM_TYPE, makeRunsEntry(manager.getSessionId(), Math.max(h.tracker.issued, stored?.issued ?? 0),
					stored?.lost ?? { runs: [], timers: 0, monitors: 0, scripts: 0, notifications: 0 }));
			});
		} catch { /* the session start must complete */ }
	}

	// ── lifecycle ─────────────────────────────────────────────────────────────
	pi.on("session_compact", () => h.delegationNudge.forgetHints());
	pi.on("session_tree", () => h.delegationNudge.forgetHints());
	let stopConversationMaintenance: ReturnType<typeof startConversationMaintenance> | undefined;
	let adviseSession: string | undefined;
	pi.on("session_start", async (_event, ctx) => {
		adviseSession = undefined;
		h.disposed = false;
		const memoryOwnerReady = h.memoryOwner.start(ctx.sessionManager);
		h.companionActivities.start(ctx);
		clearInFlight();
		h.lastCtx = ctx;
		h.results.activate(ctx);
		stopConversationMaintenance?.();
		stopConversationMaintenance = startConversationMaintenance(h.userAgentDir(), ctx.sessionManager);
		h.delegationNudge.reset(); // a fresh session starts with a clean by-hand run
		// Every start reason rebuilds from THIS session file (all branches, like Pi's footer): a new
		// session is empty, a resume/restart/fork shows what its own history records. Once per start,
		// never on a render path; an unreadable history degrades to zero, never to a failed start.
		let history: ReturnType<typeof ctx.sessionManager.getEntries> = [];
		try { history = ctx.sessionManager?.getEntries() ?? []; } catch { /* zero, not a broken start */ }
		h.childUsage.restore(history);
		h.publishPersonaCost();
		h.tracker.useRunOrdinals(nativeRunOrdinals(ctx.sessionManager?.getSessionFile(), ctx.sessionManager?.getSessionId() ?? ""));
		announceLostWork(ctx);
		// Opt-in only (PI_PERSONA_SEED=on): auto-install the bundled defaults once. Default is off —
		// a fresh install shows no h.personas until `/persona seed` or `/persona restore`.
		if (h.config.seed && !existsSync(h.seedMarker())) {
			try {
				const r = h.runSeed(ctx, false);
				if (ctx.hasUI && r.copied.length > 0 && !r.warnings?.length) {
					ctx.ui.notify(`pi-persona: seeded ${r.copied.length} default(s) to ${h.personaDataDir()} — edit them freely; /persona restore brings back the originals.`, "info");
				}
			} catch {
				// Auto-seeding is best-effort: a failure must not cost the user their session.
			}
		}
		h.reportSeedMigration(ctx, h.seedMigration);
		h.reportDataRootMigration(ctx); // the one-time storage-root move ran at activation; this is its voice
		h.reload(ctx);
		h.identity.start(ctx); // restore session identity before persona activation can join Exocom
		h.reportDefinitionCollisions(ctx);
		h.personaConfigs = h.readConfigStore();
		const flag = pi.getFlag("persona");
		const flagPersona = typeof flag === "string" ? flag.trim() : "";
		const envPersona = h.envDefaultPersona;
		// Pi has already applied trust and merged its own global and project settings.
		const nativePersona = flagPersona || envPersona ? undefined : parseNativePersonaDefault(pi.getSettings());
		if (nativePersona === null) {
			const message = "pi-persona: invalid Pi setting piPersona; expected only a nonblank defaultPersona string.";
			if (ctx.hasUI) ctx.ui.notify(message, "warning");
			else process.stderr.write(`${message}\n`);
		}
		const savedDefault = h.config.defaultPersona;
		const external = _event?.reason === "startup" && pendingHandoff(ctx.sessionManager.getSessionId());
		const local = _event?.reason === "new" && handoffSelection(history);
		if (local) {
			if (local.provider !== ctx.model?.provider || local.id !== ctx.model.id) await h.personaHost.setModel(local);
			if (h.disposed) return;
			if (local.provider === ctx.model?.provider && local.id === ctx.model.id) h.personaHost.setThinkingLevel(local.thinking);
		}
		const selected = local ? local.persona : external ? flagPersona : flagPersona || envPersona || nativePersona || savedDefault || h.readRememberedPersona();
		const target = selected ? h.personas.find((p) => p.name === selected) : undefined;
		if (target) {
			// A handoff keeps the selected model and effort instead of applying persona defaults.
			const { model: _model, thinking: _thinking, ...pinned } = target;
			await h.controller.activate(external || local ? pinned : target);
		} else {
			// A name that doesn't resolve leaves the session with NO persona at all, whichever source it
			// came from — and silence there reads as "it's active" while nothing is (downstream tooling
			// keyed on the remembered name, e.g. per-persona memory, then serves a persona that was never
			// activated). An EXPLICIT `--persona` is a direct instruction, so it stays an error; an env
			// pin or a stale remembered name is a warning. The marker itself is deliberately NOT cleared:
			// h.personas are discovered per-cwd, so a name that is missing here may be present in the
			// project the user came from. The model (`--model`) and effort (`--thinking`) are pi's own
			// flags — pi validates those.
			if (selected) {
				const names = compactNameList(h.personas.map((p) => p.name), 12) || "(none installed — run /persona seed)";
				const source = local ? "/handoff" : flagPersona ? "--persona" : envPersona ? "PI_PERSONA_DEFAULT" : nativePersona ? "Pi setting piPersona.defaultPersona" : savedDefault ? "global default persona" : "remembered persona";
				const name = compactInlineText(selected, { maxChars: 160 });
				const msg = `pi-persona: ${source} "${name}" is not an installed persona. Available: ${names}`;
				if (ctx.hasUI) ctx.ui.notify(msg, flagPersona ? "error" : "warning");
				else process.stderr.write(`${msg}\n`);
			}
			h.personaHost.setStatus(h.controller.activePersona?.label);
		}
		if (h.disposed) return;
		await exocom.reconcile(ctx, _event?.reason === "reload"); // only the admitted plane can restore its inbox
		if (h.disposed) return;
		await h.telemetry?.stop("session-replaced");
		if (h.disposed) return;
		h.telemetry = undefined;
		const sessionId = ctx.sessionManager.getSessionId();
		if (sessionId) {
			try {
				h.telemetry = new TelemetryProducer({
					agentDir: h.userAgentDir(),
					cwd: ctx.cwd,
					sessionId,
					emit: (event) => pi.events.emit(TELEMETRY_EVENT_NAME, event),
					heartbeat: () => exocom.currentTelemetryInstance(h.lastCtx ?? ctx),
					onError: (error: unknown) => {
						// Retention and writer failures must be observable during normal operation too.
						// A broken UI/logger must never turn best-effort telemetry into a session failure.
						try {
							const message = `pi-persona: telemetry: ${compactInlineText(error instanceof Error ? error.message : String(error), { maxChars: 400 })}`;
							const current = h.lastCtx ?? ctx;
							if (current.hasUI) current.ui.notify(message, "warning");
							else process.stderr.write(`${message}\n`);
						} catch { /* diagnostics are non-fatal */ }
					},
				});
				h.telemetry.start(exocom.currentTelemetryInstance(ctx));
				if (h.telemetry.crashedAt !== undefined) announceCrash(ctx);
			} catch (error) {
				h.telemetry = undefined;
				const duplicateWriter = error instanceof TelemetryWriterBusy;
				// Exocom already showed the fork/reload remedy for this same duplicate window.
				if (!duplicateWriter || !exocom.endpointBusy) {
					const message = duplicateWriter
						? "pi-persona: another Pi is publishing telemetry for this session. Use /fork for a separate stream, or /reload after closing the other Pi."
						: "pi-persona: telemetry unavailable (safe session admission failed)";
					try {
						if (ctx.hasUI) ctx.ui.notify(message, "warning");
						else process.stderr.write(`${message}\n`);
					} catch { /* admission diagnostics are non-fatal too */ }
				}
			}
			if (h.telemetry) {
				// Re-seeded with the replay, so the dedupe below always mirrors what THIS producer last
				// published — a session start that follows no teardown carries no stale projection.
				h.lastAgentProjection.clear();
				for (const node of h.agentTree.snapshot()) {
					if (isNonAgentNode(node)) continue; // local activity/wake rows are not agent telemetry
					h.lastAgentProjection.set(node.id, JSON.stringify(h.telemetryAgent(node)));
					h.telemetry.publishAgentAdded(h.telemetryAgent(node));
				}
				exocom.publishTelemetryPeers();
			}
		}
		memoryOwnerReady();
		if (_event?.reason === "startup" && ctx.mode === "tui" && ctx.hasUI) adviseSession = ctx.sessionManager.getSessionId();
	});

	// Runs after all session_start handlers, including MCP's activation of codemode.
	pi.on("resources_discover", (event, ctx) => {
		if (!adviseSession || event.reason !== "startup" || h.disposed || adviseSession !== ctx.sessionManager.getSessionId()) return;
		adviseSession = undefined;
		h.reportNativeToolDefaults(ctx);
	});

	pi.on("session_shutdown", async (event, ctx) => {
		const maintenance = stopConversationMaintenance?.();
		stopConversationMaintenance = undefined;
		h.memoryOwner.stop();
		h.companionActivities.stop(false); // revoke now; the single tree.clear below owns the final repaint
		clearInFlight();
		h.lastCtx = ctx;
		recordLostWork(ctx); // before the notifiers/timers/runs below are torn down
		h.disposed = true; // gate any late async-run onComplete from touching the next session's instance
		if (event?.reason === "reload") h.controller.restoreTools();
		h.deferredOrchestrations.length = 0;
		h.stopPeek(); // h.reload-hygiene: never leak the idle-peek timer across sessions
		h.peekWatcher.reset(); // …nor a stale "already surfaced this leg as stuck" set into the next session
		h.completionNotifier.cancel(); // …nor the coalesced-delivery flush timers
		h.intercomNotifier.cancel();
		exocom.waitNotifier?.cancel();
		h.timerScheduler.cancelAll(); // …nor any armed alarms (never wake the next session)
		h.timerNotifier.cancel();
		h.monitors.cancelAll();
		h.scripts.cancelAll();
		// This instance is being torn down (a reload/new/resume rebinds a fresh one); abort in-flight
		// sub-agents and reset control state so nothing is left orphaned or rendered stale.
		for (const abort of [...h.stopRegistry.values()]) {
			try {
				abort();
			} catch {
				/* ignore */
			}
		}
		// A reload stops everything: the next activation, and the companions loaded with it, read the
		// process environment at factory time. ONE deadline bounds every wait: tracked runs settling
		// with their own result (stopped status, worktree recovery, archive receipt), every engine run
		// including the untracked /orchestrate and mandated roots, and the in-process leg-guard
		// holds this extension-factory instance's cancelled session factories may still keep, forced at
		// the deadline. Aborted transcript maintenance gets the same deadline, not another wait.
		const deadline = Date.now() + (h.shutdownDrainMs ?? SHUTDOWN_DRAIN_MS);
		await Promise.all([h.tracker.drain(deadline), drainEngineRuns(h.controller, deadline), maintenance && drainUntil(maintenance, deadline)]);
		await settleLegGuard(h.controller, deadline);
		h.results.dispose(); // revoke frozen owners before forced settlement can archive a run
		// Closing this activation must settle its tracker entries before another activation can
		// accept notifications. A late engine result is then discarded by the tracker itself.
		for (const run of h.tracker.running()) h.tracker.forceSettle(run.id, "session ended");
		h.stopRegistry.clear();
		h.stopRequested.clear();
		h.steerRegistry.clear();
		h.agentTree.clear();
		h.personaHost.setStatus(undefined);
		// Queued, not called bare: a shutdown that lands while session_start's own start is still
		// pending would otherwise see `exocom.plane` unset, no-op, and let that start bind a socket
		// and register an entry for a session that no longer exists. Idempotent either way — off
		// (or never started) ⇒ a no-op.
		await exocom.queue(() => exocom.stop(event?.reason === "reload" ? ctx : undefined));
		// Broker teardown (spec B1/B5), after the drain so a dying child keeps its pipe until it exits.
		// Idempotent — a session that never built a broker-backed child engine never started a host.
		// `SupervisorBroker.close()` is itself best-effort (never blocks shutdown on a teardown error).
		await h.broker.close();
		await h.telemetry?.stop(event?.reason);
		h.telemetry = undefined;
		h.telemetryToolStartedAt.clear();
		h.telemetryExocomPending.clear();
		h.telemetryIntercomPending.clear();
		h.telemetryAskSenders.clear(); // …and no ask attribution leaks into the next session
		h.lastAgentProjection.clear();
	});

	// Native nested IDs can be reused across runs; no discovery attribution survives a turn.
	pi.on("turn_end", () => setup.clear());
	pi.on("agent_end", () => setup.clear());

	// Pi marks the session idle before emitting agent_settled. A deferred mandatory input owns this
	// idle window first; its replay starts the next run and the remaining FIFO entries follow one per
	// settlement. With no deferred input, flush ordinary wakes immediately.
	pi.on("agent_settled", async () => {
		clearInFlight();
		h.pollGuard?.reset(); // a settled turn ends any poll streak: the next peek is a fresh look
		if (h.lastCtx) h.telemetry?.publish("instance.updated", { ...exocom.currentTelemetryInstance(h.lastCtx), status: "idle" });
		// Pi's `prepareToolCall` returns {kind:"immediate"} when the abort signal is already set
		// after beforeToolCall — skipping afterToolCall, and so our tool_result hook. Those calls
		// would otherwise stay "running" until session_shutdown (press Esc mid-fan-out and every
		// call that had not yet started is orphaned). The turn boundary is where they end.
		for (const [callId, open] of h.telemetryToolStartedAt) {
			if (inRunningFlow(callId)) continue; // a background script's call outlives the turn: its own result closes it
			h.telemetry?.publish("tool.finished", {
				callId,
				agentId: "supervisor",
				name: open.name,
				status: "failed",
				durationMs: Math.max(0, Date.now() - open.startedAt),
			});
			h.telemetryToolStartedAt.delete(callId); // a late result for a drained call must not close it twice
		}
		// An exocom send orphaned on that same path left its recipients at "queued" forever. They are
		// reported failed, never delivered: the call never reached a result, so nothing observed a send.
		if (h.lastCtx) {
			const from = exocom.telemetrySessionId(h.lastCtx);
			for (const [callId, pending] of h.telemetryExocomPending) {
				if (inRunningFlow(callId)) continue;
				h.telemetryExocomPending.delete(callId);
				for (const message of pending) h.telemetry?.publish("message.sent", {
					id: message.id,
					channel: "exocom",
					// A session id, like every other exocom publish site — never an agentId literal in this slot.
					from,
					to: message.sessionId,
					kind: "message",
					status: "failed",
					expectsReply: false,
					size: message.size,
					...(message.replyTo ? { replyTo: message.replyTo } : {}),
				});
			}
		}
		for (const [callId, message] of h.telemetryIntercomPending) {
			if (inRunningFlow(callId)) continue;
			h.telemetryIntercomPending.delete(callId);
			h.telemetry?.publish(message.kind === "reply" ? "message.replied" : "message.sent", {
				id: callId,
				channel: "intercom",
				from: "supervisor",
				to: message.to,
				kind: message.kind,
				status: "failed",
				expectsReply: false,
				size: message.size,
				...(message.replyTo ? { replyTo: message.replyTo } : {}),
			});
		}
		if (await processNextDeferredOrchestration()) return;
		kickNotifications(h, exocom);
	});

	pi.on("before_agent_start", (event, ctx) => {
		h.lastCtx = ctx;
		h.telemetry?.publish("instance.updated", { ...exocom.currentTelemetryInstance(ctx), status: "active" });
		const now = Date.now();
		const active = pi.getActiveTools();
		const anchor = buildSessionAnchor(ctx.sessionManager.getHeader(), now);
		const prompt = buildSupervisorPrompt({
			persona: h.controller.activePersona,
			toolAllowed: (name) => toolAllowed(name, active),
			hasDelegateTarget: () => hasDelegateTarget(active),
			// Without the delegation brief there would be no explanation for the hidden council.
			councilBlocked: !h.hasTargets() && !toolAllowed("delegate", active) && toolAllowed("council", active),
			delegationSections: (ctx) => h.delegationSections(ctx, active),
			exocom,
		}, ctx, anchor?.section);
		// Pi's chained prompt options preserve sections added by later extensions, including codemode and
		// MCP. Unchanged sections add no transcript patch. Append to an earlier extension's forced prompt
		// as text because Pi treats it as opaque.
		const options = event.systemPromptOptions;
		const forced = options.forceSystemPrompt !== undefined;
		if (!forced) applySupervisorPrompt(options, prompt);
		const clock = readClockSnapshot(now, anchor?.age);
		return {
			...(forced ? { systemPrompt: appendSupervisorPrompt(event.systemPrompt, prompt) } : {}),
			...(clock ? { message: { customType: "pi-persona-clock", content: clock, display: false } } : {}),
		};
	});

	// Pi restarts a caller's nested ids at every turn boundary, so a background script can be handed an
	// id whose first call is still open. Telemetry keeps one id per call; a result closes the oldest
	// open call of its tool under that id.
	let reissuedCalls = 0;
	const openTelemetryCall = (id: string, name: string): string => {
		const callId = h.telemetryToolStartedAt.has(id) ? `${id}#${++reissuedCalls}` : id;
		h.telemetryToolStartedAt.set(callId, { startedAt: Date.now(), name });
		return callId;
	};
	const closeTelemetryCall = (id: string, name: string): { callId: string; startedAt: number } | undefined => {
		for (const [callId, open] of h.telemetryToolStartedAt) {
			if (open.name !== name || (callId !== id && !callId.startsWith(`${id}#`))) continue;
			h.telemetryToolStartedAt.delete(callId);
			return { callId, startedAt: open.startedAt };
		}
		return undefined;
	};

	pi.on("tool_call", (event, ctx) => {
		h.lastCtx = ctx;
		const callId = openTelemetryCall(event.toolCallId, event.toolName);
		h.telemetry?.publish("tool.started", {
			callId,
			agentId: "supervisor",
			name: event.toolName,
			status: "running",
		});
		const input = event.input && typeof event.input === "object" ? event.input as Record<string, unknown> : {};
		// A blocked call never reaches tool_result, so close its telemetry here.
		const reject = <R>(result: R): R => {
			h.telemetryToolStartedAt.delete(callId);
			h.telemetry?.publish("tool.finished", { callId, agentId: "supervisor", name: event.toolName, status: "failed" });
			return result;
		};
		const gate = h.controller.gate(event.toolName, event.input);
		if (gate) return reject(gate);
		if (exocom.ledgerFile) {
			let pending: ReturnType<ExocomInstall["pendingAsks"]>;
			try {
				pending = exocom.pendingAsks(ctx);
			} catch (error) {
				if (constrainedTurnAllows(event.toolName, input)) pending = [];
				else return reject({ block: true, reason: `exocom: ledger unavailable; mutation/delegation is fail-closed until storage recovers (${error instanceof Error ? error.message : String(error)})` });
			}
			// Only a previously admitted flow keeps working through an ask. In particular,
			// codemode's nested calls must pass the same checks as a direct model call.
			if (pending.length > 0 && !issuedByFlow(event.parentToolCallId)
				&& !constrainedTurnAllows(event.toolName, input) && !isCodemodeRunner(pi, event.toolName)) {
				const omitted = pending.length > 1 ? `; ${pending.length - 1} more pending` : "";
				return reject({
					block: true,
					reason: `exocom: pending ask(s) to this session — only exocom_name (identity metadata), exocom_answer, exocom_status, explicit collaboration read actions, read, grep, find, ls until you answer or decline (ok=false) (ask_id=${pending[0]!.ask_id}${omitted})`,
				});
			}
			if (WRITE_TOOLS.has(event.toolName) && typeof input.path === "string" && input.path.trim()) {
				// Advisory: a ledger read failure here must not block an otherwise-allowed write.
				let claim: LedgerClaim | undefined;
				try {
					claim = peerClaimFor(input.path, exocom.ledgerState().claims, exocom.sessionId, ctx.cwd);
				} catch {
					claim = undefined;
				}
				if (claim) {
					const key = writeWarningKey(claim, input.path);
					if (!exocom.writeWarnings.seen(key)) {
						exocom.writeWarnings.remember(key);
						const label = exocom.peerLabelFor(claim.from_session) ?? claim.from_name;
						const reason = writeWarningReason(input.path, claim, label);
						// The toast carries only the one-line head; the fenced peer-authored claim block stays
						// in the model's tool result below — a notification is a single line, not the fence.
						try { if (ctx.hasUI) ctx.ui.notify(writeWarningToastReason(input.path, claim, label), "warning"); } catch { /* cosmetic */ }
						return reject({ block: true, reason });
					}
				}
			}
		}
		// A long foreground sleep holds the turn that the idle-gated completion wake needs idle (and queues
		// the operator's steering). Interactive only: a headless leg runs inline, so the model is parked
		// in the delegate call and no wake is waiting on the turn.
		if (h.config.nudge && ctx.hasUI === true && !event.parentToolCallId && (event.toolName === "bash" || event.toolName === "powershell") && typeof input.command === "string") {
			const waitSeconds = longWaitSeconds(input.command);
			// A companion or a joining Flow owns its own children. Only the outer run can wake us.
			const running = h.tracker.running().filter(run => !run.delivery).map(run => run.id);
			if (waitSeconds !== undefined && running.length + launching.size > 0) {
				const instead = [toolAllowed("timer") && "a fixed clock time use timer arm", toolAllowed("monitor") && toolAllowed("bash") && "an external event use monitor"].filter(Boolean).join("; for ");
				return reject({
					block: true,
					reason: `A ${Math.round(waitSeconds)}s wait blocks the completion wake and operator steering of ${running.length > 0 ? `the running sub-agents (${running.join(", ")})` : "the sub-agents you are launching"}. A finished run or batch wakes you by itself - end your turn.${instead ? ` For ${instead} - never to wait for these children.` : ""}`,
				});
			}
		}
		if (event.toolName === "intercom") {
			const action = typeof input.action === "string" ? input.action : "message";
			if (action === "send" || action === "reply") {
				const text = typeof input.message === "string" ? input.message : "";
				const askId = typeof input.askId === "string" ? input.askId : undefined;
				h.telemetryIntercomPending.set(event.toolCallId, {
					kind: action,
					to: h.intercomRecipient(input, askId),
					size: Buffer.byteLength(text, "utf8"),
					...(askId ? { replyTo: askId } : {}),
				});
				h.telemetry?.publish(action === "reply" ? "message.replied" : "message.sent", {
					id: event.toolCallId,
					channel: "intercom",
					from: "supervisor",
					to: h.intercomRecipient(input, askId),
					kind: action,
					status: "queued",
					expectsReply: false,
					size: Buffer.byteLength(text, "utf8"),
					...(askId ? { replyTo: askId } : {}),
				});
			}
		}
		if (event.toolName === "exocom_send") {
			const text = typeof input.message === "string" ? input.message : "";
			const target = typeof input.target === "string" ? input.target : "";
			const replyTo = typeof input.in_reply_to === "string" && input.in_reply_to.length > 0 ? input.in_reply_to : undefined;
			let peers: DisplayPeer[] = [];
			try { peers = exocom.plane?.listPeers() ?? []; } catch { /* h.telemetry cannot break the tool */ }
			const sessions = canonicalExocomTelemetryTargets(peers, target);
			const size = Buffer.byteLength(text, "utf8");
			const pending = sessions.map((sessionId) => ({
				id: sessions.length === 1 ? event.toolCallId : `${event.toolCallId}:${sessionId}`,
				sessionId,
				target: target === "*" ? (peers.find((peer) => peer.session_id === sessionId)?.target ?? sessionId) : target,
				size,
				...(replyTo ? { replyTo } : {}),
			}));
			if (pending.length > 0) h.telemetryExocomPending.set(event.toolCallId, pending);
			for (const message of pending) h.telemetry?.publish("message.sent", {
				id: message.id,
				channel: "exocom",
				from: exocom.telemetrySessionId(ctx),
				to: message.sessionId,
				kind: "message",
				status: "queued",
				expectsReply: false,
				size: message.size,
				...(message.replyTo ? { replyTo: message.replyTo } : {}),
			});
		}
		if (event.toolName === "delegate" || event.toolName === "council" || event.toolName === "flow") launching.add(event.toolCallId);
		return undefined;
	});

	// Delegation nudge (h.config.nudge; delegating h.personas only): when the supervisor grinds a RUN of
	// hands-on commands by hand — a by-hand sweep with no hand-off — append a reminder to the
	// offending tool's result. It lands in RECENT context, on the very command that tripped it, where
	// a top-of-prompt persona directive has already lost its pull. Sub-agents run in their own
	// sessions, so this hook only ever sees the SUPERVISOR's own tools. A `delegate`/`council`/`flow`
	// result resets the run (a failed `flow` is self-describing and neither resets nor nudges).
	pi.on("tool_result", (event, ctx) => {
		h.lastCtx = ctx;
		const open = closeTelemetryCall(event.toolCallId, event.toolName);
		launching.delete(event.toolCallId);
		if (open !== undefined) {
			h.telemetry?.publish("tool.finished", {
				callId: open.callId,
				agentId: "supervisor",
				name: event.toolName,
				status: event.isError ? "failed" : "done",
				durationMs: Math.max(0, Date.now() - open.startedAt),
			});
		}
		const telemetryInput = event.input && typeof event.input === "object" ? event.input as Record<string, unknown> : {};
		if (event.toolName === "exocom_send") {
			const pending = h.telemetryExocomPending.get(event.toolCallId) ?? [];
			h.telemetryExocomPending.delete(event.toolCallId);
			const details = event.details && typeof event.details === "object" && !Array.isArray(event.details)
				? event.details as {
					target?: unknown;
					msg_id?: unknown;
					sent?: unknown;
					failed?: Array<{ target?: unknown }>;
					failedCount?: unknown;
					omittedFailures?: unknown;
				}
				: undefined;
			const receipts = Array.isArray(details?.sent)
				? details.sent.flatMap((receipt) => {
					if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) return [];
					const item = receipt as { target?: unknown; msg_id?: unknown };
					return typeof item.target === "string" && typeof item.msg_id === "string" && item.msg_id.length > 0
						? [{ target: item.target, msgId: item.msg_id }]
						: [];
				})
				: [];
			const sampledFailures = details?.failed ?? [];
			const failedTargets = new Set(sampledFailures.flatMap((failure) => typeof failure.target === "string" ? [failure.target] : []));
			// A broadcast samples its failures (`MAX_BROADCAST_DETAIL_ITEMS` in tools/exocom.ts) and
			// reports the rest as a count, so the sample alone CLEARS nobody: with more failures than
			// the sample holds, a recipient we cannot find in it is unknown, never delivered.
			const declaredFailures = typeof details?.failedCount === "number" ? details.failedCount : sampledFailures.length;
			const omittedFailures = Math.max(
				typeof details?.omittedFailures === "number" ? details.omittedFailures : 0,
				declaredFailures - sampledFailures.length,
			);
			for (const message of pending) {
				const matchingReceipts = !event.isError && details?.target === "*"
					? receipts.filter((receipt) => receipt.target === message.target)
					: [];
				const failed = event.isError || failedTargets.has(message.target);
				const wireId = failed ? undefined
					: details?.target === message.target && typeof details.msg_id === "string" && details.msg_id.length > 0
						? details.msg_id
						: matchingReceipts.length === 1 ? matchingReceipts[0]!.msgId : undefined;
				h.telemetry?.publish("message.sent", {
					id: message.id,
					channel: "exocom",
					from: exocom.telemetrySessionId(ctx),
					to: message.sessionId,
					kind: "message",
					// A matching successful ACK receipt settles this recipient even when the bounded
					// broadcast failure sample omitted failures for other peers. Without a receipt, an
					// incomplete failure sample cannot prove this particular row was delivered.
					status: failed ? "failed" : omittedFailures > 0 && wireId === undefined ? "unknown" : "delivered",
					expectsReply: false,
					size: message.size,
					...(message.replyTo ? { replyTo: message.replyTo } : {}),
					...(wireId ? { wireId } : {}),
				});
			}
		}
		if (event.toolName === "intercom") {
			const action = typeof telemetryInput.action === "string" ? telemetryInput.action : "";
			// The open entry is the right to publish a terminal: once the turn-boundary drain has closed
			// this call, a late result must not report it a second time.
			const pending = h.telemetryIntercomPending.get(event.toolCallId);
			h.telemetryIntercomPending.delete(event.toolCallId);
			if (pending && (action === "send" || action === "reply")) {
				const text = typeof telemetryInput.message === "string" ? telemetryInput.message : "";
				const askId = typeof telemetryInput.askId === "string" ? telemetryInput.askId : undefined;
				h.telemetry?.publish(action === "reply" ? "message.replied" : "message.sent", {
					id: event.toolCallId,
					channel: "intercom",
					from: "supervisor",
					// Ask settlement has already retired its sender lookup. The tool-start
					// snapshot owns the recipient for both queued and terminal telemetry.
					to: pending.to,
					kind: action,
					status: event.isError ? "failed" : action === "reply" ? "replied" : "delivered",
					expectsReply: false,
					size: Buffer.byteLength(text, "utf8"),
					...(askId ? { replyTo: askId } : {}),
				});
			}
		}
		const errorPatch = piPersonaToolErrorPatch(event.details);
		// This is an execution receipt, not a delegation reminder. Failed scripts
		// already carry Pi's call summary. Never change a nested caller's data.
		const parent = event.parentToolCallId;
		const issue = !parent && !event.isError && !errorPatch && event.toolName === "codemode"
			? mutationNotice(event.details) : undefined;
		const mutationIssue = issue && isCodemodeRunner(pi, event.toolName) ? issue : undefined;
		// Record direct observations before display folding, diagnostics and nudges.
		if (!parent) h.target.observe(event, !!mutationIssue);
		// Opt in by staging a complete definition. Inspect the submitted text only; never
		// read a tool-supplied path, modify a nested result or claim installation.
		let notice = mutationIssue;
		if (!parent && !event.isError && !errorPatch && isWriteToolResult(event) &&
			typeof event.input?.path === "string" && event.input.path.endsWith(".persona.md") && typeof event.input.content === "string") {
			const issues = h.checkDraft(event.input.content);
			notice = "[pi-persona] Draft check: " + (issues.length ? issues.join("; ") : "no issues found in submitted text against the loaded catalog.");
		}
		const receipt = notice
			? { content: [...event.content, { type: "text" as const, text: notice }] } : shellPreview(pi, event);
		if (!h.config.nudge || !h.controller.capabilities?.tools.has("delegate")) return receipt ?? errorPatch;
		const text = (receipt?.content ?? event.content).reduce((s, c) => (c.type === "text" ? s + c.text : s), "");
		const relayed = pendingSurrenderRelays.delete(event.toolCallId);
		const surrender = relayed ? h.persistenceNudge.scan(text) : h.persistenceNudge.observe(event.toolName, text);
		// A NESTED call (a codemode script's `ctx.executeTool`) is a real execution — the gate, the
		// telemetry above and the error patch all already ran — but its content is not a model-facing
		// tool result. The caller chooses what to print or discard; only that outer output is charged
		// to the context-burn run. Appending a note here would modify programmatic data and could
		// create an invisible reminder. `parentToolCallId` is the host's explicit marker; `<parent>/<n>`
		// id shape is never inferred from the id string.
		if (parent) {
			setup.record(parent, event.toolCallId, event.toolName, Boolean(event.isError || errorPatch));
			if (surrender) rememberSurrenderRelay(parent);
			// A hand-off that actually landed ends the run even when a script issued it, so the reset is
			// NOT dropped here. A FAILED one does not reset, and its repair note would be invisible:
			// the next model-visible result is what reports the streak.
			if (!errorPatch && event.isError !== true && HANDOFF_TOOL_NAMES.has(event.toolName)) h.delegationNudge.reset();
			return errorPatch;
		}
		const notes: string[] = [];
		// Grinding-by-hand reminder: a RUN of substantive hands-on commands on the supervisor's own
		// tools (delegate/council/flow reset the run). `size` classifies substantive vs glue + fat dump.
		const size = text.length;
		// Active supervision isn't a by-hand streak. Handoffs still reach observe for repair/reset.
		const skipRoutine = h.controller.activePersona?.delegation?.preferDirect || h.tracker.running().some(run => !run.delivery);
		const suppressSetupOnlyCodemode = !skipRoutine && !event.isError && !errorPatch && event.toolName === "codemode"
			&& setup.matches(event.toolCallId, event.details) && isCodemodeRunner(pi, event.toolName);
		const sweepNote = hasDelegateTarget() && !suppressSetupOnlyCodemode
			? h.delegationNudge.observe(event.toolName, size, !errorPatch && event.isError !== true, text, skipRoutine)
			: undefined;
		if (sweepNote) notes.push(sweepNote);
		// Premature-surrender reminder: a delegated leg that came back BLOCKED/UNKNOWN (delegate/council/flow
		// results only; because those reset the run the two never fire on one event).
		if (surrender) notes.push(surrender);
		if (notes.length === 0) return receipt ?? errorPatch;
		const joined = notes.join("\n\n");
		// Keep the semantic copy in the tool result for the model, and add a TUI-only durable card for
		// the operator. Built-in/custom tool renderers are free to hide `content` when collapsed (some
		// ignore it even when expanded), so the entry is the only cross-tool visibility guarantee.
		h.appendNudgeEntry(joined);
		return { ...errorPatch, ...receipt, content: [...(receipt?.content ?? event.content), { type: "text", text: joined }] };
	});

	// Mandatory orchestration: when the active persona declares a strategy/parallel/
	// pipeline mode, run it on the user's turn (the LLM cannot skip it) and
	// fold the result into the prompt. Opportunistic h.personas (no orchestration) take the
	// normal turn.
	function mandatoryFailure(label: string, output: string, error: string, failureKind: FailureKind, resultReceipt?: ResultReceipt): MandatoryOutcome {
		return { label, output, ok: false, error, failureKind, ...(resultReceipt ? { resultReceipt } : {}) };
	}

	/** Make a mandatory failure visible to the operator, beside the hidden hand-off. The cause may contain
	 * provider/model text, so compact it to one bounded operator-facing line. */
	function reportMandatoryFailure(ctx: ExtensionContext, outcome: MandatoryOutcome): void {
		const label = compactInlineText(outcome.label, { maxChars: 120 });
		const cause = toastCause(outcome.error ?? "unresolved result", 200);
		const kind = outcome.failureKind ? ` [${outcome.failureKind}]` : "";
		const message = `pi-persona: mandatory orchestration ${label} failed${kind}: ${cause}`;
		try {
			if (ctx.hasUI) ctx.ui.notify(message, "error");
			else process.stderr.write(`${message}\n`);
		} catch {
			// Diagnostics are best-effort; the fail-closed hand-off message remains authoritative.
		}
	}

	/** Hand an input-hook orchestration's outcome to the user's run, which Pi starts as soon as the hook
	 *  returns: a hidden message that joins that run's starting messages and stays in the conversation,
	 *  so later turns can still refer to it. A deferred replay carries its ruling in its own message. */
	function handOffMandatoryOutcome(ctx: ExtensionContext, outcome: MandatoryOutcome): void {
		if (!outcome.ok) reportMandatoryFailure(ctx, outcome);
		pi.sendMessage(
			{ customType: MANDATORY_HANDOFF_CUSTOM_TYPE, content: mandatoryHandoff(outcome), display: false },
			{ deliverAs: "nextTurn" },
		);
	}

	async function executeMandatoryOrchestration(
		ctx: ExtensionContext,
		orch: OrchestrationGrammar,
		task: string,
	): Promise<MandatoryOutcome> {
		const label = resolveStrategyName(orch) ?? "strategy";
		try {
			const result = await h.runStrategyVisible(ctx, orch, task, "strategy");
			if (!result) {
				const error = "the mandatory orchestration returned no result";
				return mandatoryFailure(label, `(${error})`, error, "contract");
			}
			if (!result.ok) {
				return mandatoryFailure(
					label,
					result.output || "(the orchestration returned no output)",
					result.error ?? "the mandatory orchestration did not complete successfully",
					result.failureKind ?? "agent", result.resultReceipt,
				);
			}
			return { label, output: result.output, ok: true, ...(result.resultReceipt ? { resultReceipt: result.resultReceipt } : {}) };
		} catch (err) {
			const error = `orchestration failed: ${err instanceof Error ? err.message : String(err)}`;
			return mandatoryFailure(label, error, error, "agent");
		}
	}

	function enqueueDeferredOrchestration(
		task: string,
		orchestration: OrchestrationGrammar,
		ctx: ExtensionContext,
	): { action: "handled" } {
		if (h.deferredOrchestrations.length >= h.MAX_DEFERRED_ORCHESTRATIONS) {
			ctx.ui.notify(
				`persona orchestration queue full (${h.MAX_DEFERRED_ORCHESTRATIONS}); input was not accepted — retry after the current run settles.`,
				"error",
			);
			return { action: "handled" };
		}
		h.deferredOrchestrations.push({ task, orchestration });
		ctx.ui.notify(`persona orchestration queued (${h.deferredOrchestrations.length}) — it will run after the current turn settles.`, "info");
		return { action: "handled" };
	}

	async function processNextDeferredOrchestration(): Promise<boolean> {
		if (h.disposed || h.processingDeferredOrchestration || h.deferredOrchestrations.length === 0 || !h.lastCtx) return false;
		const item = h.deferredOrchestrations.shift()!;
		h.processingDeferredOrchestration = true;
		h.orchestrating = true;
		try {
			const result = await executeMandatoryOrchestration(h.lastCtx, item.orchestration, item.task);
			if (h.disposed) return false;
			if (!result.ok) reportMandatoryFailure(h.lastCtx, result);
			// The replay carries its own ruling. This runs inside Pi's agent_settled emission, so Pi holds
			// a prompt typed meanwhile and starts it before the replay: a separate next-turn message would
			// join that prompt's run. Source is "extension", so the input hook will not orchestrate the
			// replay again.
			sendPersonaFollowUp(pi, `${item.task}\n\n${mandatoryHandoff(result)}`, DEFERRED_INPUT_CUSTOM_TYPE, { task: item.task });
			return true;
		} catch (err) {
			if (!h.disposed) {
				h.deferredOrchestrations.unshift(item);
				h.lastCtx.ui.notify(`could not replay deferred persona input: ${toastCause(err instanceof Error ? err.message : String(err))}`, "error");
			}
			return false;
		} finally {
			h.orchestrating = false;
			h.processingDeferredOrchestration = false;
		}
	}

	pi.on("input", async (event, ctx) => {
		h.lastCtx = ctx;
		const fromTarget = h.target.input(event, ctx);
		if (event.source === "extension" && !fromTarget) return undefined;
		h.pollGuard?.reset(); // a real operator message earns a fresh look
		const orch = h.controller.activePersona?.orchestration;
		const task = event.text?.trim();
		if (!orch || !task) return undefined;
		let strategyName: string | undefined;
		try {
			strategyName = resolveStrategyName(orch);
		} catch (err) {
			// Only the persona FILE can fix this; take the turn normally rather than tearing the
			// input hook down on every keystroke, but say so loudly — the mandatory orchestration
			// the user configured is silently not happening.
			ctx.ui.notify(h.personaGrammarError(err), "error");
			return undefined;
		}
		if (!strategyName) return undefined;
		const mainBusy = ctx.isIdle() !== true;
		// Steering belongs to the turn already in progress. Never start a competing mandatory
		// orchestration for it; Pi remains responsible for applying the steering message.
		if (mainBusy && event.streamingBehavior !== "followUp") return { action: "continue" };
		// Follow-up input must retain mandatory semantics without racing the live run. An input that
		// arrives while another orchestration is executing joins the same FIFO even if Pi is idle.
		if (mainBusy || h.orchestrating) return enqueueDeferredOrchestration(task, orch, ctx);
		h.orchestrating = true;
		try {
			const outcome = await executeMandatoryOrchestration(ctx, orch, task);
			if (!h.disposed) handOffMandatoryOutcome(ctx, outcome);
		} finally {
			h.orchestrating = false;
		}
		// Let the user's original prompt proceed; the ruling joins its run as a hidden message.
		return undefined;
	});
}
