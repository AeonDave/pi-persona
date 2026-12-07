/**
 * pi-persona — the single ExtensionFactory wiring every layer to Pi.
 *
 * Loads personas/agents/teams on session_start; applies a persona (prompt +
 * model/thinking/tools) and gates delegation via the PersonaController; registers
 * the `delegate` and `council` tools, the unified agent tree + navigable overlay
 * (`f9` / `/agents`), the `f8` persona cycle, and the `/persona`, `/doctor`,
 * `/orchestrate`, `/peek` commands. Orchestration runs through the Strategy SDK on
 * one of two engine backends: InProcessEngine (the runtime default — steerable,
 * shares the session) or ChildProcessEngine (the correctness baseline — worktree
 * isolation; see docs/ARCHITECTURE.md).
 */

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

import { CONFIG_DIR_NAME, type ExtensionAPI, type ExtensionCommandContext, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createProgramWakeIndex, registerSessionCards, type RunFailureEntry } from "./ui/session-cards.ts";

import type { AgentConfig } from "./agents/agent.ts";
import { installBridge, isBridgeMode } from "./bridge.ts";
import { resolveConfig } from "./core/config.ts";
import { resolvePersonaConfig } from "./core/settings.ts";
import { type ContractDef, DEFAULT_CONTRACT, installedContractNames } from "./core/contract.ts";
import { type DataRootMigrationResult, migrateLegacyDataRoot } from "./core/data-root.ts";
import {
	inspectLegacySeededSpines,
	migratePristineSeededDefaults,
	seedDefaults,
	type SeedMigrationOptions,
	type SeedMigrationResult,
	type SeedResult,
	type SpineLegacyIO,
	type SpineLegacyResult,
	type SpineLegacySelection,
} from "./core/seed.ts";
import { type BriefFlow, buildDelegationBrief } from "./core/brief.ts";
import { installSupervisorContinuity } from "./extension/supervisor-continuity.ts";
import { WorkerConversations, conversationFingerprint } from "./extension/conversations.ts";
import { canCallTool, canDelegateTo, canFanOut, type RunLimits } from "./core/capabilities.ts";
import { parseExocomCommand, resolveExocomUnavailable } from "./exocom/availability.ts";
import { isAllowed } from "./core/permissions.ts";
import { fenceUntrusted } from "./core/fence.ts";
import { sanitizeDisplayLabel } from "./core/display-label.ts";
import { DelegationNudge, orderByMention, PersistenceNudge, PollGuard, renderNudgeModels, renderNudgeRoster } from "./core/nudge.ts";
import { orderModelCandidates, recommendModels, shortlistModels } from "./core/model-catalog.ts";
import { summarizeFailure } from "./ui/failure-summary.ts";
import { modelCandidateDetails, modelCostTiers, type ModelCostMetadata } from "./core/model-tier.ts";
import { installedPiVersion, MIN_PI_VERSION, satisfiesFloor } from "./core/pi-compat.ts";
import { type EngineAdapterBroker } from "./engine/adapter.ts";
import { SupervisorBroker } from "./extension/broker-host.ts";
import { configuredModels, createBuildEngine, DEFAULT_ENGINE_FACTORIES, type EngineFactories } from "./extension/engine.ts";
import { installHooks, type HookHost } from "./extension/hooks.ts";
import { userAgentDir } from "./extension/agent-dir.ts";
import { openApprovedPlan, registerApprovedPlansCommand } from "./extension/approved-plans.ts";
import { reviewPlanCheckpoint } from "./extension/plan-checkpoint.ts";
import { activateNativeTools, resolveToolPreferences } from "./extension/native-tools.ts";
import { makeCodeOutlineTool } from "./tools/code-outline.ts";
import { makeShowImageTool } from "./tools/show-image.ts";
import { makeReadImageRenderer } from "./ui/read-image-preview.ts";
import { installIdleCompaction } from "./extension/idle-compaction.ts";
import { installActivityIngress, installCompanionPresence } from "./extension/companion.ts";
import { installCardFrameProvider } from "./extension/card-frame.ts";
import { installInspectorFrameProvider } from "./extension/inspector-frame.ts";
import { buildCommunicationCardDetails } from "./ui/communication-card.ts";
import { createCompletionInboxDelivery, deliverPendingNotes, formatPendingNotes } from "./extension/completion-delivery.ts";
import { buildRunLabelDetails, buildSettlementDetails } from "./ui/run-labels.ts";
import { installMemoryOwner } from "./extension/memory-owner.ts";
import { installMindWorker } from "./extension/mind-worker.ts";
import { inheritedMemoryPersona, MEMORY_PERSONA_ENV } from "./core/companion.ts";
import {
	canDeliverPersonaNotification,
	compactNameList,
	expandDetailHint,
	sanitizePeerField,
	sendPersonaFollowUp,
	toastCause,
	type PendingAsk,
} from "./extension/shared.ts";
export {
	boundExocomInboundBatch,
	canDeliverPersonaNotification,
	canonicalExocomTelemetryTargets,
	coachingDisabledHint,
	compactNameList,
	exocomInboundBatchSize,
	EXOCOM_INBOX_MAX,
	exocomInboundDisposition,
	expandDetailHint,
	failureDetails,
	fenceIntercomOutcome,
	formatCouncilCallLabel,
	formatExocomQueuedBatchToast,
	formatExocomQueuedToast,
	piPersonaToolErrorPatch,
	reconcileAnsweredAsk,
	sanitizeLabel,
	sanitizePeerField,
	sendPersonaFollowUp,
	shouldReportHeartbeatFailure,
	toastCause,
	type ExocomQueuedToast,
	type PendingAsk,
} from "./extension/shared.ts";
import { installExocom } from "./exocom/install.ts";
import { installIdentity } from "./extension/identity.ts";
import { registerPersonaSettings } from "./extension/persona-settings.ts";
import { openPersonaModelSettings } from "./extension/persona-model-settings.ts";
import { collectCompanionSettings } from "./extension/companion-settings.ts";
import { parseExocomArgv } from "./exocom/activation.ts";
import { formatLedgerStatus } from "./exocom/status.ts";
import { registerDelegateTool } from "./tools/delegate-tool.ts";
import { describeRuns, registerIntercomTool } from "./tools/intercom-tool.ts";
import { registerTimerTool } from "./tools/timer.ts";
import { registerMonitorTool } from "./tools/monitor.ts";
import { renderProcessLog } from "./monitor/log.ts";
import { registerScriptTool } from "./tools/script.ts";
import { MonitorArchive } from "./monitor/archive.ts";
import { createMonitorSession, type MonitorSession } from "./monitor/session.ts";
import { createScriptSession } from "./script/session.ts";
import { createProgramObserver } from "./extension/program-observer.ts";
import { pruneFoldState, resourceSummary } from "./ui/resource-groups.ts";
import { createBackgroundRuns, type TrackedRun } from "./tools/background-run.ts";
import { registerCouncilTool } from "./tools/council.ts";
import { registerFlowTool } from "./tools/flow.ts";
import { registerModelsTool } from "./tools/models.ts";
import { type AsyncRun, AsyncRunTracker, boundCompletionSurface, buildCheckIn, buildPeekDigest, buildRetentionOverflowNote, IdleCoalescingNotifier, PeekWatcher, renderCompletion, runDisplayName, STALL_FLAG_MS } from "./engine/async.ts";
import { emptyUsage, type ToolEvent } from "./engine/stream.ts";
import { defaultGitExec, gitDoctorLine } from "./engine/worktree.ts";
import { brokerEndpoint } from "./bus/broker/paths.ts";
import { InProcessBus } from "./bus/inproc.ts";
import { loadContracts, loadDefinitions, loadPresets, loadTeams, type LoadResult, type ScopedDir } from "./loader.ts";
import { type FlowSpec, flowRunHash, parseFlow, verifyFlowRefs } from "./orchestration/flow.ts";
import { claimFlowJournal, clearJournal, journalFileName, journalWriter, readJournal } from "./orchestration/flow-journal.ts";
import { flowParked, runFlow } from "./orchestration/flow-run.ts";
import { Semaphore } from "./orchestration/parallel.ts";
import { flowDisposition, type FlowOutcome } from "./orchestration/flow-run.ts";
import { type RosterMember, rosterNodeKeys, rosterSpec } from "./orchestration/roster.ts";
import { agentAttemptIdentity, type AgentAttemptIdentity } from "./orchestration/agent-attempt.ts";
import { snapshotStrategyModels, strategyLegMetadata, type StrategyLegMetadata, type StrategyModels } from "./ui/strategy-leg.ts";
import { modelEffortText } from "./ui/model-effort.ts";
import type { AgentProgress, AgentStatus, SteerFn } from "./orchestration/sdk.ts";
import { withResultRefs } from "./orchestration/sdk.ts";
import { knownParams, strategyNames, validateRequiredParams } from "./orchestration/strategy.ts";
import { compactMemberResult } from "./orchestration/render.ts";
import { settleAsyncTreeNode } from "./ui/async-settlement.ts";
import { sumUsage } from "./orchestration/reducers.ts";
import type { AgentResult, FailureKind } from "./orchestration/types.ts";
import { defaultChildThinking, resolveLegThinking } from "./core/leg-thinking.ts";
import { snapshotOrchestrationParticipants, type OrchestrationLaunchSnapshot } from "./ui/orchestration-launch.ts";
import { SessionResults, untrackedRootRunId } from "./extension/results.ts";
import { readArchivedBody, resultReceiptHint, type ResultReceipt } from "./results/retrieval.ts";
type SavedFlowOutcome = FlowOutcome & { resultReceipt?: ResultReceipt };
import { type ModelHandle, PersonaController, type PersonaHost } from "./persona/controller.ts";
import { resolveStrategyName, resolveOrchestrationMembers, runPersonaStrategy } from "./persona/orchestrate.ts";
import { createRunBudget } from "./orchestration/run-budget.ts";
import {
	collectModelParticipants,
	collectModelParticipantOccurrences,
	pendingParticipants,
	type ModelParticipant,
} from "./persona/model-participants.ts";
import { expandCouncilPreset, resolveCouncilInvocation, type OrchestrationGrammar, type Persona } from "./persona/persona.ts";
import { bundledSpinePath, bundledWorkerSpinePath, readSpineFile, resolveSpine, type SpineSources } from "./persona/spine.ts";
import { migratePersonaSettings, patchPersonaSettings, readPersonaSettings, type PersonaSettings } from "./persona/settings-store.ts";
import { type AgentKind as TelemetryAgentKind, type AgentStatus as TelemetryAgentStatus } from "./telemetry/contract.ts";
import { TelemetryProducer, type TelemetryAgentInput } from "./telemetry/producer.ts";
import {
	type PersonaConfigStore,
	personaModels,
	withPersonaModels,
} from "./persona/config-store.ts";
import { shortModel } from "./tools/delegate.ts";
import { formatIntercomDelivery, formatIntercomSender } from "./tools/intercom.ts";
import { renderTimerFire, TimerScheduler, type TimerEntry } from "./core/timer.ts";
import { AgentOverlay, type SavedWorkerRow } from "./ui/agent-overlay.ts";
import { registerAgentCommand, type AgentMessageTarget } from "./extension/agent-command.ts";
import { inspectorFrame } from "./ui/inspector-frame.ts";
import { windowOverlayOptions } from "./ui/window-chrome.ts";
import { type AddNodeInput, type AgentNode, type AgentNodePatch, type AgentTreeChange, AgentTree, type AgentNodeStatus, backgroundCounts, deriveWaitingNodeIds, formatBackgroundStatus, isQueuedMarker, isNonAgentNode, PERSONA_BACKGROUND_STATUS_KEY, progressPatch } from "./ui/agent-tree.ts";
import { WakeRows, type WakeRowChange } from "./ui/wake-rows.ts";
import { LiveClock } from "./ui/live-clock.ts";
import { filterModels, ModelPicker, orderModelRefs, type ModelPickerMetadata } from "./ui/model-picker.ts";
import { compactInlineText, gateReviewText } from "./ui/presentation.ts";
import { formatFlowPreview } from "./ui/flow-preview.ts";
import { compactWidget } from "./ui/compact-widget.ts";
import { ChildUsageLedger, formatPersonaCostStatus, formatUsage, PERSONA_COST_STATUS_KEY } from "./ui/usage.ts";

export const RUN_LIMITS: RunLimits = {
	// A generous anti-runaway backstop, not a council-size cap: a declared ensemble
	// (e.g. 9 members × several rounds) must fit; the token budget is the real cost guard.
	maxChildren: 64,
	maxConcurrency: 4,
	timeoutMs: 180_000, // IDLE window (resets on output) — kills a hung child, not a busy one
	budgetTokens: 1_000_000,
};

const BUNDLED_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = "persona";

/** Pin a spawned Pi to the same absolute profile used by the supervisor and in-process workers. */
function childPiSettingsEnv(): Record<string, string> {
	return { PI_CODING_AGENT_DIR: userAgentDir() };
}
function personaDataDir(): string {
	return join(userAgentDir(), DATA_DIR);
}

interface CommandResultEntry {
	label: string;
	content: string;
	ok: boolean;
	/** A flow that paused at a rejected checkpoint: not a failure, so it is titled "stopped". */
	stoppedAtGate?: string;
	failureKind?: FailureKind;
	error?: string;
}

interface NudgeEntry {
	content: string;
}

interface CheckInEntry extends ReturnType<typeof buildRunLabelDetails> {
	content: string;
	kind: "routine" | "stall" | "recovery";
}

/**
 * Keep the immediate operator-facing settlement feedback and the semantic completion delivery on one
 * path. A supervisor-requested abort is terminal, but it is not an execution error: the tracker
 * classifies it as `stopped`, so the UI reports it at info level while the completion still reaches
 * the supervisor exactly once through the normal notifier.
 */
export function announceAsyncRunSettlement(
	run: AsyncRun,
	notify: ((message: string, level: "info" | "error") => void) | undefined,
	enqueue: (run: AsyncRun) => void,
	presentFailure?: (run: AsyncRun) => void,
): void {
	const id = compactInlineText(run.id, { maxChars: 80 }) || "run";
	const agent = compactInlineText(run.label ?? run.agent, { maxChars: 80 }) || compactInlineText(run.agent, { maxChars: 80 }) || "agent";
	try {
		// done/stopped announce ONCE: the idle-gated follow-up card is the single completion
		// surface (the agent-tree row already settles immediately), so an extra toast here would
		// report the same event twice. A failure keeps its immediate operator surface — the durable
		// TUI card, or the sanitized error toast when no card can be presented — because it deserves
		// attention even while the supervisor stays busy.
		if (run.status === "failed") {
			const toast = () => notify?.(`async run ${id} (${agent}) failed: ${summarizeFailure(run.error ?? "(no detail)", run.agent)}`, "error");
			if (presentFailure) {
				try { presentFailure(run); }
				catch { toast(); }
			} else toast();
		}
	} catch {
		// Cosmetic notification only: a broken UI must never swallow the terminal report.
	}
	enqueue(run);
}

/** An operator-run `/flow` or `/orchestrate` result as the supervisor's NEXT turn sees it: one header
 *  line, then the output fenced as data (it is sub-agent text) and bounded like a completion. A final
 *  checkpoint's note is the operator's own text: it leads, outside the fence and ahead of the bound. */
export function renderOperatorResult(label: string, output: string, ok: boolean, stoppedAtGate?: string, operatorNotes?: string): string {
	const disposition = flowDisposition({ ok, stoppedAtGate });
	const state = disposition === "done" ? "finished" : disposition === "stopped" ? `stopped at checkpoint "${compactInlineText(stoppedAtGate ?? "", { maxChars: 64 })}"` : "failed";
	return boundCompletionSurface(
		`[pi-persona] The operator ran ${compactInlineText(label, { maxChars: 96 })} (${state})${operatorNotes ? ` and approved it with these instructions:\n\n${operatorNotes}\n\nIts output:` : "; its output:"}\n${fenceUntrusted(output)}`,
		"operator result truncated at 12000 characters; only the operator can see the rest (ask them to paste what you need)",
	);
}

/** Per-invocation tree root ids. Two concurrent runs of the SAME strategy or flow (two
 *  `/orchestrate`s, the `flow` tool racing `/flow`) would otherwise share one deterministic root:
 *  the first to finish clears the other's stop/steer handles and removes its live subtree, leaving
 *  invisible orphans the overlay can no longer stop. The suffix carries no `/`, so `clearStops`'s
 *  `id === root || id.startsWith(root + "/")` scoping still covers exactly one run's subtree. */
export function makeRootIdAllocator(): (prefix: string) => string {
	let seq = 0;
	return (prefix) => {
		seq += 1;
		return `${prefix}#${seq}`;
	};
}

/** Bound a burst of blocking child questions before it becomes an automatic supervisor turn. Each
 * item is already individually fenced; the line-safe completion bound preserves those quote lines. */
export function renderPendingAskBatch(asks: readonly PendingAsk[]): string {
	return boundCompletionSurface(
		asks.map((ask) => ask.text).join("\n\n"),
		"blocking-ask batch truncated; pending questions remain available through intercom inbox",
	);
}

/** The engine constructors `buildEngine` builds through. Indirected via one object so the deps
 *  each backend is actually handed are observable: the child engine can be watched through a fake
 *  `pi` binary, but the in-process one — the DEFAULT backend — creates a real session that needs a
 *  live model and provider, so its wiring would otherwise have no witness at all. */
export type { EngineFactories } from "./extension/engine.ts";

/** Activation-scoped overrides. Pi's `ExtensionFactory` is `(pi) => void`, so it never passes a
 *  second argument and this is absent in production; a caller that does supply it substitutes
 *  for that activation ALONE — nothing process-wide to restore, and nothing left behind for the
 *  next one if the caller dies mid-way. */
export interface PiPersonaOptions {
	engineFactories?: EngineFactories;
	/** Activation-local test seam for read-only legacy-spine inspection. */
	spineLegacyIO?: SpineLegacyIO;
	/** Activation-local test seam for exact seeded-default migrations. */
	seedMigration?: SeedMigrationOptions;
	/** Activation-local argv seam for Pi's boolean `--exocom=<code>` compatibility parser. */
	exocomArgv?: readonly string[];
	/** Activation-local test seam for the total `session_shutdown` wait (default `SHUTDOWN_DRAIN_MS`). */
	shutdownDrainMs?: number;
}

export default function piPersona(pi: ExtensionAPI, options: PiPersonaOptions = {}): void {
	// Loaded-extension capabilities must be discoverable even in a real delegated leg. This is a
	// local host contract, not settings/file inference; disabled supervisors explicitly deny use.
	const bridgeMode = isBridgeMode();
	const delegatedLeg = process.env.PI_PERSONA_LEG === "1";
	const delegatedOutlineGranted = process.env.PI_PERSONA_CODE_OUTLINE === "1";
	const role = bridgeMode || delegatedLeg ? "leg" : resolveConfig(process.env).disabled ? "disabled" : "supervisor";
	installCompanionPresence(pi, role);
	installCardFrameProvider(pi);
	installInspectorFrameProvider(pi);
	if (role === "leg") {
		const inherited = inheritedMemoryPersona(process.env[MEMORY_PERSONA_ENV]);
		if (inherited !== undefined) {
			const owner = installMemoryOwner(pi, () => inherited.persona);
			pi.on("session_start", (_event, ctx) => owner.start(ctx.sessionManager)());
			pi.on("session_shutdown", () => owner.stop());
		}
	}
	// Cross-process broker (v0.5, spec B3): a child spawned with `PI_PERSONA_BUS` set is a
	// broker-connected sub-agent, not a supervisor — load ONLY the bridge (comm-plane tools +
	// inbound follow-ups) and skip the entire persona/delegate/orchestration surface. Checked
	// after the lean companion responders and before the main disabled guard, so it cannot be shadowed by
	// the fork-bomb guard's `PI_PERSONA_DISABLE=1` short-circuit below, or by any other early
	// return. `PI_PERSONA_BUS` unset (the default, and every existing test) ⇒ this branch never
	// runs — zero behavior change.
	if (bridgeMode) {
		if (process.env.PI_PERSONA_CODE_OUTLINE === "1") pi.registerTool(makeCodeOutlineTool());
		pi.on("session_start", (_event, ctx) => installBridge(pi, ctx));
		return;
	}

	let config = resolveConfig(process.env);
	if (config.disabled) {
		// Fork-bomb guard: a real delegated leg gets only native OS/search tools;
		// a user-disabled supervisor (no dedicated leg marker) remains inert.
		if (delegatedLeg) {
			if (delegatedOutlineGranted) pi.registerTool(makeCodeOutlineTool());
			pi.on("session_start", () => activateNativeTools(pi));
		}
		return;
	}
	pi.on("session_start", () => activateNativeTools(pi));
	const results = new SessionResults(pi);
	const exocomArgs = parseExocomArgv(options.exocomArgv ?? process.argv);
	const branchWakeIds = createProgramWakeIndex();
	registerSessionCards(pi, {
		detailHint: expandDetailHint,
		getOutputPad: () => pi.getSettings().outputPad ?? 1,
		processLog: (record) => renderProcessLog(record, true),
		// One card per program event: its wake, queued or on this branch; otherwise its log entry.
		programWake: (id) => monitors?.wakePending(id) === true || scripts?.wakePending(id) === true
			|| branchWakeIds(lastCtx?.sessionManager).has(id),
		// Never hydrate an archive before its owning session is bound.
		programLog: (id) => lastCtx ? (id.startsWith("script-") ? scriptArchive : monitorArchive).result(id) : undefined,
	});
	const appendNudgeEntry = (content: string): void => {
		pi.appendEntry("pi-persona-nudge", { content } satisfies NudgeEntry);
	};
	const appendCheckInEntry = (content: string, kind: CheckInEntry["kind"], runs: readonly AsyncRun[]): void => {
		pi.appendEntry("pi-persona-status", { content, kind, ...buildRunLabelDetails(runs) } satisfies CheckInEntry);
	};
	const appendCommandResult = (
		label: string,
		content: string,
		ok: boolean,
		meta: { failureKind?: FailureKind; error?: string; stoppedAtGate?: string } = {},
	): void => {
		pi.appendEntry("pi-persona-result", {
			label,
			content,
			ok,
			...(meta.stoppedAtGate !== undefined ? { stoppedAtGate: meta.stoppedAtGate } : {}),
			...(meta.failureKind ? { failureKind: meta.failureKind } : {}),
			...(meta.error ? { error: meta.error } : {}),
		} satisfies CommandResultEntry);
	};
	/** An operator-run `/flow` or `/orchestrate` result: the card for the operator, and the same text for the
	 *  supervisor's NEXT turn — `nextTurn` is passive (it never starts one), so "now implement the plan" or
	 *  "apply the winning diff" finds the result in context instead of nothing. */
	const appendOperatorResult = (label: string, content: string, ok: boolean, meta: Parameters<typeof appendCommandResult>[3] = {}, operatorNotes?: string): void => {
		appendCommandResult(label, content, ok, meta);
		try {
			pi.sendMessage({ customType: "pi-persona", content: renderOperatorResult(label, content, ok, meta.stoppedAtGate, operatorNotes), display: false }, { deliverAs: "nextTurn" });
		} catch {
			/* the card above is the operator's copy; a host that cannot queue the hand-off must not fail the command */
		}
	};
	/** `/flow` and `/orchestrate` result card; `ok` stays honest, a rejected checkpoint is "stopped". */
	const appendFlowResult = (flow: string, outcome: SavedFlowOutcome): void =>
		appendOperatorResult(`flow ${flow}`, `${outcome.output || "(flow produced no output)"}${outcome.resultReceipt ? `\n\n${resultReceiptHint(outcome.resultReceipt)}` : ""}`, outcome.ok, {
			...(outcome.stoppedAtGate !== undefined ? { stoppedAtGate: outcome.stoppedAtGate } : {}),
			...(outcome.failureKind ? { failureKind: outcome.failureKind } : {}),
			...(outcome.error ? { error: outcome.error } : {}),
		}, outcome.operatorNotes);
	const enabledSpineRoles = (): SpineLegacySelection => ({
		supervisor: config.spine === "on",
		worker: config.spineLegs === "on",
	});
	// The plugin's storage root shed its package-name prefix (see core/data-root.ts). Fold an
	// existing `<agentDir>/pi-persona` into the persona data dir HERE, before anything opens the
	// exocom rendezvous or the broker socket, so this Pi and its peers agree on one path for the
	// whole session. Idempotent, so every later activation costs one missing-directory lstat.
	const dataRootMigration: DataRootMigrationResult = ((): DataRootMigrationResult => {
		try {
			return migrateLegacyDataRoot(userAgentDir());
		} catch (error) {
			// The module reports per-entry failures rather than throwing; this is the backstop that
			// keeps an unforeseen one out of activation, where it would cost the user the session.
			const message = error instanceof Error ? error.message : String(error);
			return { moved: [], kept: [], warnings: [`data root migration failed: ${message}`] };
		}
	})();
	// One persistent settings owner. The root migration must run before importing the two
	// retired stores; fork-guarded children returned before any filesystem access above.
	const settingsFile = join(personaDataDir(), "settings.json");
	let savedSettings: PersonaSettings = { version: 1, preferences: {}, personas: {}, lastPersona: null };
	const settingsWarnings: string[] = [];
	const reportedSettingsWarnings = new Set<string>();
	try {
		const result = migratePersonaSettings(settingsFile, {
			legacyConfigFile: join(personaDataDir(), "config.json"),
			legacyStateFile: config.stateFile ?? join(personaDataDir(), "state.json"),
		});
		savedSettings = result.settings;
		settingsWarnings.push(...result.warnings);
	} catch (error) {
		settingsWarnings.push(`could not load settings: ${error instanceof Error ? error.message : String(error)}`);
	}
	const envDefaultPersona = config.defaultPersona;
	config = resolvePersonaConfig(savedSettings.preferences, process.env);
	function reportSettingsWarning(ctx: ExtensionContext | undefined, message: string): void {
		if (reportedSettingsWarnings.has(message)) return;
		reportedSettingsWarnings.add(message);
		const text = `pi-persona settings: ${compactInlineText(message, { maxChars: 500 })}`;
		try {
			if (ctx?.hasUI) ctx.ui.notify(text, "warning");
			else process.stderr.write(`${text}\n`);
		} catch {
			// A failed UI must not turn recoverable configuration trouble into activation failure.
			try { process.stderr.write(`${text}\n`); } catch { /* Non-fatal diagnostic. */ }
		}
	}
	const reportDataRootMigration = (ctx: ExtensionContext): void => {
		for (const warning of settingsWarnings) reportSettingsWarning(ctx, warning);
		if (dataRootMigration.moved.length > 0) {
			const message = `pi-persona: moved ${dataRootMigration.moved.length} file(s) from the legacy pi-persona storage root into ${personaDataDir()}`;
			if (ctx.hasUI) ctx.ui.notify(message, "info");
			else process.stderr.write(`${message}\n`);
		}
		for (const warning of dataRootMigration.warnings) {
			const message = `pi-persona: ${toastCause(warning, 300)}`;
			if (ctx.hasUI) ctx.ui.notify(message, "warning");
			else process.stderr.write(`${message}\n`);
		}
	};
	const migrateSeededDefaults = (): SeedMigrationResult => {
		try {
			return migratePristineSeededDefaults(BUNDLED_DIR, personaDataDir(), options.seedMigration);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return { migrated: [], retired: [], installed: [], skipped: [], warnings: [`seed migration failed: ${message}`] };
		}
	};
	// Version migrations are byte-exact and independent of first-run seeding. Run before the first
	// definition discovery so a pristine old built-in can never become the active prompt for even
	// one turn; custom bytes, unknown files and unsafe filesystem shapes remain untouched.
	let seedMigration = migrateSeededDefaults();
	const refreshSeedMigration = (): SeedMigrationResult => {
		const current = migrateSeededDefaults();
		seedMigration = {
			migrated: [...new Set([...seedMigration.migrated, ...current.migrated])],
			retired: [...new Set([...seedMigration.retired, ...current.retired])],
			installed: [...new Set([...seedMigration.installed, ...current.installed])],
			skipped: current.skipped,
			warnings: current.warnings,
		};
		return current;
	};
	const reportSeedMigration = (ctx: ExtensionContext, result: SeedMigrationResult): void => {
		if (result.migrated.length > 0) {
			const message = `pi-persona: upgraded ${result.migrated.length} exact pristine seeded default(s): ${compactNameList(result.migrated)}`;
			if (ctx.hasUI) ctx.ui.notify(message, "info");
			else process.stderr.write(`${message}\n`);
		}
		if (result.installed.length > 0) {
			const message = `pi-persona: installed ${result.installed.length} required default dependency file(s): ${compactNameList(result.installed)}`;
			if (ctx.hasUI) ctx.ui.notify(message, "info");
			else process.stderr.write(`${message}\n`);
		}
		if (result.retired.length > 0) {
			const message = "pi-persona: the bundled verify persona has retired. Use dev for checks-only requests.";
			if (ctx.hasUI) ctx.ui.notify(message, "info");
			else process.stderr.write(`${message}\n`);
		}
		for (const warning of result.warnings) {
			const message = `pi-persona: ${toastCause(warning, 300)}`;
			if (ctx.hasUI) ctx.ui.notify(message, "warning");
			else process.stderr.write(`${message}\n`);
		}
	};
	// v1.8.1 rewrote the spine pair, but `on` deliberately prefers a seeded user copy and the
	// one-shot seed marker means a normal package upgrade never calls runSeed(). Detect ONLY the
	// exact v1.8.0 bytes and bypass them during `on` resolution; never rewrite a user-controlled file
	// automatically. Each role is inspected only when its selector consults that user-dir file.
	const activationLegacy = inspectLegacySeededSpines(
		personaDataDir(),
		enabledSpineRoles(),
		options.spineLegacyIO ?? {},
	);

	// The engine constructors THIS activation builds through (see PiPersonaOptions).
	const engineFactories = options.engineFactories ?? DEFAULT_ENGINE_FACTORIES;

	// The spine (docs/SPINE.md): the shared behavioral layer that sits between Pi's base prompt
	// and the persona body, with the WORKER variant leading every delegated leg's prompt (a leg
	// runs headless, so the supervisor text's "confirm before irreversible" would have it stall
	// on a user it does not have). Resolved ONCE — a layer that could change mid-conversation
	// would let two turns run under different rules; `/persona reload`, `seed`, and `restore` are
	// the deliberate refresh gestures. Off by default ⇒
	// both texts stay "" and every composition below is byte-identical to a pre-spine pi-persona.
	const spineSources = (): SpineSources => ({
		selector: config.spine,
		workerSelector: config.spineLegs,
		userPath: join(personaDataDir(), "spine.md"),
		bundledPath: bundledSpinePath(),
		workerUserPath: join(personaDataDir(), "spine.worker.md"),
		workerBundledPath: bundledWorkerSpinePath(),
		skipUserPath: spineLegacy.legacy.includes(join(personaDataDir(), "spine.md")),
		skipWorkerUserPath: spineLegacy.legacy.includes(join(personaDataDir(), "spine.worker.md")),
		read: readSpineFile,
	});
	let spineLegacy = activationLegacy;
	let spine = resolveSpine(spineSources());
	let spineText = spine.text ?? "";
	let workerSpineText = spine.worker ?? "";
	function resolveSpineNow(): void {
		spine = resolveSpine(spineSources());
		spineText = spine.text ?? "";
		workerSpineText = spine.worker ?? "";
	}
	function inspectEnabledLegacySpines(): SpineLegacyResult {
		const result = inspectLegacySeededSpines(
			personaDataDir(),
			enabledSpineRoles(),
			options.spineLegacyIO ?? {},
		);
		spineLegacy = result;
		resolveSpineNow();
		return result;
	}
	function refreshSpineAfterSeed(): void {
		inspectEnabledLegacySpines();
	}
	function currentSpineWarnings(): string[] {
		return [...new Set([...spineLegacy.warnings, ...(spine.warning ? [spine.warning] : [])])];
	}
	/** A spine was asked for and something did not supply one: say so, then carry on without it.
	 *  A missing prompt file must never cost the user their session. Emitted from the hook rather
	 *  than at resolve time — the factory has no `ctx` yet. */
	function reportSpineWarning(ctx: ExtensionContext): void {
		for (const warning of currentSpineWarnings()) {
			if (ctx.hasUI) ctx.ui.notify(warning, "warning");
			else process.stderr.write(`${warning}\n`);
		}
	}

	// exocom (opt-in, T9): `--exocom` is a per-invocation convenience alongside PI_PERSONA_EXOCOM
	// (config.exocom) — the flag declaration is inert unless either is on (see startExocom below).
	pi.registerFlag("exocom", {
		description: "Join Exocom for this workspace; use --exocom=Ab0T to join that workspace scope from another workspace (4-char case-sensitive Base62 code)",
		type: "boolean",
		default: false,
	});
	// `--persona <name>` — start with a persona active for this run, the CLI equivalent of
	// PI_PERSONA_DEFAULT (which it overrides). e.g. `pi --persona my-supervisor`.
	pi.registerFlag("persona", {
		description: "Start with this persona active for the run (e.g. `--persona my-supervisor`) — overrides PI_PERSONA_DEFAULT, settings defaults and the remembered persona.",
		type: "string",
		default: "",
	});

	let lastCtx: ExtensionContext | undefined;
	let disposed = false; // set on session_shutdown; gates late async-run callbacks of a torn-down instance
	let orchestrating = false; // re-entrancy guard for the mandatory input hook
	let processingDeferredOrchestration = false;
	let idleCompaction: ReturnType<typeof installIdleCompaction> | undefined;
	const MAX_DEFERRED_ORCHESTRATIONS = 16;
	const deferredOrchestrations: Array<{ task: string; orchestration: OrchestrationGrammar }> = [];
	// A finished mandatory orchestration, injected (hidden) into the next turn's system prompt.
	type MandatoryOutcome = {
		label: string;
		output: string;
		ok: boolean;
		error?: string;
		failureKind?: FailureKind;
	};
	let pendingOrchestration: MandatoryOutcome | undefined;

	// The unified live tree of every in-flight agent — strategy cores, delegate
	// sub-agents, dynamic specialists — rendered as one sticky widget above the input.
	const agentTree = new AgentTree();
	const companionActivities = installActivityIngress(pi, agentTree);
	const memoryOwner = installMemoryOwner(pi, () => controller.activePersona?.name ?? null);
	const wakeRows = new WakeRows();
	const scriptRows = new WakeRows("script");
	const collapsedResourceGroups = new Set<string>();
	// Explicit telemetry is the public observability seam consumed by pi-persona-flow. It is
	// session-scoped and starts only after persona + exocom reconciliation in session_start.
	let telemetry: TelemetryProducer | undefined;
	// callId → the open supervisor tool call. The NAME rides along because the close may happen at
	// the turn boundary rather than on a tool_result, where the event that carries it is gone.
	const telemetryToolStartedAt = new Map<string, { startedAt: number; name: string }>();
	// ask envelope id → who asked, so a supervisor reply is attributed to the child it answers
	// rather than to a "subagent" literal that names nobody. Bounded; cleared on teardown.
	const telemetryAskSenders = new Map<string, string>();
	const MAX_TRACKED_ASK_SENDERS = 256;
	type PendingExocomTelemetry = { id: string; sessionId: string; target: string; size: number; replyTo?: string };
	const telemetryExocomPending = new Map<string, PendingExocomTelemetry[]>();
	// …and the same for intercom: both channels open at tool_call and close at tool_result, so both are
	// left hanging when Pi resolves a call as "immediate" and never reaches a result.
	type PendingIntercomTelemetry = { kind: string; to: string; size: number; replyTo?: string };
	const telemetryIntercomPending = new Map<string, PendingIntercomTelemetry>();
	// node id → steer that one agent (in-process engine only): inject a live user message.
	const steerRegistry = new Map<string, SteerFn>();
	function telemetryKind(node: AgentNode): TelemetryAgentKind {
		if (node.kind) return node.kind;
		if (node.id.startsWith("flow:")) return "flow";
		if (node.id.startsWith("strategy:") || node.id.startsWith("council:")) return "council";
		return "subagent";
	}
	function telemetryStatus(node: AgentNode): TelemetryAgentStatus {
		if (node.status !== "running") return node.status;
		// "queued" is a marker WE set (the seeded roster / a launched async run), so it is a real
		// state. Nothing ever sets `detail` to a waiting state — it is a usage string, an error, or
		// `toolActivity(name, args)`, which splices the tool's own argument text — so a substring
		// test for "waiting" could only ever fire on a leg that is running normally. A live in-process
		// steer handle has the authoritative bus predicate for a supervisor ask.
		if (isQueuedMarker(node.detail)) return "queued";
		return steerRegistry.get(node.id)?.isWaitingForSupervisor?.() === true ? "waiting" : "running";
	}
	function telemetryAgent(node: AgentNode): TelemetryAgentInput {
		return {
			id: node.id,
			label: node.label,
			kind: telemetryKind(node),
			status: telemetryStatus(node),
			...(node.parentId !== undefined ? { parentId: node.parentId } : {}),
			...(node.agent !== undefined ? { agent: node.agent } : {}),
			...(node.model !== undefined ? { model: node.model } : {}),
		};
	}
	/** Who an intercom action actually addresses. A REPLY carries no `to` — it goes back to the
	 *  child whose ask it answers — so the "subagent" literal it would otherwise fall back to names
	 *  nobody and merges every child's replies into one node. */
	function intercomRecipient(input: Record<string, unknown>, askId: string | undefined): string {
		const asked = askId !== undefined ? telemetryAskSenders.get(askId) : undefined;
		if (asked) return asked;
		return typeof input.to === "string" && input.to ? input.to : "subagent";
	}
	function publishAgentTool(agentId: string, event: ToolEvent): void {
		const callId = `${agentId}/${event.callId}`;
		telemetry?.publish(event.phase === "start" ? "tool.started" : "tool.finished", {
			callId,
			agentId,
			name: event.name,
			status: event.phase === "start" ? "running" : event.failed ? "failed" : "done",
		});
	}

	// node id → the last projection published for it. The tree emits "updated" whenever `detail` or
	// `output` moves — every streamed token delta — while the projection keeps neither, so an
	// unfiltered publish appends one byte-identical duplicate per chunk: a 5k-chunk leg writes
	// ~1.5MB of them and evicts genuine history from the producer's file budget.
	const lastAgentProjection = new Map<string, string>();
	function publishAgentProjection(node: AgentNode): void {
		const producer = telemetry;
		if (!producer) return;
		const agent = telemetryAgent(node);
		const projection = JSON.stringify(agent);
		if (lastAgentProjection.get(node.id) === projection) return;
		lastAgentProjection.set(node.id, projection);
		// Updates are patches: an omitted field would retain the previous attempt's model.
		// The existing string wire contract uses an empty model to mean explicitly unknown.
		producer.publishAgentUpdated(node.id, node.model === undefined ? { ...agent, model: "" } : agent);
	}
	function refreshSteeredAgentTelemetry(): void {
		if (!telemetry || steerRegistry.size === 0) return;
		const steeredIds = new Set(steerRegistry.keys());
		for (const node of agentTree.snapshot()) {
			if (steeredIds.has(node.id)) publishAgentProjection(node);
		}
	}
	function publishAgentTreeChange(change: AgentTreeChange): void {
		const producer = telemetry;
		if (!producer) return;
		// Wake rows (timers, monitors) are not agents, and their labels are free text the telemetry
		// contract never persists: they stay on the local widget and never reach the bus.
		if ((change.type === "added" || change.type === "updated") && isNonAgentNode(change.node)) return;
		if (change.type === "added") {
			lastAgentProjection.set(change.node.id, JSON.stringify(telemetryAgent(change.node)));
			producer.publishAgentAdded(telemetryAgent(change.node));
			return;
		}
		if (change.type === "updated") {
			publishAgentProjection(change.node);
			return;
		}
		if (change.type === "removed") {
			for (const node of change.nodes.filter((n) => !isNonAgentNode(n))) {
				lastAgentProjection.delete(node.id);
				const status = node.status === "running" ? "stopped" : telemetryStatus(node);
				producer.publish("agent.removed", { id: node.id, status });
			}
			return;
		}
		if (change.nodes.every(isNonAgentNode)) return;
		lastAgentProjection.clear();
		producer.publish("agent.cleared", {});
	}
	agentTree.onChange(publishAgentTreeChange);
	// Delegation nudge: watches the supervisor's OWN tool-result stream and reminds it to hand off
	// when it grinds heavy work by hand (config.nudge; gated to delegating personas at the hook).
	// Its reminder cites the live delegate targets and the session provider's models (read when it
	// fires: agents change on /persona reload, the session model on a switch).
	const delegationNudge = new DelegationNudge(undefined, {
		roster: () => renderNudgeRoster(orderByMention(delegateTargets(), controller.activePersona?.body)),
		models: () => (canDiscoverModels() && lastCtx?.model ? currentModelCatalog(lastCtx).candidates : undefined),
	});
	// Persistence nudge: the counterweight — when a delegated leg comes back BLOCKED/UNKNOWN, remind
	// the supervisor not to bank a premature surrender (same config.nudge gate + hook as above).
	const persistenceNudge = new PersistenceNudge();
	// Poll guard: refuses an unchanged repeat of intercom peek/result (same kill switch).
	const pollGuard = config.nudge ? new PollGuard() : undefined;
	// Every visible run (strategy, council, flow) gets its own tree root — see makeRootIdAllocator.
	const nextRootId = makeRootIdAllocator();
	// node id → abort that one agent (so the overlay can STOP a single sub-agent).
	const stopRegistry = new Map<string, () => void>();
	// A second stop is an explicit force-clear request. Keep the real cancel handle until the
	// run settles so that retry can signal the engine again before force-settling the UI tracker.
	const stopRequested = new Set<string>();
	const clearStops = (prefix: string): void => {
		for (const k of [...stopRegistry.keys()]) {
			if (k === prefix || k.startsWith(`${prefix}/`)) {
				stopRegistry.delete(k);
				stopRequested.delete(k);
			}
		}
	};
	function stopAgent(nodeId: string): boolean {
		const fn = stopRegistry.get(nodeId);
		if (!fn) return false;
		fn();
		agentTree.update(nodeId, { detail: "stopping…" }); // visible at once; the run's own settle path writes the terminal status
		flushAgentWidgetRender();
		// A wake source settles synchronously inside `fn()` and clears its own handle, so there is no
		// pending stop to remember (tracker runs keep their handle until they settle, so they are unchanged).
		if (stopRegistry.has(nodeId)) stopRequested.add(nodeId);
		steerRegistry.delete(nodeId); // a hard-stopped agent is no longer steerable (mirror the strategy path)
		return true;
	}

	function waitingTreeIds(nodes: readonly AgentNode[] = agentTree.snapshot()): Set<string> {
		return deriveWaitingNodeIds(nodes, (id) => steerRegistry.get(id)?.isWaitingForSupervisor?.() === true);
	}
	function waitingAsyncRunIds(): Set<string> {
		// Through the tree, so a council/flow run (a root whose LEGS hold the steer handles) reads as waiting
		// exactly when every live leg does, the same rule a delegate leg answers directly.
		const waiting = waitingTreeIds();
		return new Set(tracker.running().filter((run) => waiting.has(`async:${run.id}`)).map((run) => run.id));
	}
	const clearSteers = (prefix: string): void => {
		for (const k of [...steerRegistry.keys()]) if (k === prefix || k.startsWith(`${prefix}/`)) steerRegistry.delete(k);
	};
	function steerAgent(nodeId: string, text: string): boolean {
		const fn = steerRegistry.get(nodeId);
		if (!fn || !text.trim()) return false;
		try {
			const delivered = fn(text);
			return delivered !== false;
		} catch {
			// the handle may point at a just-finished/disposed session — treat as "not steerable"
			return false;
		}
	}

	// Everything in the background that will report back later — in-flight agents (leaf cores/legs,
	// strategy/council cores included), armed timers, active monitors and scripts — published as ONE
	// status (`persona-background`) so a custom UI (e.g. pi-theme-1337's frame) can say so.
	const WIDGET_RENDER_DELAY_MS = 16;
	let widgetTimer: ReturnType<typeof setTimeout> | undefined;
	let widgetRenderPending = false;
	let publishingMonitorOutput = false;
	let widgetLinesInitialized = false;
	let lastWidgetLines: readonly string[] | undefined;
	let lastWidgetTargets: readonly (string | undefined)[] = [];
	let widgetStatusInitialized = false;
	let lastWidgetStatus: string | undefined;
	const widgetNodeStatuses = new Map<string, AgentNodeStatus>();
	function sameWidgetLines(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
		if (a === b) return true;
		if (!a || !b || a.length !== b.length) return false;
		return a.every((line, i) => line === b[i]);
	}
	const backgroundStatus = (nodes: readonly AgentNode[]): string | undefined => formatBackgroundStatus(backgroundCounts(nodes));
	function renderAgentWidget(): void {
		if (!lastCtx) return;
		// Publish dirty monitor tails into the tree BEFORE this frame takes its snapshot. The tree's
		// overlay listeners still see the patches, but our own listener must not request a second frame.
		if (!disposed) {
			publishingMonitorOutput = true;
			try {
				for (const change of wakeRows.flushMonitorOutput()) agentTree.update(change.id, change.patch);
				for (const change of scriptRows.flushMonitorOutput()) agentTree.update(change.id, change.patch);
			} finally { publishingMonitorOutput = false; }
		}
		const nodes = agentTree.snapshot();
		pruneFoldState(collapsedResourceGroups, nodes);
		const empty = nodes.length === 0;
		const summary = resourceSummary(nodes, collapsedResourceGroups, 8, { now: Date.now(), stallMs: STALL_FLAG_MS, waitingForSupervisor: waitingTreeIds(nodes) });
		const lines = empty ? undefined : summary.lines;
		const status = backgroundStatus(nodes);
		try {
			if (!widgetLinesInitialized || !sameWidgetLines(lastWidgetLines, lines)
				|| summary.targets.length !== lastWidgetTargets.length || summary.targets.some((id, index) => id !== lastWidgetTargets[index])) {
				lastCtx.ui.setWidget("persona-agents", lines ? compactWidget(summary.styled, summary.targets, (id) => {
					if (!collapsedResourceGroups.delete(id)) collapsedResourceGroups.add(id);
					renderAgentWidget();
				}) : undefined, { placement: "aboveEditor" });
				lastWidgetLines = lines;
				lastWidgetTargets = summary.targets;
				widgetLinesInitialized = true;
			}
		} catch {
			/* cosmetic — the widget is best-effort */
		}
		try {
			if (!widgetStatusInitialized || lastWidgetStatus !== status) {
				lastCtx.ui.setStatus(PERSONA_BACKGROUND_STATUS_KEY, status);
				lastWidgetStatus = status;
				widgetStatusInitialized = true;
			}
		} catch {
			/* cosmetic */
		}
	}
	function renderAgentStatus(): void {
		if (!lastCtx) return;
		const status = backgroundStatus(agentTree.snapshot());
		try {
			if (!widgetStatusInitialized || lastWidgetStatus !== status) {
				lastCtx.ui.setStatus(PERSONA_BACKGROUND_STATUS_KEY, status);
				lastWidgetStatus = status;
				widgetStatusInitialized = true;
			}
		} catch {
			/* cosmetic */
		}
	}
	/** Track status transitions in O(1), so output-only progress snapshots do not rescan the tree
	 * merely to rediscover the same published count. Structural changes still recompute the leaf
	 * count because adding/removing a child can change whether its running parent counts. */
	function widgetStatusMayHaveChanged(change: AgentTreeChange): boolean {
		if (change.type === "added") {
			widgetNodeStatuses.set(change.node.id, change.node.status);
			return true;
		}
		if (change.type === "updated") {
			const previous = widgetNodeStatuses.get(change.node.id);
			widgetNodeStatuses.set(change.node.id, change.node.status);
			return previous !== change.node.status;
		}
		if (change.type === "removed") {
			for (const node of change.nodes) widgetNodeStatuses.delete(node.id);
			return true;
		}
		widgetNodeStatuses.clear();
		return true;
	}
	function cancelAgentWidgetRender(): void {
		if (widgetTimer !== undefined) clearTimeout(widgetTimer);
		widgetTimer = undefined;
		widgetRenderPending = false;
	}
	function requestAgentWidgetRender(refreshStatus: boolean): void {
		if (!lastCtx || disposed) return;
		if (refreshStatus) renderAgentStatus();
		widgetRenderPending = true;
		if (widgetTimer !== undefined) return;
		widgetTimer = setTimeout(() => {
			widgetTimer = undefined;
			if (!widgetRenderPending || disposed) {
				widgetRenderPending = false;
				return;
			}
			widgetRenderPending = false;
			renderAgentWidget();
		}, WIDGET_RENDER_DELAY_MS);
		widgetTimer.unref?.();
	}
	function flushAgentWidgetRender(): void {
		if (!widgetRenderPending) return;
		cancelAgentWidgetRender();
		renderAgentWidget();
	}
	// All tree deltas share the host's 16ms frame cadence: a wide fan-out and a streamed output burst
	// each produce at most one widget/status composition per frame. A one-second live clock keeps
	// elapsed time and the stall badge moving without a progress event, and stops itself when idle.
	const widgetClock = new LiveClock({ intervalMs: 1_000, isLive: () => agentTree.hasRunning(), onTick: renderAgentWidget });
	agentTree.onChange((change) => {
		if (publishingMonitorOutput) return;
		const refreshStatus = widgetStatusMayHaveChanged(change);
		if (disposed) {
			// session_shutdown clears the tree after marking this activation disposed. Keep teardown
			// synchronous so the old widget/status cannot leak into the next session.
			cancelAgentWidgetRender();
			renderAgentWidget();
			return;
		}
		requestAgentWidgetRender(refreshStatus);
		if (change.type === "added" || change.type === "updated") widgetClock.start();
	});

	// The navigable agent overlay (f9 / /agents): ↑↓ navigate, ⏎ drill into an
	// agent's output, esc back/close. Live — it re-renders as the tree changes.
	async function openAgentOverlay(ctx: ExtensionContext): Promise<void> {
		if (!ctx.hasUI || ctx.mode !== "tui") {
			ctx.ui.notify("agents: the navigable overlay needs the interactive TUI", "warning");
			return;
		}
		let terminalRows = (): number => 24;
		await ctx.ui.custom<void>(
			(tui, theme, keybindings, done) => {
				terminalRows = () => tui.terminal.rows;
				return new AgentOverlay(agentTree, tui, theme, () => done(undefined), {
					keybindings,
					viewportHeight: () => inspectorFrame.viewportRows(terminalRows()),
					collapsedGroups: collapsedResourceGroups,
					onGroupToggle: renderAgentWidget,
					peerSnapshot: () => exocom.peerSnapshot(),
					savedWorkers: conversations.chatCandidates(ctx).sort((a, b) => b.updatedAt - a.updatedAt).map((record): SavedWorkerRow => ({
						loadChat: (signal) => conversations.readChat(ctx, record, signal),
						id: `async:${record.runId}`, label: record.spec.name ?? record.spec.agent, parentId: undefined, status: "done",
						kind: "subagent", agent: record.spec.agent, model: record.model, detail: "saved conversation",
						...(record.thinking ? { thinking: record.thinking } : {}),
					})),
					recentWorkers: () => tracker.list().filter((run) => run.status !== "running" && run.progress.chat !== undefined)
						.sort((a, b) => (b.settledAt ?? 0) - (a.settledAt ?? 0)).map((run): AgentNode => ({
							id: `async:${run.id}`, label: runDisplayName(run), parentId: undefined,
							status: run.status, kind: "subagent", agent: run.agent,
							detail: run.error ?? run.result?.error, output: run.result?.output ?? run.progress.output,
							chat: run.progress.chat!,
							...(run.result ? { usage: run.result.usage } : {}),
							...(run.result?.modelUsed ? { model: run.result.modelUsed } : run.model ? { model: run.model } : {}),
							...(run.result?.thinkingRequested ? { thinking: run.result.thinkingRequested } : {}),
							...(run.result?.thinkingEffective ? { thinkingEffective: run.result.thinkingEffective } : {}),
						})),
					onPeersChanged: (listener) => exocom.onPeersChanged(listener),
					onStop: stopAgent,
					onSteer: steerAgent,
					canSteer: (id) => steerRegistry.has(id),
					canStop: (id) => stopRegistry.has(id),
					stallMs: STALL_FLAG_MS,
					isWaitingForSupervisor: (id) => steerRegistry.get(id)?.isWaitingForSupervisor?.() === true,
				});
			},
			// Near-fullscreen: watching sub-agents work is a reading surface, not a popup.
			{ overlay: true, overlayOptions: () => windowOverlayOptions(terminalRows()) },
		);
	}
	let personas: Persona[] = [];
	let agents: AgentConfig[] = [];
	let teams: Record<string, RosterMember[]> = {};
	let contractDefs: Record<string, ContractDef> = {};
	let shadowed: Array<{ name: string; scope: string; path: string }> = [];
	let definitionCollisions: LoadResult["collisions"] = [];
	let definitionWarnings: string[] = [];
	let seedSourceCollisions: string[] = [];

	// Remembered selection lives in the persona data folder; only user gestures write it.
	const readRememberedPersona = (): string | undefined => {
		if (!config.persist) return undefined;
		try {
			savedSettings = readPersonaSettings(settingsFile);
			return savedSettings.lastPersona ?? undefined;
		} catch (error) {
			reportSettingsWarning(lastCtx, `could not read remembered persona: ${error instanceof Error ? error.message : String(error)}`);
			return undefined;
		}
	};
	const persist = (name: string | undefined): void => {
		// An explicit selection revokes the old companion scope even when persistence is off.
		// Worker runs keep their frozen owners; only the local activity projection is reset.
		if (!disposed && lastCtx) companionActivities.start(lastCtx);
		if (!config.persist) return;
		try {
			savedSettings = patchPersonaSettings(settingsFile, { lastPersona: name ?? null });
		} catch (error) {
			reportSettingsWarning(lastCtx, `could not save remembered persona: ${error instanceof Error ? error.message : String(error)}`);
		}
	};

	// Model preferences share the canonical file with extension preferences and selection.
	const readConfigStore = (): PersonaConfigStore => {
		try {
			savedSettings = readPersonaSettings(settingsFile);
			return savedSettings.personas;
		} catch (error) {
			reportSettingsWarning(lastCtx, `could not read model settings: ${error instanceof Error ? error.message : String(error)}`);
			return savedSettings.personas;
		}
	};
	let personaConfigs: PersonaConfigStore = savedSettings.personas;
	// A participant is asked for a model at most ONCE per session — dismissal included, so a
	// closed picker never becomes a nag. Keyed by persona + assignment key, NOT by persona: a new
	// roster (or a new strategy's arbiter) is a genuinely new participant and may ask the first time
	// it appears, while everyone already known stays silent.
	const promptedParticipants = new Set<string>();
	/** The subset of this run's participants already asked this session, keyed for the pure
	 *  `pendingParticipants` gate (which speaks bare assignment keys). */
	const promptedFor = (persona: string, participants: ModelParticipant[]): Set<string> => {
		const asked = new Set<string>();
		for (const p of participants) {
			if (promptedParticipants.has(`${persona}\0${p.key}`)) asked.add(p.key);
		}
		return asked;
	};

	// Personas/agents load ONLY from the user dir (populated by `/persona seed|restore`) and the
	// project `.pi/agents`. The bundled defaults are a *seed source*, NOT a live discovery layer,
	// so a fresh install shows no personas until the user opts in — if you don't want them, or want
	// only your own, they simply aren't there. (Contracts/presets/teams keep a builtin layer below:
	// they aren't "personas" and are needed by strategies once personas are installed.)
	let trustedCatalogCwd: string | undefined;
	// Loaded definitions and lazily discovered flows share the host decision for this catalog.
	function catalogLayers(cwd: string, resource: string): ScopedDir[] {
		const layers: ScopedDir[] = [];
		if (resource !== "agents") layers.push({ path: join(BUNDLED_DIR, resource), scope: "builtin" });
		layers.push({ path: join(personaDataDir(), resource), scope: "user" });
		if (cwd === trustedCatalogCwd) layers.push({ path: join(cwd, CONFIG_DIR_NAME, resource), scope: "project" });
		return layers;
	}
	function reload(ctx: ExtensionContext): void {
		const { cwd } = ctx;
		trustedCatalogCwd = ctx.isProjectTrusted?.() === true ? cwd : undefined;
		const result = loadDefinitions([...catalogLayers(cwd, "agents"), ...config.extraDirs.map(path => ({ path, scope: "env" }))]);
		// Expand each persona's council `preset` into concrete strategy/roster/params.
		const presetsLoad = loadPresets(catalogLayers(cwd, "presets"));
		const presets = presetsLoad.presets;
		// `expandCouncilPreset` drops an unknown preset silently; say so here.
		const presetWarnings = result.personas.flatMap((p) =>
			p.council?.preset && !Object.hasOwn(presets, p.council.preset)
				? [`${p.source}: council preset "${p.council.preset}" is not installed — council defaults not applied`]
				: [],
		);
		personas = result.personas.map((p) => (p.council?.preset ? { ...p, council: expandCouncilPreset(p.council, presets) } : p));
		agents = result.agents;
		shadowed = result.shadowed.map((f) => ({ name: f.name, scope: f.scope, path: f.path }));
		definitionCollisions = result.collisions;
		const teamsLoad = loadTeams(catalogLayers(cwd, "teams.yaml").map(layer => layer.path));
		teams = teamsLoad.teams;
		const contractsLoad = loadContracts(catalogLayers(cwd, "contracts"));
		contractDefs = contractsLoad.contracts;
		definitionWarnings = [...result.warnings, ...contractsLoad.warnings, ...presetsLoad.warnings, ...teamsLoad.warnings, ...presetWarnings];
	}

	// Empty by design on a fresh install (see above): point at the install gesture from every
	// surface that would otherwise be silent or read as broken — `/persona list`, /doctor, F8.
	const NO_PERSONAS_HINT =
		"No personas installed. pi-persona does not auto-install — run `/persona seed` to copy the bundled defaults into your agent dir (edit them freely; `/persona restore` re-installs the originals).";

	// Install the bundled defaults into the user's agent dir — this is the ONLY way personas/agents
	// become active (they are not a live builtin layer). `/persona seed` pulls in missing defaults,
	// `/persona restore` force-overwrites them back to the originals. First-run auto-install is
	// OPT-IN (PI_PERSONA_SEED=on) and happens once (guarded by the marker); by default nothing is
	// installed. Best-effort — never block startup on a write error.
	const seedMarker = (): string => join(personaDataDir(), ".pi-persona-seeded");
	function runSeed(force: boolean): SeedResult {
		const result = seedDefaults(BUNDLED_DIR, personaDataDir(), force);
		seedSourceCollisions = result.collisions ?? [];
		try {
			mkdirSync(personaDataDir(), { recursive: true });
			writeFileSync(seedMarker(), "pi-persona: bundled defaults seeded. Delete this file to re-seed on next start.\n");
		} catch {
			/* marker is best-effort */
		}
		return result;
	}

	function reportDefinitionCollisions(ctx: ExtensionContext): void {
		if (definitionCollisions.length > 0) {
			const names = compactNameList(definitionCollisions.map((collision) => collision.name));
			const message = `pi-persona: ${definitionCollisions.length} persona/agent definition collision(s) were omitted: ${names}. Run /doctor for source paths.`;
			if (ctx.hasUI) ctx.ui.notify(message, "warning");
			else process.stderr.write(`${message}\n`);
		}
		if (definitionWarnings.length > 0) {
			const shown = definitionWarnings.slice(0, 5).map((warning) => toastCause(warning, 160)).join("; ");
			const more = definitionWarnings.length > 5 ? ` (+${definitionWarnings.length - 5} more)` : "";
			const message = `pi-persona: ${definitionWarnings.length} definition problem(s): ${shown}${more}. Run /doctor for details.`;
			if (ctx.hasUI) ctx.ui.notify(message, "warning");
			else process.stderr.write(`${message}\n`);
		}
	}

	function reportSeedSourceCollisions(ctx: ExtensionContext, result: SeedResult): void {
		if (!result.collisions?.length) return;
		const message = `pi-persona: bundled persona/agent name collision(s): ${compactNameList(result.collisions)}. The persona file was seeded; the ambiguous agent was omitted.`;
		if (ctx.hasUI) ctx.ui.notify(message, "warning");
		else process.stderr.write(`${message}\n`);
	}

	let monitors: MonitorSession | undefined;
	let scripts: MonitorSession | undefined;
	const host: PersonaHost = {
		allToolNames: () => {
			try {
				return pi.getAllTools().map((t) => t.name);
			} catch {
				return [];
			}
		},
		activeToolNames: () => {
			try {
				return pi.getActiveTools();
			} catch {
				return [];
			}
		},
		knownAgents: () => agents.map((a) => a.name),
		setActiveTools: (names) => {
			try {
				pi.setActiveTools(names);
			} catch {
				/* ignore */
			}
			monitors?.reconcilePermissions();
			scripts?.reconcilePermissions();
		},
		getThinkingLevel: () => {
			try {
				return pi.getThinkingLevel();
			} catch {
				return "medium";
			}
		},
		setThinkingLevel: (level) => {
			try {
				// `level` is our local ThinkingLevel — a SUPERSET that may include an upstream level
				// (e.g. `max`) the installed pi predates. Cast to pi's parameter type at the boundary:
				// we can't statically match every pi version's union, and pi clamps an unknown level.
				// (A wider level only ever reaches here on a pi that actually supports it, since it
				// originates from pi.getThinkingLevel() — so the cast is safe in practice, not just typed.)
				pi.setThinkingLevel(level as Parameters<typeof pi.setThinkingLevel>[0]);
			} catch {
				/* clamped/ignored */
			}
		},
		getModel: () => {
			const m = lastCtx?.model;
			return m ? { provider: m.provider, id: m.id } : undefined;
		},
		findModel: (ref) => {
			try {
				const all = lastCtx?.modelRegistry.getAll() ?? [];
				const m = all.find((x) => `${x.provider}/${x.id}` === ref || x.id === ref);
				return m ? { provider: m.provider, id: m.id } : undefined;
			} catch {
				return undefined;
			}
		},
		setModel: async (handle: ModelHandle) => {
			try {
				const all = lastCtx?.modelRegistry.getAll() ?? [];
				const m = all.find((x) => x.provider === handle.provider && x.id === handle.id);
				return m ? await pi.setModel(m) : false;
			} catch {
				return false; // keep current, but let the controller report that the switch failed
			}
		},
		setStatus: (text) => {
			if (!disposed) memoryOwner.changed();
			try {
				lastCtx?.ui.setStatus("persona", text === undefined ? undefined : compactInlineText(text, { maxChars: 80 }));
			} catch {
				/* cosmetic */
			}
		},
		warn: (message) => {
			try {
				if (lastCtx?.hasUI) lastCtx.ui.notify(message, "warning");
				else process.stderr.write(`${message}\n`);
			} catch {
				/* cosmetic */
			}
		},
	};

	const controller = new PersonaController(host, config.delegateDefaultAllow);
	pi.registerTool(makeCodeOutlineTool({ authorize: () => {
		const caps = controller.capabilities;
		return pi.getActiveTools().includes("code_outline") && (!caps || canCallTool(caps, "code_outline"));
	} }));
	const configuredProtocol = () => pi.getSettings().terminal?.images;
	pi.registerTool(makeShowImageTool({ configuredProtocol, authorize: () => {
		const caps = controller.capabilities;
		return pi.getActiveTools().includes("show_image") && (!caps || canCallTool(caps, "show_image"));
	} }));
	pi.registerToolRenderer(makeReadImageRenderer(configuredProtocol));

	// The semantic comm plane (guardrails §4.2/§4.9): the in-process bus carries a child's
	// `contact_supervisor` messages to the supervisor (handle "supervisor"). Distinct from
	// engine events (runtime) and the agent-tree ProgressView (derived). The `intercom` tool
	// is the supervisor's read/reply side; coaching personas inject `contact_supervisor`.
	const SUPERVISOR = "supervisor";
	const bus = new InProcessBus();
	bus.register(SUPERVISOR);
	// Sub-agent output is UNTRUSTED: it surfaces to the supervisor as follow-up user turns and
	// tool results, so a sub-agent could otherwise inject "ignore your instructions…". Fence it
	// (core/fence.ts) in a tagged data block with a standing do-not-obey clause.
	/** Drain child→supervisor messages into a compact block for a sync tool result (push). */
	const drainBusBlock = (): string => {
		const msgs = bus.takeWhere(SUPERVISOR, (e) => !e.expectsReply);
		return msgs.length > 0 ? `\n\n${formatIntercomDelivery(msgs)}` : "";
	};

	// Shared "deliver to the supervisor only when it is idle" plumbing (see IdleCoalescingNotifier).
	// Both async-run completions and a child's blocking intercom ask flow through it so they reach
	// the supervisor as a fresh turn instead of stranding as orphaned "sticky" follow-ups in pi's
	// queue (pi only drains that queue from an active turn, one-at-a-time, skipping errored turns).
	const idleDelivery = {
		isIdle: () => !idleCompaction?.busy && canDeliverPersonaNotification(orchestrating, processingDeferredOrchestration, lastCtx?.isIdle() === true),
		deliver: (message: string) => sendPersonaFollowUp(pi, message),
		setTimer: (fn: () => void, ms: number) => {
			const h = setTimeout(fn, ms);
			h.unref?.();
			return h;
		},
		clearTimer: (h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>),
	};
	// Async runs outlive the turn that launched them; on completion we surface the result(s) back as
	// ONE coalesced notice so the (idle) supervisor can react — e.g. retry a failure with another model.
	// Interactive delegate ALWAYS runs in the background, so this is the COMMON delivery path: the
	// premature-surrender counterweight rides it (the sync tool_result hook can't see a background run),
	// and a `tasks` fan-out is held until its LAST leg settles so the supervisor is woken once with every
	// result instead of once per leg. Single legs are never held.
	const completionNotifier = new IdleCoalescingNotifier<AsyncRun>({
		...idleDelivery,
		deliver: createCompletionInboxDelivery({ bus, self: SUPERVISOR,
			deliver: (message, runs) => sendPersonaFollowUp(pi, message, "pi-persona", buildSettlementDetails(runs)),
		}),
		isReady: (run) => tracker.batchSettled(run),
		render: (runs) => {
			const report = renderCompletion(runs, fenceUntrusted, (t) => scanForSurrender(t));
			// Retention is a bound, not a promise: a fan-out wider than it settles more payloads than the
			// tracker can hold. Name the ids this very report points at that can no longer be fetched,
			// while their summaries are still in front of the supervisor — the alternative is a bare
			// "no retained async run" later, when nothing can be recovered.
			const dropped = runs.filter((r) => tracker.wasDropped(r.id)).map((r) => r.id);
			const overflow = buildRetentionOverflowNote(dropped, tracker.retention);
			return overflow ? boundCompletionSurface(`${report}\n\n${overflow}`) : report;
		},
	});
	// A child's blocking ask (decision/interview) — coalesced and idle-gated so it can't strand and
	// leave the child blocked until its 10-minute ask timeout (bus.ask default).
	const intercomNotifier = new IdleCoalescingNotifier<PendingAsk>({
		...idleDelivery,
		deliver: (text, asks) => sendPersonaFollowUp(pi, text, "pi-persona", buildCommunicationCardDetails("intercom", asks.flatMap((ask) => ask.message ? [ask.message] : []))),
		render: renderPendingAskBatch,
	});
	// A buffered question is actionable only while its bus ask is live. This also covers
	// timeout, cancellation and a departed child, without waiting for an intercom reply call.
	bus.onAskSettled(({ id }) => {
		intercomNotifier.discard((ask) => ask.askId === id);
		telemetryAskSenders.delete(id);
		if (!disposed) refreshSteeredAgentTelemetry();
	});
	// Supervisor-armable alarms: when a timer expires it WAKES the session by routing the fire
	// through the same idle-delivery path (an idle delivery starts a fresh turn, so the supervisor
	// resumes on its own — no token-burning poll loop). Coalesced so several timers firing close
	// together arrive as one wake. The scheduler itself is the pure core kernel (src/core/timer.ts).
	const timerNotifier = new IdleCoalescingNotifier<TimerEntry>({
		...idleDelivery,
		render: (entries) => renderTimerFire(entries),
	});
	// Wake sources (timers, monitors) are rows beside the sub-agents: added when armed, updated on
	// events, settled like an async run. The final update and the removal are synchronous and the
	// widget composition is coalesced, so the final status reaches the tree change stream, never the
	// screen; the row simply leaves, together with its stop handle.
	function settleWakeRow(change: WakeRowChange): void {
		// session_shutdown clears the tree and both registries itself right after cancelAll, so
		// settling rows one by one would only repaint a widget it is about to clear (the tree
		// listener repaints synchronously once disposed). The leftover timer:/monitor: stop handles
		// are harmless: cancelling an unknown id is a no-op.
		if (disposed) return;
		agentTree.update(change.id, change.patch);
		agentTree.remove(change.id);
		stopRegistry.delete(change.id);
		stopRequested.delete(change.id);
	}
	const timerScheduler = new TimerScheduler({
		now: () => Date.now(),
		setTimer: (fn, ms) => {
			const h = setTimeout(fn, ms);
			h.unref?.(); // never keep the host process alive just for a pending alarm
			return h;
		},
		clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
		onArmed: (entry) => {
			const row = wakeRows.timerArmed(entry);
			stopRegistry.set(row.id, () => { timerScheduler.cancel(entry.id); });
			agentTree.add(row);
		},
		onCancelled: (entry) => settleWakeRow(wakeRows.timerCancelled(entry)),
		onFire: (entry) => { settleWakeRow(wakeRows.timerFired(entry)); timerNotifier.notify(entry); },
	});
	const canRunProgram = (name: "monitor" | "script") => {
		if (disposed) return false;
		const caps = controller.capabilities;
		const active = pi.getActiveTools();
		return active.includes(name) && active.includes("bash")
			&& (!caps || (canCallTool(caps, name) && canCallTool(caps, "bash")));
	};
	const canRunMonitor = () => canRunProgram("monitor");
	const canRunScript = () => canRunProgram("script");
	// Session-native custom entries own the bounded logs: they are not model messages and
	// deleting the session removes them without orphan sidecars. Shutdown persists, never deletes.
	const logStorage = {
		owner: () => lastCtx?.sessionManager,
		entries: () => lastCtx?.sessionManager.getEntries() ?? [],
		append: (customType: string, data: unknown) => pi.appendEntry(customType, data),
	};
	const monitorArchive = new MonitorArchive(logStorage);
	const scriptArchive = new MonitorArchive({ ...logStorage, source: "script" });
	const programView = {
		tree: agentTree, stops: stopRegistry,
		disposed: () => disposed,
		settle: settleWakeRow,
		requestRender: () => requestAgentWidgetRender(false),
	};
	monitors = createMonitorSession({
		idPrefix: `monitor-${randomUUID().slice(0, 8)}`,
		isIdle: idleDelivery.isIdle,
		deliver: (text) => sendPersonaFollowUp(pi, text),
		canRun: canRunMonitor,
		observe: createProgramObserver({ ...programView, archive: monitorArchive, rows: wakeRows, cancel: (id) => { monitors?.cancel(id); } }),
	});
	scripts = createScriptSession({
		idPrefix: `script-${randomUUID().slice(0, 8)}`,
		isIdle: idleDelivery.isIdle,
		deliver: (text) => sendPersonaFollowUp(pi, text),
		canRun: canRunScript,
		observe: createProgramObserver({ ...programView, archive: scriptArchive, rows: scriptRows, cancel: (id) => { scripts?.cancel(id); } }),
	});
	const tracker = new AsyncRunTracker({ maxRetained: config.asyncRetain });
	results.track(tracker); // archive before ordinary notification, including synchronous launch failure
	// The premature-surrender counterweight rides the SAME kill switch as the by-hand nudge
	// (PI_PERSONA_NUDGE=off). The background completion follow-up goes through here, so "off" means
	// off there too, not just on the synchronous tool_result hook.
	const scanForSurrender = (text: string): string | undefined => (config.nudge ? persistenceNudge.scan(text) : undefined);
	// A run id that is neither live nor retained has two very different meanings: it never existed, or
	// its payload was evicted under retention pressure. Only the second deserves an explanation — and a
	// bare "no such run" for a result the supervisor was just TOLD to fetch is exactly the dead end
	// this distinction exists to prevent.
	function missingRunMessage(id: string, display: string | undefined): string {
		if (tracker.wasDropped(id)) {
			return (
				`Async run "${display}" settled, but its full payload is gone: more runs settled than the ${tracker.retention}-run retention bound keeps. ` +
				"Its summary is, or will be, in the completion follow-up. Use intercom { action:'results' } to find any saved terminal reference; read that ref without restarting work. Raise PI_PERSONA_ASYNC_RETAIN to retain more live handles."
			);
		}
		// Never existed, or ended with the session that launched it (a call-sign is not an address either):
		// list what does exist — running first, then the newest settled — so the next call can be right.
		const settled = tracker.list().filter((run) => run.status !== "running").reverse().sort((a, b) => (b.settledAt ?? 0) - (a.settledAt ?? 0));
		return (
			`No retained async run "${display}". Runs live only in the session that launched them (a restart, /new or reload ends them; collected results are evicted first once retention is full). ` +
			`Known runs: ${describeRuns([...tracker.running(), ...settled], { status: true })}. Use intercom { action:'results' } for retained terminal reports; historical run ids are not archive addresses.`
		);
	}
	// Turns the periodic peek from a poll into an exception signal: it surfaces a leg only when it
	// NEWLY crosses the stall window, so a healthy background run produces no wakeup at all.
	const peekWatcher = new PeekWatcher();
	const savedPlanRuns = new Map<string, { handoff: NonNullable<FlowOutcome["approvedPlan"]>; ctx: ExtensionContext; isCurrent: () => boolean }>();
	tracker.onComplete((run) => {
		// A completed fan-out leg keeps a bounded UI receipt until its batch settles; independent
		// runs leave immediately. Handles still close below, so a receipt never becomes a control.
		settleAsyncTreeNode(agentTree, run);
		steerRegistry.delete(`async:${run.id}`); // its steer handle is dead once it finishes
		stopRegistry.delete(`async:${run.id}`); // …and so is its stop handle
		stopRequested.delete(`async:${run.id}`);
		const saved = savedPlanRuns.get(run.id);
		savedPlanRuns.delete(run.id);
		if (disposed) return; // instance torn down — don't notify the next session or re-arm a cancelled timer
		if (saved && saved.isCurrent()) {
			if (tracker.running().length === 0) stopPeek();
			// The operator explicitly moved execution out of this session. Persist the normal
			// settlement here without starting another model turn on the old branch.
			pi.sendMessage({ customType: "pi-persona", content: renderCompletion([run], fenceUntrusted, scanForSurrender),
				display: true, details: buildSettlementDetails([run]) }, { triggerTurn: false });
			if (saved.handoff.open === "fresh" && canOpenPlanNow(saved.ctx, saved.handoff.planId)) {
				// Pi 1.7 constructs a real command context for an explicitly expanded slash command.
				// Only send our registered command: the plan receipt is runtime-owned, never worker text.
				const command = pi.getCommands().find(c => c.source === "extension" && /^plans(?::\d+)*$/.test(c.name) &&
					c.sourceInfo.path && resolve(c.sourceInfo.path) === resolve(fileURLToPath(import.meta.url)));
				if (command) pi.sendUserMessage(`/${command.name} ${saved.handoff.planId}`, { expandPromptTemplates: true });
				else saved.ctx.ui.notify(`Cannot open the plan automatically. Use the pi-persona plans command with receipt ${saved.handoff.planId}.`, "warning");
			}
			return;
		}
		// Immediate human feedback + one semantic completion. Explicit stops are informational,
		// while failures get an expandable TUI card (a toast elsewhere). Every result is still delivered.
		announceAsyncRunSettlement(
			run,
			lastCtx ? (message, level) => lastCtx?.ui.notify(message, level) : undefined,
			(settled) => { if (settled.delivery !== "companion") completionNotifier.notify(settled); },
			lastCtx?.hasUI && lastCtx.mode === "tui" ? (failed) => {
				const model = failed.result?.modelUsed ?? failed.model;
				const durationMs = failed.startedAt !== undefined && failed.settledAt !== undefined
					? Math.max(0, failed.settledAt - failed.startedAt) : undefined;
				const thinking = failed.result?.thinkingRequested, thinkingEffective = failed.result?.thinkingEffective;
				pi.appendEntry("pi-persona-run-failure", {
					id: failed.id, label: failed.label ?? failed.agent, agent: failed.agent,
					...(model ? { model } : {}), ...(durationMs !== undefined ? { durationMs } : {}),
					...(thinking ? { thinking } : {}), ...(thinkingEffective ? { thinkingEffective } : {}),
					error: failed.error ?? "(no detail)",
				} satisfies RunFailureEntry);
			} : undefined,
		);
		if (tracker.running().length === 0) stopPeek(); // no live runs → stop the idle peek
	});

	// Event wake (default on): a child's BLOCKING question (decision/interview) surfaces at once
	// as a follow-up so the free (async) supervisor can answer it via the `intercom` tool.
	bus.onMessage((env) => {
		telemetry?.publish("message.received", {
			id: env.id,
			channel: "intercom",
			from: env.from,
			to: env.to,
			kind: env.kind,
			status: "delivered",
			expectsReply: env.expectsReply,
			size: Buffer.byteLength(env.text, "utf8"),
		});
		if (!disposed && env.expectsReply) refreshSteeredAgentTelemetry();
		if (disposed || env.to !== SUPERVISOR || !env.expectsReply) return;
		// Only an ask can be replied to, so only an ask needs its sender remembered. Oldest first
		// out: a long session must not grow this without bound.
		if (telemetryAskSenders.size >= MAX_TRACKED_ASK_SENDERS) {
			const oldest = telemetryAskSenders.keys().next();
			if (!oldest.done) telemetryAskSenders.delete(oldest.value);
		}
		telemetryAskSenders.set(env.id, env.from);
		// Idle-gated so the ask reaches the (free) supervisor as a turn it can answer via the
		// intercom tool, rather than stranding mid-stream as a sticky follow-up.
		intercomNotifier.notify({
			askId: env.id,
			message: { from: env.fromLabel ?? env.from, text: env.text, id: env.id, kind: env.kind },
			text: `[pi-persona] sub-agent ${formatIntercomSender(env)} needs a ${sanitizeDisplayLabel(env.kind, "decision", 32)}:\n\n${fenceUntrusted(env.text)}\n\nAnswer with the intercom tool: { action: "reply", askId: "${sanitizeDisplayLabel(env.id, "ask")}", message: "…" }`,
		});
	});

	// Async-run watchdog: the fast PI_PERSONA_PEEK_MS cadence appends an operator-only card for a
	// newly-stalled or recovered leg and wakes the supervisor only for an unread message. The opt-in
	// PI_PERSONA_CHECKIN_MS cadence appends a durable operator-only status card; it does not start a
	// model turn. Bounded: unref'd, self-stops when no runs remain.
	let peekTimer: ReturnType<typeof setInterval> | undefined;
	// Last time an episode or routine card was surfaced, for the opt-in slow cadence.
	let lastPeekAt = 0;
	function stopPeek(): void {
		if (peekTimer) {
			clearInterval(peekTimer);
			peekTimer = undefined;
		}
	}
	function startPeek(): void {
		// Fast ticks and routine cards opt out independently. The carrier timer runs while EITHER is on
		// and ticks at the faster of the two (a disabled one is Infinity, so it never drives).
		const fastMs = config.peekEveryMs > 0 ? config.peekEveryMs : Number.POSITIVE_INFINITY;
		const checkMs = config.checkInEveryMs > 0 ? config.checkInEveryMs : Number.POSITIVE_INFINITY;
		const tickMs = Math.min(fastMs, checkMs);
		if (!Number.isFinite(tickMs) || peekTimer) return;
		lastPeekAt = Date.now(); // first routine check-in lands checkInEveryMs after the runs begin
		peekTimer = setInterval(() => {
			const runs = tracker.running();
			if (runs.length === 0) {
				stopPeek();
				return;
			}
			const now = Date.now();
			const waitingRuns = waitingAsyncRunIds();
			const fast = config.peekEveryMs > 0;
			const { stalled, recovered } = fast ? peekWatcher.poll(runs, now, STALL_FLAG_MS, waitingRuns) : { stalled: [], recovered: [] };
			const appendStatus = (content: string, kind: CheckInEntry["kind"]): void => {
				try {
					appendCheckInEntry(content, kind, runs);
				} catch (error) {
					const detail = compactInlineText(error instanceof Error ? error.message : String(error), { maxChars: 120 });
					const warning = `pi-persona: could not append async status entry${detail ? ` (${detail})` : ""}`;
					let shown = false;
					if (lastCtx?.hasUI) {
						try { lastCtx.ui.notify(warning, "warning"); shown = true; } catch { /* session may be tearing down */ }
					}
					if (!shown || process.env.PI_PERSONA_DEBUG) {
						try { process.stderr.write(`[pi-persona] ${warning}\n`); } catch { /* diagnostics must not block an actionable wake */ }
					}
				}
			};
			// Episode transitions replace a coincident routine card and restart its cadence. These
			// are observations for the operator, never model wakes or proof of useful work.
			if (stalled.length > 0) appendStatus(buildCheckIn(stalled, { now, stallMs: STALL_FLAG_MS, reason: "stall", waitingForSupervisor: waitingRuns }), "stall");
			if (recovered.length > 0) appendStatus(buildCheckIn(recovered, { now, stallMs: STALL_FLAG_MS, reason: "recovery" }), "recovery");
			const dueCheckIn = config.checkInEveryMs > 0 && now - lastPeekAt >= config.checkInEveryMs;
			if (stalled.length > 0 || recovered.length > 0) lastPeekAt = now;
			else if (dueCheckIn) {
				lastPeekAt = now;
				appendStatus(buildCheckIn(runs, { now, stallMs: STALL_FLAG_MS, waitingForSupervisor: waitingRuns }), "routine");
			}
			// A stall is operator-only (appended above) and never costs a model turn; unread non-ask
			// messages keep their actionable route.
			if (!canDeliverPersonaNotification(orchestrating, processingDeferredOrchestration, lastCtx?.isIdle() === true) || lastCtx?.hasPendingMessages() === true) return;
			if (!fast) return;
			try {
				deliverPendingNotes(bus, SUPERVISOR, (unread) => {
					sendPersonaFollowUp(pi, formatPendingNotes("[pi-persona]", unread), "pi-persona",
						buildCommunicationCardDetails("intercom", unread.map((message) => ({ from: message.fromLabel ?? message.from, text: message.text, id: message.id, kind: message.kind }))));
				});
			} catch { /* best-effort wake: the session may be tearing down */ }
		}, tickMs);
		peekTimer.unref?.();
	}

	// Cross-process broker (v0.5, spec B1-B7): on by default so MCP/worktree/child-engine
	// legs expose steer. Off (`PI_PERSONA_BROKER=off`) ⇒ `broker.ensure`/`adapterDeps` are never
	// called, so `deps.broker` stays undefined and the child engine spawns byte-identical to
	// pre-broker pi-persona. Lifecycle (lazy start, failure warning, doctor, teardown) lives in
	// `SupervisorBroker` — see `extension/broker-host.ts`.
	const broker = new SupervisorBroker({
		bus,
		supervisorHandle: SUPERVISOR,
		warn: (message) => {
			let shown = false;
			if (lastCtx?.hasUI) {
				try { lastCtx.ui.notify(message, "warning"); shown = true; } catch { /* session may be tearing down */ }
			}
			if (!shown || process.env.PI_PERSONA_DEBUG) process.stderr.write(`[pi-persona] ${message}\n`);
		},
	});
	function makeBrokerDeps(ctx: ExtensionContext): EngineAdapterBroker | undefined {
		const sessionId = ctx.sessionManager.getSessionId();
		return broker.adapterDeps(brokerEndpoint(sessionId));
	}

	const identity = installIdentity(pi, {
		capabilities: () => controller.capabilities,
		reservedNames: () => [...personas.flatMap((p) => [p.name, p.label]), ...agents.map((a) => a.name)],
		exocomActive: () => exocom.plane !== undefined,
		onChanged: (ctx) => {
			exocom.refreshIdentity();
			telemetry?.publish("instance.updated", exocom.currentTelemetryInstance(ctx));
		},
	});
	const exocom = installExocom(pi, {
		pi,
		identity,
		get config() { return config; },
		get controller() { return controller; },
		get lastCtx() { return lastCtx; },
		get disposed() { return disposed; },
		canDeliverNotifications: idleDelivery.isIdle,
		get telemetry() { return telemetry; },
		get delegationNudge() { return delegationNudge; },
		exocomArgs,
		userAgentDir,
	});
	/** One persona gesture includes selection, host axes, remembered choice and bus reconciliation.
	 * Resolve cycling/reloaded definitions only when this gesture reaches the controller's line. */
	function transitionPersona(ctx: ExtensionContext, select: () => Persona | undefined, remember: boolean): Promise<boolean> {
		if (disposed) return Promise.resolve(false);
		return controller.transition(select, async (persona) => {
			if (remember) persist(persona?.name);
			await exocom.onPersonaChanged(ctx);
		});
	}

	const innerBuildEngine = createBuildEngine(() => ({
		agents,
		contractDefs,
		controller,
		host,
		config,
		personaConfigs,
		lastCtx,
		workerSpineText,
		engineFactories,
		makeBrokerDeps,
		userAgentDir,
		childPiSettingsEnv,
		runLimits: RUN_LIMITS,
		bus,
		supervisorHandle: SUPERVISOR,
		resultArchive: () => results.archive,
		verificationShellPath: () => (pi.getSettings() as { shellPath?: string }).shellPath,
		canVerify: () => !disposed && pi.getActiveTools().includes("bash") && (!controller.capabilities || canCallTool(controller.capabilities, "bash")),
		onFallback: (info) => {
			try {
				lastCtx?.ui.notify(toastCause(`${info.agent}: ${info.from} failed, retrying on ${info.to}`, 120), "warning");
			} catch {
				/* cosmetic — a toast must never break a run */
			}
		},
	}));
	const childUsage = new ChildUsageLedger();
	const publishPersonaCost = (): void => {
		try {
			lastCtx?.ui.setStatus(PERSONA_COST_STATUS_KEY, formatPersonaCostStatus(childUsage.pending()));
		} catch {
			/* cosmetic — the status is best-effort */
		}
	};
	const buildEngine: typeof innerBuildEngine = (signal, onProgress, engOpts) => {
		const engine = innerBuildEngine(signal, onProgress, engOpts);
		return {
			run: async (spec, progress, sig, steer) => {
				const session = childUsage.session(); // a run settling after a session change is not this session's spend
				const result = await engine.run(spec, progress, sig, steer);
				childUsage.add(result.usage, session);
				publishPersonaCost();
				return result;
			},
		};
	};

	/**
	 * Every participant a run really spawns — roster members (inline ones included) plus the
	 * auxiliary actors its strategy declares — with the model each one resolves to.
	 */
	function runParticipants(ctx: ExtensionContext, opts: { strategy: string; params?: Record<string, unknown>; members: RosterMember[] }, persona = controller.activePersona?.name): ModelParticipant[] {
		return collectModelParticipants({
			members: opts.members,
			strategy: opts.strategy,
			...(opts.params ? { params: opts.params } : {}),
			...(persona ? { assigned: personaModels(personaConfigs, persona) } : {}),
			agentModel: (agent) => agents.find((a) => a.name === agent)?.model,
			...(ctx.model ? { sessionModel: `${ctx.model.provider}/${ctx.model.id}` } : {}),
		});
	}
	function launchParticipantSnapshot(ctx: ExtensionContext, participants: ModelParticipant[]): OrchestrationLaunchSnapshot {
		const persona = controller.activePersona?.name;
		const assignments = new Map<string, ModelParticipant>();
		for (const p of participants) if (!assignments.has(p.key)) assignments.set(p.key, p);
		const pending = ctx.hasUI && persona ? pendingParticipants([...assignments.values()], { prompted: promptedFor(persona, participants) }) : [];
		const mayChoose = pending.length > 0 && configuredModels(ctx).length > 1;
		return snapshotOrchestrationParticipants(participants, {
			agentThinking: (agent) => agents.find((a) => a.name === agent)?.thinking,
			childThinking: defaultChildThinking(config.childThinking, host.getThinkingLevel()),
			pendingKeys: new Set(mayChoose ? pending.map((p) => p.key) : []),
		});
	}
	function councilLaunchSnapshot(ctx: ExtensionContext, orch: OrchestrationGrammar): OrchestrationLaunchSnapshot {
		const strategy = resolveStrategyName(orch) ?? "strategy";
		const members = resolveOrchestrationMembers(orch, teams);
		const persona = controller.activePersona?.name;
		const participants = collectModelParticipantOccurrences({ strategy, members, ...(orch.params ? { params: orch.params } : {}),
			...(persona ? { assigned: personaModels(personaConfigs, persona) } : {}),
			agentModel: (agent) => agents.find((a) => a.name === agent)?.model,
			...(ctx.model ? { sessionModel: `${ctx.model.provider}/${ctx.model.id}` } : {}),
		});
		const snapshot = launchParticipantSnapshot(ctx, participants);
		const keys = rosterNodeKeys(members);
		let index = 0;
		return { participants: snapshot.participants.map((p) => {
			const occurrenceKey = p.param ? `param:${p.param}:${p.key}` : keys[index++] ?? p.key;
			return { ...p, key: occurrenceKey, label: p.param ? p.label : occurrenceKey };
		}) };
	}
	function flowLaunchSnapshot(ctx: ExtensionContext, spec: FlowSpec): OrchestrationLaunchSnapshot {
		return { participants: spec.phases.flatMap((phase) => {
			const orch: OrchestrationGrammar = { mode: "strategy", strategy: phase.strategy, roster: phase.roster ?? "", ...(phase.params ? { params: phase.params } : {}) };
			return councilLaunchSnapshot(ctx, orch).participants.map((p) => ({ ...p, key: `${phase.id}:${p.key}`, phase: phase.id }));
		}) };
	}

	/**
	 * Offer a model for each participant that nobody has chosen one for yet. A participant is
	 * skipped when a model is already assigned for it — an explicit inline member model, a saved
	 * per-persona assignment (role key or agent key), or the agent's own frontmatter model. A saved
	 * ref that is not currently authenticated is NOT re-asked either: that is a runtime recovery
	 * question (the SDK reroutes such a leg to the main model), not a reason to nag every session.
	 *
	 * Only a live UI ever sees a dialog (`ctx.hasUI`), and only when there is more than one
	 * authenticated model to choose between.
	 */
	async function ensurePersonaModels(ctx: ExtensionContext, participants: ModelParticipant[], signal: AbortSignal, rootId: string, tracked?: TrackedRun): Promise<void> {
		const scope = modelSelectionScope(ctx);
		if (!scope || !ctx.hasUI || signal.aborted) return;
		const missing = pendingParticipants(participants, { prompted: promptedFor(scope.persona, participants) });
		if (missing.length === 0) return;
		const available = configuredModels(ctx);
		if (available.length < 2) return; // automatic setup cannot diversify a single model
		// A tracked run parked at this picker is waiting on the OPERATOR: say so, or it reads "queued" and,
		// past the stall window, "possibly stuck".
		tracked?.onAwaiting("waiting for operator to pick models");
		agentTree.update(rootId, { detail: "waiting for operator to pick models" });
		try {
			const choose = async (): Promise<void> => {
				if (signal.aborted || !scope.isCurrent()) return;
				// A concurrent run may have assigned or dismissed these participants while this one waited.
				const assigned = personaModels(personaConfigs, scope.persona);
				const pending = pendingParticipants(participants, { prompted: promptedFor(scope.persona, participants) })
					.filter((p) => !assigned[p.key] && !assigned[p.agent]);
				const chosen = await choosePersonaModels(ctx, pending, available, scope, signal);
				if (!signal.aborted && chosen && Object.keys(chosen).length > 0) savePersonaModels(ctx, scope.persona, chosen);
			};
			// Every automatic setup shares the checkpoint dialog line, including commands and mandatory
			// orchestration. The run's stop closes the active picker or removes it from the line.
			await inGateLine(signal, undefined, choose);
		} finally {
			tracked?.onAwaiting(undefined);
			agentTree.update(rootId, { detail: "", lastAdvanceAt: Date.now() });
		}
	}

	type ModelSelectionScope = { persona: string; isCurrent(): boolean };
	function modelSelectionScope(ctx: ExtensionContext): ModelSelectionScope | undefined {
		const active = controller.activePersona;
		if (!active) return undefined;
		const sessionId = ctx.sessionManager.getSessionId();
		return { persona: active.name, isCurrent: () => !disposed && controller.activePersona === active &&
			lastCtx?.sessionManager.getSessionId() === sessionId };
	}

	/** An explicit user edit is allowed to replace defaults, unlike automatic first-run setup. */
	async function editPersonaModels(ctx: ExtensionContext, participants: ModelParticipant[], scope: ModelSelectionScope): Promise<void> {
		const editable = participants.filter((p) => p.source !== "inline");
		if (editable.length === 0) {
			ctx.ui.notify("persona models: no editable council participants (inline model pins are unchanged).", "info");
			return;
		}
		// Trust fresh availability here, not the discovery union with provisional catalog entries.
		const available = ctx.modelRegistry.getAvailable();
		if (available.length === 0) {
			ctx.ui.notify("persona models: no available models. Use /login, then retry /persona models.", "warning");
			return;
		}
		const chosen = await choosePersonaModels(ctx, editable, available, scope);
		if (!chosen) return;
		if (Object.keys(chosen).length === 0) {
			ctx.ui.notify("persona models: no model assignments changed; previous choices kept.", "info");
			return;
		}
		if (savePersonaModels(ctx, scope.persona, chosen)) {
			ctx.ui.notify(`persona models: updated ${Object.keys(chosen).length} model assignment(s) for "${scope.persona}"; applies to future runs.`, "info");
		}
	}

	/** UI adapter shared by setup and editing; callers own eligibility and availability policy. */
	async function choosePersonaModels(ctx: ExtensionContext, participants: ModelParticipant[], available: ModelPickerMetadata[], scope: ModelSelectionScope, signal?: AbortSignal): Promise<Record<string, string> | undefined> {
		const { persona } = scope;
		const options = orderModelRefs(available.map((m) => `${m.provider}/${m.id}`), ctx.model?.provider);
		const chosen: Record<string, string> = {};
		const addedPromptKeys = new Set<string>();
		try {
			for (const p of participants) {
				if (signal?.aborted) return;
				// Recorded BEFORE the prompt: a dismissal (or a picker that dies) must not be retried
				// for this session, exactly like an answer is not asked twice. Aborted setup discards
				// all its picks, so only its newly added markers are rolled back below.
				const promptKey = `${persona}\0${p.key}`;
				if (!promptedParticipants.has(promptKey)) addedPromptKeys.add(promptKey);
				promptedParticipants.add(promptKey);
				// Name the core's verticalization in the picker too: choosing a model for "the
				// Regulator" is a different judgement than choosing one for a bare "balthasar".
				// An auxiliary actor names the param that declared it ("arbiter judge").
				const purpose = corePurpose(p.agent);
				const role = p.param ? ` · ${p.param}` : "";
				// A participant label carries a role prompt (free prose from a team file or a
				// caller) — sanitised here so a title can never repaint the TUI or forge a row.
				const current = p.assigned && p.model ? ` · current: ${p.model}` : "";
				const title = compactInlineText(`Model for "${p.label}"${purpose ? ` (${purpose})` : ""}${role}  ·  ${persona}${current}`, { maxChars: 200 });
				// In the TUI: a searchable picker (type to filter) whose viewport follows the
				// selection — the built-in select can't scroll a hundreds-long provider list
				// usefully. Outside the TUI (RPC), fall back to the built-in select.
				let pick: string | undefined;
				let cancelPicker: (() => void) | undefined;
				let pickerRows = (): number => 24;
				try {
					pick = ctx.mode === "tui"
						? await ctx.ui.custom<string | undefined>(
								(tui, theme, keybindings, done) => {
									pickerRows = () => tui.terminal.rows;
									// custom() has no signal option: its factory's done callback owns dismissal.
									cancelPicker = () => done(undefined);
									if (signal?.aborted) cancelPicker();
									else signal?.addEventListener("abort", cancelPicker, { once: true });
									return new ModelPicker(tui, theme, title, options, ctx.model?.provider, (ref) => done(ref), {
										models: available,
										...(p.model !== undefined ? { currentRef: p.model } : {}),
										...(keybindings ? { keybindings } : {}),
									});
								},
								{ overlay: true, overlayOptions: () => windowOverlayOptions(pickerRows()) },
								)
						: await ctx.ui.select(title, options, signal ? { signal } : undefined);
				} finally {
					if (cancelPicker) signal?.removeEventListener("abort", cancelPicker);
				}
				if (signal?.aborted) return;
				if (!scope.isCurrent()) {
					ctx.ui.notify("persona models: persona or session changed; no assignments changed.", "warning");
					return;
				}
				if (pick && options.includes(pick)) chosen[p.key] = pick;
			}
		} catch {
			/* dismissed / no UI → fall back to the default model */
		} finally {
			if (signal?.aborted) for (const key of addedPromptKeys) promptedParticipants.delete(key);
		}
		if (signal?.aborted) return;
		if (!scope.isCurrent()) {
			ctx.ui.notify("persona models: persona or session changed; no assignments changed.", "warning");
			return;
		}
		return chosen;
	}

	function savePersonaModels(ctx: ExtensionContext, persona: string, chosen: Record<string, string>): boolean {
		// The picks are live for this session either way (the in-memory store is updated first), so
		// a save failure costs only PERSISTENCE — but silently swallowing it would re-prompt on every
		// future session with no hint that the assignment never landed.
		personaConfigs = withPersonaModels(personaConfigs, persona, chosen);
		try {
			savedSettings = patchPersonaSettings(settingsFile, { models: { [persona]: chosen } });
			personaConfigs = savedSettings.personas;
		} catch (err) {
			ctx.ui.notify(
				`pi-persona: could not save the model assignment for "${persona}" (${err instanceof Error ? err.message : String(err)}) — it applies to this session only.`,
				"error",
			);
			return false;
		}
		return true;
	}

	/** A core's declared verticalization ("Driver", "Critic") — the lens it argues from, so a
	 *  council reads as a set of ROLES rather than a set of names. Absent for an agent that declares
	 *  none, and the label simply omits it. */
	function corePurpose(agent: string): string | undefined {
		return agents.find((a) => a.name === agent)?.purpose;
	}

	/** The session's own model, for a strategy's main-only recovery of a member whose model broke
	 *  (`orchestration/model-retry.ts`). The GETTER is the live
	 *  one: a leg can fail minutes after the run started, and the main model may have changed since
	 *  the snapshot was taken — the legacy string stays alongside it for callers that want the
	 *  value the run started with. */
	function sessionModelDep(ctx: ExtensionContext): { sessionModel?: string; getSessionModel?: () => string | undefined } {
		const ref = (c?: ExtensionContext): string | undefined => {
			const model = (c ?? lastCtx)?.model;
			return model ? `${model.provider}/${model.id}` : undefined;
		};
		const snapshot = ref(ctx);
		return {
			...(snapshot ? { sessionModel: snapshot } : {}),
			getSessionModel: () => ref(ctx) ?? ref(),
		};
	}

	/** Capture at engine construction, after setup: queued legs retain that run's assignments. */
	function currentStrategyModels(ctx: ExtensionContext): StrategyModels {
		const persona = controller.activePersona?.name;
		return snapshotStrategyModels({ agents, ...(persona ? { assigned: personaModels(personaConfigs, persona) } : {}),
			...(ctx.model ? { sessionModel: `${ctx.model.provider}/${ctx.model.id}` } : {}),
			childThinking: defaultChildThinking(config.childThinking, host.getThinkingLevel()) });
	}
	function coreLabel(identity: AgentAttemptIdentity, key: string, metadata: StrategyLegMetadata): string {
		const short = shortModel(metadata.model);
		// `key` is the disambiguated node id (`agent` for a solo member, `agent · HINT` for a
		// roster-role one) — display that + what the core is FOR + the model, so a watcher reads the
		// council as roles rather than names, and three `reviewer` lenses still read distinctly.
		// A role member already carries its lens in the display key. The full attempt identity,
		// rather than that shortened label, decides whether a standing purpose would repeat it.
		const purpose = identity.role ? undefined : corePurpose(identity.agent);
		// `key` embeds the member's role HINT (derived from its role prompt), and `short` embeds a
		// model ref — both are dynamic, so the whole row is collapsed to one escape-free line.
		return compactInlineText([key, purpose, short].filter(Boolean).join(" · "), { maxChars: 120 });
	}

	/** Surface the SDK's main-model recovery in the UI: a broken member is re-run on the session's own
	 *  model rather than dropped from the council, and the operator deserves to see that switch.
	 *  Strictly cosmetic — a toast that throws must never corrupt a run's result. */
	function modelFallbackDep(ctx: ExtensionContext): { onModelFallback?: (info: { agent: string; from?: string; to: string; key: string }) => void } {
		return {
			onModelFallback: (info) => {
				if (!ctx.hasUI) return;
				try {
					ctx.ui.notify(compactInlineText(`${info.agent}: ${info.from ?? "its model"} failed, re-running on ${info.to}`, { maxChars: 120 }), "warning");
				} catch {
					/* cosmetic */
				}
			},
		};
	}

	// The SDK lifecycle callbacks that drive the unified tree for one strategy run rooted at
	// `rootId` — shared by /orchestrate, the council tool, and each flow phase. Seeds running
	// cores, flips ⏳ → ✓/✗ with usage, streams progress, and registers stop/steer handles.
	function strategyTreeDeps(rootId: string, models: StrategyModels, tracked?: TrackedRun) {
		return {
			onAgentStart: (_agent: string, abort: () => void, key: string) => {
				stopRegistry.set(`${rootId}/${key}`, abort);
			},
			onAgentSteerable: (_agent: string, steer: SteerFn, key: string) => {
				steerRegistry.set(`${rootId}/${key}`, steer);
			},
			onAgentStatus: (_agent: string, st: AgentStatus, result: AgentResult | undefined, nodeKey: string, identity: AgentAttemptIdentity) => {
				const id = `${rootId}/${nodeKey}`;
				const metadata = strategyLegMetadata(identity, models, result);
				if (st === "running") {
					// detail "" clears the seeded "queued" marker — this core is actually live now.
					// Stamp the clock here too: the seed's stamp (from AgentTree.add's upsert) is queue
					// time, not run time, so a queued leg would otherwise show elapsed time it never
					// spent running and could raise a false stall badge once it goes live.
					const now = Date.now();
					agentTree.add({ id, label: coreLabel(identity, nodeKey, metadata), parentId: rootId, status: "running", kind: "subagent", ...metadata, detail: "", output: "", chat: undefined, usage: undefined, startedAt: now, lastAdvanceAt: now });
					return;
				}
				stopRegistry.delete(id);
				steerRegistry.delete(id);
				const patch: AgentNodePatch = { status: st, ...metadata };
				if (result) {
					patch.usage = result.usage;
					patch.detail = result.error ?? formatUsage(result.usage);
					if (result.output || result.structured) patch.output = compactMemberResult(result);
					// Settle stamp: only a REAL terminal observation, never an invention. While the run
					// stays up (siblings still going) the row honestly reads `xh→h`; once the run ends the
					// removal makes it a one-frame flash. effortTag renders the divergence only when the
					// requested side exists and differs, so an unstamped request shows nothing extra.
				}
				agentTree.add({ id, label: coreLabel(identity, nodeKey, metadata), parentId: rootId, ...patch });
			},
			onAgentProgress: (_agent: string, p: AgentProgress, key: string) => {
				const id = `${rootId}/${key}`;
				if (p.toolEvent) publishAgentTool(id, p.toolEvent);
				const now = Date.now();
				agentTree.update(id, progressPatch(p, now));
				// Child engine events refresh liveness, not proof of useful work; repaint alone never advances it.
				agentTree.update(rootId, { lastAdvanceAt: now });
				tracked?.onProgress(id, p); // …and the tracked run's own clock and token total, if it has one
			},
		};
	}

	function strategySpawnGate(): { canSpawn?: (agent: string) => boolean } {
		const caps = controller.capabilities;
		return caps ? { canSpawn: (agent) => canDelegateTo(caps, agent) } : {};
	}

	/** The tree root and run-level stop of one visible run. A tracked run (the `council`/`flow` tools) arrives
	 *  with both: `async:<runId>` and the signal its stop key aborts. Anything else (a mandated orchestration,
	 *  `/orchestrate`, `/flow`) is rooted here and registers its OWN stop under the root's id, so `stopAgent`,
	 *  the overlay's `canStop` and shutdown reach the whole run — Pi's `ctx.signal` is undefined while the agent
	 *  is idle, which is exactly when those run, so there is no host signal to lean on. `live` is what going
	 *  live adds to the root row: a tracked root already exists, "queued", and restarts its clock here. */
	function visibleRoot(prefix: string, tracked: TrackedRun | undefined): { rootId: string; signal: AbortSignal; live: AgentNodePatch } {
		if (tracked) {
			const now = Date.now();
			return { rootId: tracked.rootId, signal: tracked.signal, live: { detail: "", startedAt: now, lastAdvanceAt: now } };
		}
		const ac = new AbortController();
		const rootId = nextRootId(prefix);
		stopRegistry.set(rootId, () => ac.abort());
		return { rootId, signal: ac.signal, live: {} };
	}

	// Run a persona strategy with the unified tree wired in: assign models on first run,
	// seed the roster (cores show by name at once), flip ⏳ → ✓/✗ live, clear when done.
	async function runStrategyVisible(
		ctx: ExtensionContext,
		orch: OrchestrationGrammar,
		task: string,
		idPrefix: string,
		tracked?: TrackedRun,
	) {
		const label = resolveStrategyName(orch) ?? "strategy";
		const roster = resolveOrchestrationMembers(orch, teams);
		const participants = runParticipants(ctx, { strategy: label, ...(orch.params ? { params: orch.params } : {}), members: roster });
		results.activate(ctx);
		const { rootId, signal, live } = visibleRoot(`${idPrefix}:${label}`, tracked);
		const capture = results.bind(rootId);
		// Only the top-level UNTRACKED root carries an origin run id (`untrackedRootRunId`), so the
		// persona-cost rebuild counts its aggregate once; a tracked run's own tracker record does that.
		const finish = (result: AgentResult): AgentResult => {
			if (!tracked) result.resultReceipt = capture("root", result, { label, originRunId: untrackedRootRunId() });
			return result;
		};
		const onAgentResult = (result: AgentResult, key: string): void => { result.resultReceipt = capture(`leg:${key}`, result); };
		agentTree.add({ id: rootId, label, status: "running", kind: "council", ...live });
		try {
			await ensurePersonaModels(ctx, participants, signal, rootId, tracked);
			if (signal.aborted) {
				agentTree.update(rootId, { status: "stopped" });
				const cancelled: AgentResult = { agent: label, output: "cancelled before orchestration started", usage: emptyUsage(), ok: false, error: "cancelled", failureKind: "abort" };
				return finish(cancelled);
			}
			const models = currentStrategyModels(ctx);
			const engine = buildEngine(signal, undefined, { providerFallback: false, async: tracked?.background === true });
			// Seed the whole roster at once (cores show by name immediately); "queued" until the
			// engine actually starts each one — an honest view under the concurrency limit.
			const seedKeys = rosterNodeKeys(roster);
			roster.forEach((m, i) => {
				const identity = agentAttemptIdentity(rosterSpec(m));
				const key = seedKeys[i] ?? identity.agent;
				const metadata = strategyLegMetadata(identity, models);
				agentTree.add({ id: `${rootId}/${key}`, label: coreLabel(identity, key, metadata), parentId: rootId, status: "running", kind: "subagent", ...metadata, detail: "queued" });
			});
			// The signal goes to the STRATEGY as well as the engine: a multi-round strategy checks it
			// cooperatively between rounds, so an aborted run stops convening instead of running every
			// remaining round against an already-cancelled engine (docs/STRATEGIES.md).
			const result = await runPersonaStrategy(orch, task, { engine, teams, limits: RUN_LIMITS, ...sessionModelDep(ctx), signal, ...strategyTreeDeps(rootId, models, tracked), onAgentResult, ...strategySpawnGate(), ...modelFallbackDep(ctx) });
			agentTree.update(rootId, { status: signal.aborted ? "stopped" : result?.ok === false ? "failed" : "done" });
			return finish(result ?? { agent: label, output: "", ok: false, usage: emptyUsage(), error: "No strategy result", failureKind: "contract" });
		} catch (error) {
			finish({ agent: label, output: "", ok: false, usage: emptyUsage(), error: error instanceof Error ? error.message : String(error), failureKind: signal.aborted ? "abort" : "agent" });
			agentTree.update(rootId, { status: signal.aborted ? "stopped" : "failed" });
			throw error;
		} finally {
			clearStops(rootId);
			clearSteers(rootId);
			agentTree.remove(rootId);
		}
	}

	// ── flows (v0.5): a DAG over strategies, discovered as *.flow.json ────────────
	const flowDirs = (cwd: string): string[] => catalogLayers(cwd, "flows").map(layer => layer.path);
	// A flow name comes from the model, the operator or a persona file: only a bare file stem may select
	// a flow, so `..`, separators or a drive prefix can never reach a *.flow.json outside these dirs.
	// The catalog applies the same rule, so it never lists a name the loader refuses.
	const isFlowName = (name: string): boolean => name !== "" && !/[\\/:\0]/.test(name) && !name.includes("..");
	function listFlows(cwd: string): string[] {
		const names = new Set<string>();
		for (const dir of flowDirs(cwd)) {
			try {
				for (const f of readdirSync(dir)) {
					const name = f.endsWith(".flow.json") ? f.slice(0, -".flow.json".length) : "";
					if (isFlowName(name)) names.add(name);
				}
			} catch {
				/* dir absent */
			}
		}
		return [...names].sort();
	}
	function loadFlow(cwd: string, name: string): ReturnType<typeof parseFlow> | undefined {
		if (!isFlowName(name)) return undefined;
		// Later dirs win (project > user > builtin) — keep the last readable file's content.
		let found: string | undefined;
		for (const dir of flowDirs(cwd)) {
			try {
				found = readFileSync(join(dir, `${name}.flow.json`), "utf8");
			} catch {
				/* not here */
			}
		}
		if (found === undefined) return undefined;
		return parseFlow(found);
	}
	// Installed flows with what a chooser needs: the description and whether a checkpoint pauses
	// for a human. An unparseable file stays a bare name (running it reports the parse error).
	function flowCatalog(cwd: string): BriefFlow[] {
		return listFlows(cwd).map((name): BriefFlow => {
			const parsed = loadFlow(cwd, name);
			const flow = parsed?.ok ? parsed.flow : undefined;
			return {
				name,
				...(flow?.description ? { description: flow.description } : {}),
				...(flow?.phases.some((p) => p.gate) ? { gated: true } : {}),
			};
		});
	}

	// Pi's extension selector is ONE slot: a second concurrent `ctx.ui.select` displaces the first without ever
	// resolving it, orphaning a run behind a prompt nobody can see. Background model setup and flow checkpoints
	// share this line, so their prompts open one at a time in arrival order. A stopped run leaves it at once.
	let gateLine: Promise<unknown> = Promise.resolve();
	function inGateLine<T>(signal: AbortSignal, stopped: T, open: () => Promise<T>): Promise<T> {
		const turn = gateLine.then(() => (signal.aborted ? stopped : open()));
		gateLine = turn.catch(() => undefined);
		let onAbort: (() => void) | undefined;
		const left = new Promise<T>((resolve) => {
			if (signal.aborted) resolve(stopped);
			else {
				onAbort = () => resolve(stopped);
				signal.addEventListener("abort", onAbort, { once: true });
			}
		});
		return Promise.race([turn, left]).finally(() => {
			if (onAbort) signal.removeEventListener("abort", onAbort);
		});
	}

	function checkFlowDefinition(spec: FlowSpec): ReturnType<typeof verifyFlowRefs> {
		const refs = verifyFlowRefs(spec, { strategies: strategyNames(), teams: new Set(Object.keys(teams)) });
		if (!refs.ok) return refs;
		for (const phase of spec.phases) {
			const error = validateRequiredParams(phase.strategy, phase.params ?? {});
			if (error) return { ok: false, error, phaseId: phase.id };
		}
		return refs;
	}

	// Run a flow's DAG with the unified tree (phases as nodes, cores beneath) + journaled
	// resume: a prior run's journal (keyed by flow + task + cwd) skips already-done phases; the
	// journal is cleared on a fully-successful run.
	async function runFlowVisible(ctx: ExtensionContext, spec: FlowSpec, baseTask: string, tracked?: TrackedRun, command = false): Promise<SavedFlowOutcome> {
		const owner = results.activate(ctx);
		const branch = spec.phases.some(p => p.gate === "plan") ? ctx.sessionManager?.getLeafId() : null;
		const onOriginalBranch = () => !disposed && results.archive === owner && (branch == null || ctx.sessionManager.getBranch().some(entry => entry.id === branch));
		const capture = results.bind(`flow:${randomUUID()}`);
		const finish = (outcome: FlowOutcome): SavedFlowOutcome => {
			if (tracked) return outcome;
			const result: AgentResult = { agent: `flow ${spec.name}`, output: outcome.output, ok: outcome.ok, usage: sumUsage(Object.values(outcome.results).map((result) => result.usage)), ...(outcome.error ? { error: outcome.error } : {}), ...(outcome.failureKind ? { failureKind: outcome.failureKind } : {}) };
			return { ...outcome, resultReceipt: capture("root", result, { originRunId: untrackedRootRunId(), status: outcome.stoppedAtGate || outcome.cancelled ? "stopped" : outcome.ok ? "done" : "failed" }) };
		};
		const flowTeams = teams;
		const refs = checkFlowDefinition(spec);
		if (!refs.ok) {
			return finish({
				ok: false,
				results: {},
				output: `Flow failed at phase ${JSON.stringify(refs.phaseId)}: ${refs.error}`,
				error: refs.error,
				failedPhase: refs.phaseId,
				failureKind: "contract",
			});
		}
		const hash = flowRunHash(spec, baseTask, ctx.cwd);
		const journalDir = join(personaDataDir(), "flows");
		const journalPath = join(journalDir, journalFileName(spec)); // encodes the name — any name is storable

		// Preflight: every participant the flow's phases will spawn — roster members AND the
		// auxiliary actors each phase's strategy declares (an arbiter, a synthesiser) — resolved
		// once, up front, so the whole run's models are settled before the first leg starts.
		const phasePlans = new Map(
			spec.phases.map((phase) => {
				const members = resolveOrchestrationMembers(phase.roster ? { roster: phase.roster } : {}, flowTeams);
				const participants = runParticipants(ctx, { strategy: phase.strategy, ...(phase.params ? { params: phase.params } : {}), members });
				return [phase.id, { members, participants }] as const;
			}),
		);
		const { rootId: flowRoot, signal, live } = visibleRoot(`flow:${spec.name}`, tracked);
		agentTree.add({ id: flowRoot, label: `flow ${spec.name}`, status: "running", kind: "flow", ...live });
		const journal = claimFlowJournal(journalDir, hash);
		let journalDrain: Promise<unknown> | undefined;
		try {
			if (journal.status === "busy") {
				const error = `Flow "${spec.name}" is already running or starting for this task and project.`;
				agentTree.update(flowRoot, { status: "failed", detail: error });
				return finish({ ok: false, results: {}, output: error, error, failureKind: "limit" });
			}
			const resume = journal.status === "owned" ? readJournal(journalPath, hash, spec.phases) : {};
			const writeCheckpoint = journalWriter(journalPath);
			let reportedJournalFailure = false;
			await ensurePersonaModels(ctx, spec.phases.flatMap((p) => phasePlans.get(p.id)?.participants ?? []), signal, flowRoot, tracked);
			if (signal.aborted) {
				agentTree.update(flowRoot, { status: "stopped" });
				return finish({ ok: false, results: {}, output: "cancelled before flow started", error: "cancelled", failureKind: "abort", cancelled: true });
			}
			for (const p of spec.phases) {
				const pid = `${flowRoot}/${p.id}`;
				const resumed = Object.hasOwn(resume, p.id);
				const node: AddNodeInput = { id: pid, label: `${p.id} · ${p.strategy}`, parentId: flowRoot, status: resumed ? "done" : "running", kind: "phase" };
				if (resumed) node.detail = "resumed";
				agentTree.add(node);
			}
			// The run limits bound the whole invocation: every phase draws on one child count, one token
			// total and one maxConcurrency gate. A resume is a new invocation with a fresh budget.
			const budget = createRunBudget(RUN_LIMITS);
			let outcome = await runFlow(spec, baseTask, {
				hash,
				resume,
				signal,
				// Reference handoff: a resume rebuilds a done phase's body from the owning session's
				// terminal archive (inline mode keeps its historical inline-only resume).
				...(spec.handoff === "reference" ? { readArchivedResult: (ref: string) => {
					const archive = results.archive;
					return archive ? readArchivedBody(archive, ref) : { ok: false as const, error: "terminal result archive unavailable" };
				} } : {}),
				...(journal.status === "owned" ? {
					journal: (entry) => {
						if (writeCheckpoint(entry) || reportedJournalFailure) return;
						reportedJournalFailure = true;
						const warning = `Flow "${spec.name}" could not save checkpoint "${entry.phase}". A later resume may repeat work.`;
						if (ctx.hasUI) ctx.ui.notify(warning, "warning");
						else process.stderr.write(`${warning}\n`);
					},
					onJournalDrain: (settled: Promise<unknown>) => { journalDrain = settled; },
				} : {}),
				onPhase: (id, status, result) => {
					const patch: { status: AgentNodeStatus; output?: string; detail?: string } = {
						status: status === "running" ? "running" : status === "done" ? "done" : "failed",
					};
					if (result?.output) patch.output = result.output;
					if (result?.error) patch.detail = result.error;
					agentTree.update(`${flowRoot}/${id}`, patch);
				},
				runPhase: async ({ phase, task, resultRefs }) => {
					const pid = `${flowRoot}/${phase.id}`;
					const plan = phasePlans.get(phase.id) ?? { members: [], participants: [] };
					const roster = plan.members;
					const seedKeys = rosterNodeKeys(roster);
					const models = currentStrategyModels(ctx);
					// Pin reference grants at the engine seam, beside the same frozen model selection
					// used for phase seeds and live attempts. Strategies cannot enlarge these grants.
					const phaseEngine = spec.handoff === "reference"
						? withResultRefs(buildEngine(signal, undefined, { providerFallback: false, async: tracked?.background === true }), resultRefs)
						: buildEngine(signal, undefined, { providerFallback: false, async: tracked?.background === true });
					roster.forEach((m, i) => {
						const identity = agentAttemptIdentity(rosterSpec(m));
						const key = seedKeys[i] ?? identity.agent;
						const metadata = strategyLegMetadata(identity, models);
						agentTree.add({ id: `${pid}/${key}`, label: coreLabel(identity, key, metadata), parentId: pid, status: "running", kind: "subagent", ...metadata, detail: "queued" });
					});
					const orch: OrchestrationGrammar = { mode: "strategy", strategy: phase.strategy, params: phase.params ?? {} };
					if (phase.roster) orch.roster = phase.roster;
					const r = await runPersonaStrategy(orch, task, {
						engine: phaseEngine,
						teams: flowTeams,
						budget,
						...sessionModelDep(ctx),
						signal, // cooperative per-round abort inside the phase's strategy, not just the engine
						...strategyTreeDeps(pid, models, tracked),
						onAgentResult: (result, key) => { result.resultReceipt = capture(`phase:${phase.id}:leg:${key}`, result); },
						...strategySpawnGate(),
						...modelFallbackDep(ctx),
					});
					const result = r ?? { agent: phase.id, output: `unknown strategy: ${phase.strategy}`, usage: emptyUsage(), ok: false, error: "unknown strategy" };
					result.resultReceipt = capture(`phase:${phase.id}:root`, result);
					return result;
				},
				// Checkpoint gate: only an explicit interactive approval may release dependents.
				// Headless, dismissal, and UI failure all reject: a human checkpoint is a safety
				// boundary, never an informational prompt. Approval is journaled for resume.
				approveGate: async (phase, result, inheritedNotes) => {
					if (!ctx.hasUI) return false;
					const next = spec.phases.filter((p) => p.needs?.includes(phase.id));
					// The run is the OPERATOR's to release here, not the model's: say so on the tree row and, for a
					// tracked run, on its peek line — silence at a modal is neither a stall nor a reason to wake anyone.
					const waiting = `waiting for operator at checkpoint ${phase.id}`;
					agentTree.update(flowRoot, { detail: waiting });
					tracked?.onAwaiting(waiting);
					try {
						// Reject first: a stray Enter on the default row fails closed. The run signal dismisses
						// the prompt, so a stopped flow is not held open by a question nobody will answer.
						if (phase.gate === "plan") return await inGateLine(signal, false, () => reviewPlanCheckpoint(ctx, {
							flow: spec.name, phase: phase.id, next, task: baseTask, output: result.output, inheritedNotes, signal, canOpen: command || tracked?.background === true, isCurrent: onOriginalBranch,
						}));
						const pick = await inGateLine(signal, undefined, () =>
							ctx.ui.select(gateReviewText({ flow: spec.name, phase: phase.id, next, output: result.output }), ["Reject", "Approve"], { signal, blockedKind: "permission" }),
						);
						return pick === "Approve";
					} catch {
						return false;
					} finally {
						tracked?.onAwaiting(undefined);
						agentTree.update(flowRoot, { detail: "", lastAdvanceAt: Date.now() });
					}
				},
			});
			if (outcome.ok && journal.status === "owned" && !clearJournal(journalPath, hash)) {
				const error = "Flow phases completed, but the saved checkpoints could not be cleared. A later invocation may resume them.";
				outcome = { ...outcome, ok: false, error, failureKind: "contract", output: [outcome.output, error].filter(Boolean).join("\n\n") };
			}
			// A rejected checkpoint is a pause the operator chose, not a failure (same call as the flow tool).
			const disposition = flowDisposition(outcome);
			agentTree.update(flowRoot, { status: disposition === "failed" && signal.aborted ? "stopped" : disposition });
			if (outcome.operatorNotes && tracked?.background && !disposed && !signal.aborted) {
				// A final checkpoint has no next worker. Its note is the operator's own text, so it travels apart
				// from the report, which is fenced as untrusted worker output: queued here for the turn that
				// reads a background completion, and placed beside the report by every other caller.
				try {
					pi.sendMessage({ customType: "pi-persona", display: false,
						content: `The operator approved flow ${JSON.stringify(compactInlineText(spec.name, { maxChars: 64 }))} with these instructions, which apply to its report:\n\n${outcome.operatorNotes}` }, { deliverAs: "nextTurn" });
				} catch { /* a host that cannot queue the note must not fail the flow */ }
			}
			const parked = flowParked(outcome) ? outcome.approvedPlan : undefined;
			if (tracked?.background && parked && !disposed && !signal.aborted) {
				savedPlanRuns.set(tracked.rootId.slice("async:".length), { handoff: parked, ctx, isCurrent: () => !signal.aborted && onOriginalBranch() });
			}
			const finished = finish(outcome);
			if (!tracked && !command && parked && !disposed) appendFlowResult(spec.name, finished);
			return finished;
		} catch (error) {
			finish({ ok: false, results: {}, output: "", error: error instanceof Error ? error.message : String(error), failureKind: signal.aborted ? "abort" : "agent" });
			agentTree.update(flowRoot, { status: signal.aborted ? "stopped" : "failed" });
			throw error;
		} finally {
			if (journal.status === "owned") {
				if (journalDrain) void journalDrain.then(journal.release, journal.release);
				else journal.release();
			}
			clearStops(flowRoot);
			clearSteers(flowRoot);
			agentTree.remove(flowRoot);
		}
	}

	function hasPendingSessionWork(): boolean {
		const sessionId = exocom.sessionId;
		return Boolean(disposed || orchestrating || processingDeferredOrchestration ||
			pendingOrchestration || deferredOrchestrations.length || tracker.running().length ||
			bus.hasPending(SUPERVISOR) || completionNotifier.peekPending().length || intercomNotifier.peekPending().length ||
			timerNotifier.peekPending().length || monitors?.pendingCount() || scripts?.pendingCount() ||
			exocom.notifier?.peekPending().length || exocom.waitNotifier?.peekPending().length ||
			(sessionId && exocom.ledgerState().asks.some(ask => ask.from_session === sessionId || ask.to_session === sessionId)));
	}

	/** A new Pi session ends the old session's workers and wake sources. Keep independently
	 *  owned work alive; the persisted plan can be opened as soon as the operator is ready. */
	function canOpenPlanNow(ctx: ExtensionContext, id: string): boolean {
		if (disposed) return false;
		const busy = !ctx.isIdle() || ctx.hasPendingMessages() || idleCompaction?.busy || stopRegistry.size ||
			bus.pendingAskIdsTo(SUPERVISOR).length || hasPendingSessionWork();
		if (busy) ctx.ui.notify(`This session still has active work or pending messages. Open the saved plan when ready with ${id ? `/plans ${id}` : "/plans"}.`, "warning");
		return !busy;
	}

	async function runCommandFlow(ctx: ExtensionCommandContext, spec: FlowSpec, task: string): Promise<void> {
		const outcome = await runFlowVisible(ctx, spec, task, undefined, true);
		appendFlowResult(spec.name, outcome);
		const handoff = outcome.approvedPlan;
		if (handoff?.open === "fresh" && canOpenPlanNow(ctx, handoff.planId)) {
			try { await openApprovedPlan(ctx, handoff.planId); }
			catch (error) { ctx.ui.notify(`Could not open the saved plan. ${compactInlineText(String(error))} Retry with /plans ${handoff.planId}.`, "error"); }
		}
	}

	// Discovery is acquired once per base model/session. Repeated turns and nudges reuse it;
	// explicit discovery/refresh replaces it. Execution preflights still consult the live registry.
	let modelCatalog: { key: string; models: ModelCostMetadata[]; candidates: string | undefined } | undefined;
	function modelCatalogKey(ctx: ExtensionContext): string {
		return `${ctx.sessionManager.getSessionId()}\0${ctx.model?.provider ?? ""}\0${ctx.model?.id ?? ""}`;
	}
	async function refreshModelCatalog(ctx: ExtensionContext, signal: AbortSignal) {
		// Pi contexts have live getters: capture before awaiting so an old refresh cannot
		// discard the snapshot acquired after a session or base-model switch.
		const key = modelCatalogKey(ctx);
		try {
			return await ctx.modelRegistry.refresh({ signal });
		} finally {
			// A failed/aborted refresh may still have updated some providers.
			if (modelCatalog?.key === key) modelCatalog = undefined;
		}
	}
	function canDiscoverModels(): boolean {
		const caps = controller.capabilities;
		return pi.getActiveTools().includes("models") && (!caps || canCallTool(caps, "models"));
	}
	function currentModelCatalog(ctx: ExtensionContext, refresh = false) {
		const key = modelCatalogKey(ctx);
		if (refresh || modelCatalog?.key !== key) {
			const models = configuredModels(ctx);
			modelCatalog = { key, models, candidates: renderNudgeModels(models, ctx.model) };
		}
		return modelCatalog;
	}

	// Default discovery stays near the base model; explicit searches keep the full eligible catalog.
	function searchModels(ctx: ExtensionContext, query?: string): { lines: string[]; total: number; capped: boolean; shortlist: boolean } {
		const session = ctx.model?.provider;
		const isSession = (ref: string): boolean => session !== undefined && ref.startsWith(`${session}/`);
		const catalog = currentModelCatalog(ctx, true).models;
		const metadata = new Map(catalog.map((m) => [`${m.provider}/${m.id}`, m]));
		const tiers = modelCostTiers(catalog, shortlistModels(catalog, undefined, Number.MAX_SAFE_INTEGER));
		const shortlist = !query?.trim();
		const all = catalog.map((m) => `${m.provider}/${m.id}`);
		const filtered = orderModelCandidates(filterModels(all, query ?? "").map((ref) => metadata.get(ref)!), ctx.model).map((m) => `${m.provider}/${m.id}`);
		const cap = 40;
		const shown = shortlist
			? recommendModels(catalog, ctx.model, cap).map((m) => `${m.provider}/${m.id}`)
			: filtered.slice(0, cap);
		const self = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined;
		const lines = shown.map((r) => `${isSession(r) ? "★ " : "  "}${r} ${modelCandidateDetails(metadata.get(r)!, tiers.get(r))}${r === self ? " (you)" : ""}`);
		return { lines, total: filtered.length, capped: filtered.length > lines.length, shortlist };
	}

	// The per-turn delegation brief (core/brief.ts): live roster + standing hand-off default,
	// appended to the TAIL of the system prompt each turn — where a decayed top-of-prompt
	// persona line has no force, and regenerated from the live registry so it cannot desync.
	// Capability-aware: a persona that denies `delegate` gets none, and the agent list is
	// filtered to the persona's allowed targets.
	/** The installed agents the active capabilities allow as delegate targets (all, with no persona). */
	function delegateTargets(): AgentConfig[] {
		const caps = controller.capabilities;
		return caps ? agents.filter((a) => canDelegateTo(caps, a.name)) : agents;
	}

	function delegationBrief(ctx: ExtensionContext): string | undefined {
		const caps = controller.capabilities;
		if (caps && !canFanOut(caps)) return undefined;
		const targets = delegateTargets();
		const delegation = controller.activePersona?.delegation;
		const canListModels = canDiscoverModels();
		const candidates = canListModels && ctx.model ? currentModelCatalog(ctx).candidates : undefined;
		const teamAgents: Record<string, string[]> = {};
		for (const [name, members] of Object.entries(teams)) teamAgents[name] = members.map((m) => rosterSpec(m).agent);
		return buildDelegationBrief({
			agents: targets.map((a) => ({
				name: a.name,
				...(a.description ? { description: a.description } : {}),
				...(a.tools ? { tools: a.tools } : {}),
				...(a.excludeTools ? { excludeTools: a.excludeTools } : {}),
				...(a.mcp ? { mcp: true } : {}),
				...(a.isolation ? { isolation: a.isolation } : {}),
			})),
			teams: teamAgents,
			// Methods are only taught to a persona that can call them: an allowlist without `council`/`flow` is not
			// told to convene one (the call would be refused by the capability gate).
			flows: !caps || canCallTool(caps, "flow") ? flowCatalog(ctx.cwd) : [],
			...(caps && !canCallTool(caps, "council") ? { council: false } : {}),
			canListModels,
			...(candidates ? { modelCandidates: candidates } : {}),
			standing: controller.activePersona !== undefined,
			// Interactive sessions ALWAYS delegate in the background; headless (`pi -p`) always
			// blocks (the single turn must carry the result) — mirror that in the copy.
			background: ctx.hasUI === true,
			...(delegation?.preferDirect ? { preferDirect: true } : {}),
			...(delegation?.requireBrief !== undefined ? { requireBrief: delegation.requireBrief } : {}),
			...(delegation?.outputContract ? { outputContract: delegation.outputContract } : {}),
			...(delegation?.requireDisjointWrites !== undefined ? { requireDisjointWrites: delegation.requireDisjointWrites } : {}),
			...(delegation?.requireFreshVerification !== undefined ? { requireFreshVerification: delegation.requireFreshVerification } : {}),
			// The FULL registry count (pre capability-filter): lets the brief tell "nothing installed
			// yet (seed)" from "this persona's allowlist filtered every target away (widen it)" when
			// `targets` came back empty — otherwise a restrictive persona gets the fresh-install lie.
			installedCount: agents.length,
		});
	}

	// `resolveStrategyName` fails loudly on a grammar that names a MODE without naming what to run
	// (`mode: strategy` with no `strategy:`, `mode: flow` with no `flow:`) — a persona-file error,
	// not a runtime one. Every entry point that calls it as a guard renders this instead of letting
	// it propagate out of a hook or command handler. Bounded: a toast or a stderr line, one line.
	function personaGrammarError(err: unknown): string {
		const who = controller.activePersona?.name ?? "(none)";
		return toastCause(`pi-persona: persona "${who}" has an invalid orchestration — ${err instanceof Error ? err.message : String(err)}`, 300);
	}

	/** The latest `git --version` probe, refreshed by every /doctor. The settings page's synchronous
	 *  diagnostics reuse it rather than spawning git themselves. */
	let gitProbeLine: string | undefined;
	const shownToolAdvisories = new Set<string>();
	let advisorySessionId: string | undefined;

	function toolPreferenceReport() {
		const { defaultTools } = pi.getSettings();
		const preferredTools = controller.activePersona?.preferredTools;
		if (!preferredTools && !defaultTools?.length) return {};
		const caps = controller.capabilities;
		const { applicablePreferences, active, missingDefaults } = resolveToolPreferences({
			defaultTools,
			tools: pi.getAllTools(),
			active: pi.getActiveTools(),
			platform: process.platform,
			argv: process.argv,
			allows: (name) => !caps || canCallTool(caps, name),
			...(preferredTools ? { preferredTools } : {}),
			ownExtensionPath: fileURLToPath(import.meta.url),
		});
		return {
			summary: applicablePreferences && `preferred tools: ${applicablePreferences.join(", ") || "none"} (active: ${active.join(", ") || "none"})`,
			advisory: missingDefaults.length ? `${applicablePreferences ? "preferred" : "native"} tools inactive. Add ${missingDefaults.map(name => `+${name}`).join(", ")} to Pi's defaultTools to enable them.` : undefined,
			key: [...missingDefaults].sort().join(","),
		};
	}

	function takeToolAdvisory(ctx: ExtensionContext, selection = false): string | undefined {
		if (ctx.mode !== "tui" || !ctx.hasUI || (selection && !controller.activePersona?.preferredTools)) return undefined;
		const { advisory, key } = toolPreferenceReport();
		if (!advisory || !key) return undefined;
		const sessionId = ctx.sessionManager.getSessionId();
		if (advisorySessionId !== sessionId) {
			shownToolAdvisories.clear();
			advisorySessionId = sessionId;
		}
		if (shownToolAdvisories.has(key)) return undefined;
		shownToolAdvisories.add(key);
		return advisory;
	}

	function reportNativeToolDefaults(ctx: ExtensionContext): void {
		const advisory = takeToolAdvisory(ctx);
		if (advisory) ctx.ui.notify(`pi-persona: ${advisory}`, "info");
	}

	function doctorReport(): string {
		const lines: string[] = [];
		lines.push(`pi-persona — active: ${controller.activePersona?.label ?? "none"}`);
		lines.push(`settings: ${settingsFile} (/persona-settings; preferences: next session or Pi /reload)`);
		lines.push(`engine backend: ${config.engine === "child" ? "child-process" : "in-process"}`);
		const piVersion = installedPiVersion();
		lines.push(`pi: ${piVersion ?? "unknown"} (requires ≥ ${MIN_PI_VERSION})${piVersion && !satisfiesFloor(piVersion, MIN_PI_VERSION) ? " — BELOW FLOOR" : ""}`);
		const { summary, advisory } = toolPreferenceReport();
		if (summary) lines.push(summary);
		if (advisory) lines.push(advisory);
		if (gitProbeLine) lines.push(gitProbeLine);
		const spineRole = (selector: string, source: string | undefined): string => {
			if (!selector) return "off";
			return source ? `${selector} -> ${source}` : `${selector} -> degraded`;
		};
		lines.push(`spine: supervisor=${spineRole(config.spine, spine.source)}; worker=${spineRole(config.spineLegs, spine.workerSource)}`);
		if (spineLegacy.legacy.length > 0) {
			lines.push(`spine legacy bypass: ${spineLegacy.legacy.join(", ")} (pristine v1.8.0 left untouched; using current bundle — /persona restore updates disk)`);
		}
		for (const warning of currentSpineWarnings()) {
			lines.push(warning.startsWith("spine legacy inspection warning:") ? warning : `spine warning: ${warning}`);
		}
		if (seedMigration.migrated.length > 0) {
			lines.push(`seed migration: upgraded ${seedMigration.migrated.join(", ")} (exact known-pristine defaults only)`);
		}
		if (seedMigration.installed.length > 0) {
			lines.push(`seed migration dependencies: installed ${seedMigration.installed.join(", ")}`);
		}
		if (seedMigration.retired.length > 0) lines.push(`seed migration: retired ${seedMigration.retired.join(", ")}`);
		for (const warning of seedMigration.warnings) {
			lines.push(warning.startsWith("seed migration") ? warning : `seed migration warning: ${warning}`);
		}
		if (dataRootMigration.moved.length > 0 || dataRootMigration.kept.length > 0) {
			lines.push(`data root migration: moved ${dataRootMigration.moved.length}, kept ${dataRootMigration.kept.length} (legacy pi-persona root folded into ${personaDataDir()})`);
		}
		for (const warning of dataRootMigration.warnings) lines.push(warning);
		lines.push(`personas (${personas.length}): ${personas.map((p) => p.name).join(", ") || NO_PERSONAS_HINT}`);
		lines.push(`agents (${agents.length}): ${agents.map((a) => a.name).join(", ") || "—"}`);
		if (definitionCollisions.length > 0) {
			lines.push(`definition collisions (${definitionCollisions.length}, omitted): ${definitionCollisions.map((collision) => collision.name).join(", ")}`);
			for (const collision of definitionCollisions) {
				lines.push(`  - ${collision.name}: persona=${collision.persona.path}; agent=${collision.agent.path}`);
			}
		}
		if (definitionWarnings.length > 0) {
			lines.push(`definition warnings (${definitionWarnings.length}):`);
			for (const w of definitionWarnings) lines.push(`  - ${w}`);
		}
		if (seedSourceCollisions.length > 0) {
			lines.push(`bundled seed collisions (${seedSourceCollisions.length}): ${seedSourceCollisions.join(", ")}`);
		}
		const teamNames = Object.keys(teams);
		lines.push(`teams (${teamNames.length}): ${teamNames.join(", ") || "—"}`);
		const flows = lastCtx ? listFlows(lastCtx.cwd) : [];
		lines.push(`flows (${flows.length}): ${flows.join(", ") || "—"}`);
		const contractNames = installedContractNames(contractDefs);
		lines.push(`contracts (${contractNames.length}): ${contractNames.join(", ")}`);
		if (shadowed.length > 0) {
			lines.push("shadowed (lower-precedence, overridden):");
			for (const s of shadowed) lines.push(`  - ${s.name} [${s.scope}] ${s.path}`);
		}
		const caps = controller.capabilities;
		if (caps) {
			lines.push(`effective-capabilities: tools=${caps.tools.size}, delegate-targets=${caps.delegateTargets.size}, canFanOut=${canFanOut(caps)}`);
		}
		lines.push(`run limits (per council/orchestration run; a flow counts as one run): children≤${RUN_LIMITS.maxChildren}, concurrency≤${RUN_LIMITS.maxConcurrency}, token budget=${RUN_LIMITS.budgetTokens > 0 ? RUN_LIMITS.budgetTokens : "none"} (admission on completed usage), idle timeout=${RUN_LIMITS.timeoutMs}ms per leg`);
		lines.push("strategies:");
		for (const name of strategyNames()) {
			const schema = knownParams(name);
			const entries = schema
				? Object.entries(schema).map(([k, p]) => `${k} (${p.type}${p.default !== undefined ? `, default ${JSON.stringify(p.default)}` : ""})`)
				: [];
			const params = entries.length > 0 ? entries.join(", ") : "(no params)";
			lines.push(`  - ${name}: ${params}`);
		}
		const coaching = controller.activePersona?.coaching ?? false;
		const peek = config.peekEveryMs > 0 ? `${config.peekEveryMs}ms` : "off";
		const checkIn = config.checkInEveryMs > 0 ? `${config.checkInEveryMs}ms` : "off";
		lines.push(`comm plane: coaching=${coaching ? "on (children get contact_supervisor)" : "off"}, peek-watchdog=${peek}, check-in=${checkIn}, bus-peers=${bus.participants().length}`);
		if (config.broker) lines.push(broker.doctorLine());
		return lines.join("\n");
	}

	const hookHost: HookHost = {
		...(options.shutdownDrainMs !== undefined ? { shutdownDrainMs: options.shutdownDrainMs } : {}),
		companionActivities,
		memoryOwner,
		identity,
		results,
		get config() { return config; },
		get controller() { return controller; },
		get personaHost() { return host; },
		get lastCtx() { return lastCtx; },
		set lastCtx(value) { lastCtx = value; },
		get disposed() { return disposed; },
		set disposed(value) {
			disposed = value;
			if (value) {
				controller.cancelTransitions();
				cancelAgentWidgetRender();
				widgetClock.stop();
				wakeRows.clearMonitors();
				scriptRows.clearMonitors();
			}
		},
		get orchestrating() { return orchestrating; },
		set orchestrating(value) { orchestrating = value; },
		get processingDeferredOrchestration() { return processingDeferredOrchestration; },
		set processingDeferredOrchestration(value) { processingDeferredOrchestration = value; },
		get pendingOrchestration() { return pendingOrchestration; },
		set pendingOrchestration(value) { pendingOrchestration = value; },
		MAX_DEFERRED_ORCHESTRATIONS,
		deferredOrchestrations,
		get telemetry() { return telemetry; },
		set telemetry(value) { telemetry = value; },
		telemetryToolStartedAt,
		telemetryExocomPending,
		telemetryIntercomPending,
		lastAgentProjection,
		telemetryAskSenders,
		agentTree,
		telemetryAgent,
		delegationNudge,
		persistenceNudge,
		pollGuard,
		tracker,
		appendNudgeEntry,
		completionNotifier,
		intercomNotifier,
		timerNotifier,
		timerScheduler,
		monitors,
		scripts,
		peekWatcher,
		stopPeek,
		stopRegistry,
		stopRequested,
		steerRegistry,
		broker,
		get spineText() { return spineText; },
		delegationBrief,
		get agents() { return agents; },
		get personas() { return personas; },
		reload,
		readConfigStore,
		get personaConfigs() { return personaConfigs; },
		set personaConfigs(value) { personaConfigs = value; },
		readRememberedPersona,
		envDefaultPersona,
		runSeed,
		seedMarker,
		personaDataDir,
		reportSeedSourceCollisions,
		refreshSpineAfterSeed,
		inspectEnabledLegacySpines,
		reportSeedMigration,
		get seedMigration() { return seedMigration; },
		reportDataRootMigration,
		reportSpineWarning,
		reportDefinitionCollisions,
		reportNativeToolDefaults,
		userAgentDir,
		loadFlow,
		runFlowVisible,
		runStrategyVisible,
		personaGrammarError,
		intercomRecipient,
		childUsage,
		publishPersonaCost,
	};
	// The installer returns inertly before allocating a policy, hook or timer while host
	// qualification is blocked. If qualified in a future release, admission hooks precede
	// Persona's input/orchestration hooks and all notification delivery shares their gate.
	idleCompaction = installIdleCompaction(pi, {
		enabled: config.idleCompaction,
		idleMs: config.idleCompactionMinutes * 60_000,
		thresholdPercent: config.idleCompactionThresholdPercent,
		canCompact: () => !hasPendingSessionWork(),
		onReleased: () => {
			if (disposed) return;
			completionNotifier.kick();
			intercomNotifier.kick();
			timerNotifier.kick();
			monitors.kick();
			exocom.notifier?.kick();
			exocom.waitNotifier?.kick();
		},
	});
	installHooks(pi, hookHost, exocom);
	installSupervisorContinuity(pi, () => ({
		runs: [...tracker.running(), ...completionNotifier.peekPending()].filter((run) =>
			run.delivery !== "companion" && !run.collected,
		).map((run) => ({
			id: run.id, label: run.label ?? run.agent, status: run.status === "running" && run.queued ? "queued" as const : run.status,
			...(run.resultReceipt?.storage === "session-entry" ? { resultRef: run.resultReceipt.ref } : {}),
		})),
		asks: bus.pendingAskIdsTo(SUPERVISOR).map((id) => ({ id })),
	}));
	const conversations = new WorkerConversations(pi, {
		persona: () => controller.activePersona?.name ?? null,
		currentContext: () => disposed ? undefined : lastCtx,
		gate: (spec) => controller.gate("delegate", spec)?.reason,
		fingerprint: (spec) => conversationFingerprint({
			agent: agents.find((agent) => agent.name === spec.agent),
			persona: controller.activePersona,
			capabilities: controller.capabilities,
			workerSpineText,
			contract: spec.outputContract ? contractDefs[spec.outputContract] ?? (spec.outputContract === "default" ? DEFAULT_CONTRACT : null) : null,
		}),
	});

	// ONE launch pool for every background run: a delegate leg, a `council` and a `flow` each take a slot
	// (maxConcurrency). The strategy SDK's own per-run semaphore gates the legs INSIDE a council or flow.
	const launchPool = new Semaphore(RUN_LIMITS.maxConcurrency);
	installMindWorker(pi, {
		context: () => disposed ? undefined : lastCtx,
		canLaunch: () => {
			const caps = controller.capabilities;
			if (caps && (!canFanOut(caps) || !canCallTool(caps, "memory"))) return "persona denies memory or delegation tools";
			return isAllowed("mind", controller.activePersona?.delegate, config.delegateDefaultAllow) || "persona denies delegation to mind; the delegate target rules must allow mind";
		},
		tracker, tree: agentTree, slots: launchPool, stopRegistry, steerRegistry, buildEngine, startPeek,
	});
	const backgroundRuns = createBackgroundRuns({
		tracker,
		agentTree,
		stopRegistry,
		slots: launchPool,
		completionNotifier,
		startPeek,
		childUsage,
		publishPersonaCost,
	});

	registerDelegateTool(pi, {
		conversations,
		get lastCtx() { return lastCtx; },
		set lastCtx(value) { lastCtx = value; },
		controller,
		get agents() { return agents; },
		launchThinking: (spec) => resolveLegThinking(spec, agents.find((agent) => agent.name === spec.agent) ?? {}, defaultChildThinking(config.childThinking, host.getThinkingLevel())),
		contractNames: () => installedContractNames(contractDefs),
		buildEngine,
		agentTree,
		tracker,
		runs: backgroundRuns,
		launchPool,
		getAllTools: () => pi.getAllTools(),
		ownExtensionPath: fileURLToPath(import.meta.url),
		config: { ledgerV2: config.ledgerV2 },
		RUN_LIMITS,
		publishAgentTool,
		stopRegistry,
		steerRegistry,
		drainBusBlock,
		startPeek,
	});

// ── f8 cycle ────────────────────────────────────────────────────────────────
	const cycleShortcut = {
		description: "Cycle persona (pi-persona)",
		handler: async (ctx: ExtensionContext) => {
			lastCtx = ctx;
			if (personas.length === 0) {
				if (ctx.hasUI) ctx.ui.notify(NO_PERSONAS_HINT, "info");
				return;
			}
			const changed = await transitionPersona(ctx, () => {
				const current = controller.activePersona;
				const idx = current ? personas.findIndex((p) => p.name === current.name) : -1;
				return personas[idx + 1]; // past the final persona means off
			}, true);
			const advisory = changed && takeToolAdvisory(ctx, true);
			if (advisory) ctx.ui.notify(`pi-persona: ${advisory}`, "info");
		},
	};
	type KeyId = Parameters<ExtensionAPI["registerShortcut"]>[0];
	// PI_PERSONA_KEY is user-supplied; an unrecognised key must not break extension load. Try it,
	// and fall back to the default "f8" if Pi rejects it.
	try {
		pi.registerShortcut(config.keybinding as KeyId, cycleShortcut);
	} catch {
		try {
			pi.registerShortcut("f8" as KeyId, cycleShortcut);
		} catch {
			/* no shortcut available — /persona still works */
		}
	}

	registerIntercomTool(pi, {
		conversations,
		archive: (ctx) => results.activate(ctx),
		get lastCtx() { return lastCtx; },
		set lastCtx(value) { lastCtx = value; },
		tracker,
		completionNotifier,
		intercomNotifier,
		controller,
		bus,
		SUPERVISOR,
		STALL_FLAG_MS,
		waitingRunIds: waitingAsyncRunIds,
		pollGuard,
		missingRunMessage,
		stopAgent,
		steerAgent,
		steerRegistry,
		stopRequested,
		scanForSurrender,
		childUsage,
		publishPersonaCost,
	});

	registerTimerTool(pi, {
		get lastCtx() { return lastCtx; },
		set lastCtx(value) { lastCtx = value; },
		timerScheduler,
	});
	registerMonitorTool(pi, {
		get lastCtx() { return lastCtx; },
		set lastCtx(value) { lastCtx = value; },
		canRun: canRunMonitor,
		monitors,
		archive: monitorArchive,
	});
	registerScriptTool(pi, {
		get lastCtx() { return lastCtx; },
		set lastCtx(value) { lastCtx = value; },
		canRun: canRunScript,
		scripts,
		archive: scriptArchive,
	});

	registerCouncilTool(pi, {
		get lastCtx() { return lastCtx; },
		set lastCtx(value) { lastCtx = value; },
		controller,
		get personas() { return personas; },
		launchSnapshot: councilLaunchSnapshot,
		runStrategyVisible,
		runs: backgroundRuns,
		drainBusBlock,
	});

	registerFlowTool(pi, {
		get lastCtx() { return lastCtx; },
		set lastCtx(value) { lastCtx = value; },
		loadFlow,
		listFlows,
		launchSnapshot: flowLaunchSnapshot,
		runFlowVisible,
		runs: backgroundRuns,
	});

// ── f9: navigable agent overlay ──────────────────────────────────────────────
	pi.registerShortcut("f9" as Parameters<ExtensionAPI["registerShortcut"]>[0], {
		description: "Open the navigable agent tree (pi-persona)",
		handler: async (ctx) => {
			lastCtx = ctx;
			await openAgentOverlay(ctx);
		},
	});
	registerAgentCommand(pi, {
		open: async (ctx) => {
			lastCtx = ctx;
			await openAgentOverlay(ctx);
		},
		targets: () => {
			const nodes = agentTree.snapshot();
			const parents = new Set(nodes.flatMap((node) => node.parentId ? [node.parentId] : []));
			const targets = new Map<string, AgentMessageTarget>();
			for (const node of nodes) {
				if (isNonAgentNode(node) || parents.has(node.id) || node.kind === "delegate") continue;
				const id = node.id.startsWith("async:") ? node.id.slice(6) : node.id;
				const run = tracker.peek(id);
				const name = run?.label ?? run?.agent ?? node.agent;
				targets.set(id, { id, nodeId: node.id, ...(name ? { name } : {}), label: name ?? node.label, sendable: node.status === "running" && steerRegistry.has(node.id) });
			}
			return [...targets.values()];
		},
		send: steerAgent,
	});

	registerApprovedPlansCommand(pi, canOpenPlanNow, async (ctx, title, choices) => {
		const stop = new AbortController();
		const key = `plans:${randomUUID()}`;
		stopRegistry.set(key, () => stop.abort());
		try { return await inGateLine(stop.signal, undefined, () => ctx.ui.select(title, choices, { signal: stop.signal })); }
		finally { stopRegistry.delete(key); }
	});
	// The dedicated settings surface never replaces Pi's /settings and never calls /reload.
	registerPersonaSettings(pi, {
		file: settingsFile,
		companions: () => collectCompanionSettings(pi.events),
		activeConfig: config,
		env: process.env,
		read: () => {
			savedSettings = readPersonaSettings(settingsFile);
			personaConfigs = savedSettings.personas;
			return savedSettings;
		},
		write: (patch) => {
			savedSettings = patchPersonaSettings(settingsFile, patch);
			personaConfigs = savedSettings.personas;
		},
		isCurrent: (ctx) => !disposed && !ctx.signal?.aborted &&
			lastCtx?.sessionManager.getSessionId() === ctx.sessionManager.getSessionId(),
		diagnostics: doctorReport,
		models: async (ctx) => {
			lastCtx = ctx;
			personaConfigs = readConfigStore();
			const session = ctx.sessionManager.getSessionId();
			await openPersonaModelSettings(ctx, {
				owners: () => personas.map((persona) => ({ name: persona.name, label: persona.label })),
				activeOwner: () => controller.activePersona?.name,
				profiles: (owner) => {
					const persona = personas.find((p) => p.name === owner);
					return [
						...(persona?.orchestration?.strategy ? [{ name: "@orchestration", label: "Automatic orchestration" }] : []),
						...personas.filter((p) => p.name !== owner && (p.council?.strategy || p.council?.members || p.council?.membersProblem))
							.map((p) => ({ name: p.name, label: `Council: ${p.label}` })),
					];
				},
				participants: (owner, profile) => {
					const persona = personas.find((p) => p.name === owner);
					if (!persona) throw new Error(`persona "${owner}" is no longer installed`);
					const orchestrationStrategy = persona.orchestration?.strategy;
					if (profile === "@orchestration" && orchestrationStrategy && persona.orchestration) {
						const orchestration = persona.orchestration;
						const panel = resolveOrchestrationMembers(orchestration, teams);
						return runParticipants(ctx, { strategy: orchestrationStrategy, members: panel,
							...(orchestration.params ? { params: orchestration.params } : {}) }, owner);
					}
					const resolved = resolveCouncilInvocation(personas, persona, profile ? { persona: profile } : {});
					if (!resolved.ok) throw new Error(resolved.error);
					const { strategy, roster, members, params } = resolved.value;
					const panel = resolveOrchestrationMembers({ roster, ...(members ? { members } : {}) }, teams);
					return runParticipants(ctx, { strategy, members: panel, params }, owner);
				},
				saved: (owner) => personaModels(personaConfigs, owner),
				write: (owner, models) => {
					savedSettings = patchPersonaSettings(settingsFile, { models: { [owner]: models } });
					personaConfigs = savedSettings.personas;
				},
				isCurrent: () => !disposed && lastCtx?.sessionManager.getSessionId() === session,
				refreshCatalog: (signal) => refreshModelCatalog(ctx, signal),
			});
		},
	});

	// ── /persona ─────────────────────────────────────────────────────────────────
	pi.registerCommand("persona", {
		description: "Switch persona or edit council models: /persona [name|off|list|reload|seed|restore|models [council-persona]]",
		handler: async (args, ctx) => {
			lastCtx = ctx;
			const arg = args.trim();
			if (arg === "models" || arg.startsWith("models ")) {
				const caller = controller.activePersona;
				const scope = modelSelectionScope(ctx);
				if (!caller || !scope) {
					ctx.ui.notify("persona models: activate a persona first with /persona <name>.", "warning");
					return;
				}
				if (!ctx.hasUI) {
					ctx.ui.notify("persona models: an interactive TUI or RPC UI is required to select council models; no assignments changed.", "warning");
					return;
				}
				const profile = arg.slice("models".length).trim();
				const resolved = resolveCouncilInvocation(personas, caller, profile ? { persona: profile } : {});
				if (!resolved.ok) {
					ctx.ui.notify(`persona models: ${toastCause(resolved.error)}`, "error");
					return;
				}
				try {
					const { strategy, roster, members, params } = resolved.value;
					const panel = resolveOrchestrationMembers({ roster, ...(members ? { members } : {}) }, teams);
					const deadline = AbortSignal.timeout(20_000);
					const signal = ctx.signal ? AbortSignal.any([ctx.signal, deadline]) : deadline;
					const result = await refreshModelCatalog(ctx, signal);
					if (!scope.isCurrent()) {
						ctx.ui.notify("persona models: persona or session changed; no assignments changed.", "warning");
						return;
					}
					if (signal.aborted || result?.aborted) {
						ctx.ui.notify("persona models: refresh cancelled or timed out; previous assignments kept.", "warning");
						return;
					}
					if (result?.errors.size) {
						const providers = compactInlineText([...result.errors.keys()].join(", "), { maxChars: 160 });
						ctx.ui.notify(`persona models: refresh incomplete for ${providers}; previous assignments kept. Check provider configuration and retry.`, "warning");
						return;
					}
					await editPersonaModels(ctx, runParticipants(ctx, { strategy, members: panel, params }), scope);
				} catch (err) {
					ctx.ui.notify(`persona models: refresh failed (${toastCause(err instanceof Error ? err.message : String(err))}); previous assignments kept.`, "error");
				}
				return;
			}
			if (arg === "off") {
				if (await transitionPersona(ctx, () => undefined, true)) ctx.ui.notify("persona: cleared (default supervisor)", "info");
				return;
			}
			if (arg === "reload") {
				const changed = await transitionPersona(ctx, () => {
					const activeName = controller.activePersona?.name;
					const migration = refreshSeedMigration();
					reload(ctx);
					// Explicit reload refreshes the spine and definitions together for the next turn.
					inspectEnabledLegacySpines();
					reportSpineWarning(ctx);
					reportSeedMigration(ctx, migration);
					reportDefinitionCollisions(ctx);
					return personas.find((p) => p.name === activeName);
				}, false);
				if (changed) ctx.ui.notify(`persona: reloaded ${personas.length} personas, ${agents.length} agents`, "info");
				return;
			}
			// seed = copy any MISSING bundled defaults into the user dir (pull new ones);
			// restore = force-overwrite bundled destinations (discards their edits), not prune the
			// user directory: additional custom personas/agents/resources must remain untouched.
			if (arg === "seed" || arg === "restore") {
				const force = arg === "restore";
				let result: SeedResult | undefined;
				const changed = await transitionPersona(ctx, () => {
					result = runSeed(force);
					reportSeedSourceCollisions(ctx, result);
					const migration = refreshSeedMigration();
					// Refresh both cached roles with the definitions before reapplying the active persona.
					refreshSpineAfterSeed();
					reportSpineWarning(ctx);
					reportSeedMigration(ctx, migration);
					reload(ctx);
					reportDefinitionCollisions(ctx);
					return personas.find((p) => p.name === controller.activePersona?.name);
				}, false);
				if (changed && result) {
					const kept = result.skipped.length > 0 ? `, kept ${result.skipped.length} existing` : "";
					ctx.ui.notify(`persona: ${force ? "restored" : "seeded"} ${result.copied.length} default(s) to ${userAgentDir()}${kept}.`, "info");
				}
				return;
			}
			if (arg === "" || arg === "list") {
				if (personas.length === 0) {
					ctx.ui.notify(NO_PERSONAS_HINT, "info");
					return;
				}
				const lines = personas.map(
					(p) => `${p.name === controller.activePersona?.name ? "▶ " : "  "}${p.label} (${p.name})`,
				);
				ctx.ui.notify(
					[`Personas (active: ${controller.activePersona?.label ?? "none"}):`, ...lines].join("\n"),
					"info",
				);
				return;
			}
			let selected: Persona | undefined;
			try {
				const changed = await transitionPersona(ctx, () => {
					selected = personas.find((p) => p.name === arg || p.label === arg);
					if (!selected) throw new Error(`"${arg}" not found. Try /persona list`);
					return selected;
				}, true);
				if (changed && selected) {
					const advisory = takeToolAdvisory(ctx, true);
					ctx.ui.notify(`persona: ${selected.label} active${advisory ? `\n${advisory}` : ""}`, "info");
				}
			} catch (error) {
				ctx.ui.notify(`persona: ${toastCause(error instanceof Error ? error.message : String(error))}`, "error");
			}
		},
	});

	// ── /doctor ──────────────────────────────────────────────────────────────────
	pi.registerCommand("doctor", {
		description: "Explain pi-persona resolution (personas/agents/teams/shadowed)",
		handler: async (_args, ctx) => {
			lastCtx = ctx;
			// Probe git the way worktree isolation and change reports run it: a git that exits
			// non-zero for this process (e.g. Rosetta x86_64 on arm64-only Command Line Tools) shows here.
			gitProbeLine = gitDoctorLine(await defaultGitExec(["--version"]));
			ctx.ui.notify(doctorReport(), "info");
		},
	});

	// ── /exocom (T9): the external peer-to-peer plane's live pool ─────────────────
	pi.registerCommand("exocom", {
		description: "Show Exocom status and workspace code: /exocom [status|help]",
		handler: async (args, ctx) => {
			lastCtx = ctx;
			const command = parseExocomCommand(args);
			if (command !== "status") {
				ctx.ui.notify("Usage: /exocom [status|help]. This command shows connection status; ask your agent to use exocom_list, exocom_send or exocom_ask to collaborate.", command === "help" ? "info" : "warning");
				return;
			}
			if (!exocom.plane) {
				ctx.ui.notify(
					resolveExocomUnavailable({
						requested: config.exocom || pi.getFlag("exocom") === true || exocomArgs.joinCode !== undefined || exocomArgs.error !== undefined,
						activationError: exocomArgs.error,
						capabilities: controller.capabilities,
						startupError: exocom.startupError ? toastCause(exocom.startupError) : undefined,
						endpointBusy: exocom.endpointBusy,
					}),
					"warning",
				);
				return;
			}
			exocom.renderWidget();
			const peers = exocom.plane.listPeers();
			const scope = exocom.scope;
			const lines = peers.map(
				(p) => {
					const name = sanitizePeerField(p.displayName, 48) || "peer";
					const persona = sanitizePeerField(p.persona, 48) || "—";
					const model = sanitizePeerField(p.model, 96) || "?";
					const contextPct = Number.isFinite(p.context_pct) ? Math.max(0, Math.min(100, Math.round(p.context_pct))) : 0;
					const workspaceId = p.workspace_id ?? scope?.scopeWorkspaceId;
					const workspaceCode = p.workspace_code ?? (scope && workspaceId === scope.scopeWorkspaceId ? scope.scopeCode : "?");
					const workspaceLabel = sanitizePeerField(
						p.workspace_label ?? (scope && workspaceId === scope.homeWorkspaceId ? scope.homeWorkspaceLabel : "workspace"),
						80,
					) || "workspace";
					const locality = workspaceId === scope?.homeWorkspaceId ? "same workspace" : "external workspace";
					return `• ${name} (${persona} · ${modelEffortText(model, p.thinking)}, ctx ${contextPct}%) · ${workspaceLabel} [${workspaceCode}] · ${locality}`;
				},
			);
			const scopeLine = scope
				? scope.joined
					? `joined scope [${scope.scopeCode}] · home ${scope.homeWorkspaceLabel} [${scope.homeWorkspaceCode}] · advisory for writes`
					: `workspace ${scope.homeWorkspaceLabel} [${scope.scopeCode}]`
				: "scope unavailable";
			const peerLines = peers.length === 0
				? `${scopeLine}\nno other peers in this scope right now`
				: `${scopeLine}\n${peers.length} peer${peers.length === 1 ? "" : "s"}:\n${lines.join("\n")}`;
			appendCommandResult(
				`exocom ${exocom.name}`,
				`${peerLines}\n${formatLedgerStatus(exocom.ledgerState(), exocom.sessionId, exocom.peerLabelFor, Date.now())}`,
				true,
			);
		},
	});

	// ── /models + a `models` tool — discover/search model ids ─────────────────────
	pi.registerCommand("models", {
		description: "Show model candidates or search the full catalog (provider/id): /models [query]",
		handler: async (args, ctx) => {
			lastCtx = ctx;
			const { lines, total, capped, shortlist } = searchModels(ctx, args);
			if (lines.length === 0) {
				ctx.ui.notify(`models: no match for "${args.trim()}"`, "warning");
				return;
			}
			const head = `models (${total}${shortlist || capped ? `, showing ${lines.length}${shortlist ? " nearby family/version candidates" : " matches"}` : ""})${ctx.model ? ` · session ★ ${ctx.model.provider}/${ctx.model.id}` : ""}`;
			ctx.ui.notify(`${head}\n${lines.join("\n")}\nAccount support may vary.${shortlist || capped ? " Search the full catalog with /models <query>." : ""}`, "info");
		},
	});

	registerModelsTool(pi, {
		get lastCtx() { return lastCtx; },
		set lastCtx(value) { lastCtx = value; },
		searchModels,
	});

	// ── /peek (async run progress) ───────────────────────────────────────────────
	pi.registerCommand("peek", {
		description: "Show background async runs and their progress: /peek [runId]",
		handler: async (args, ctx) => {
			lastCtx = ctx;
			const id = args.trim();
			if (id) {
				const run = tracker.peek(id);
				ctx.ui.notify(run ? buildPeekDigest([run], { now: Date.now(), stallMs: STALL_FLAG_MS, waitingForSupervisor: waitingAsyncRunIds() }) : `peek: no run "${id}"`, run ? "info" : "warning");
			} else {
				ctx.ui.notify(buildPeekDigest(tracker.list(), { now: Date.now(), stallMs: STALL_FLAG_MS, waitingForSupervisor: waitingAsyncRunIds() }), "info");
			}
		},
	});

	// ── /orchestrate (run the active persona's strategy) ──────────────────────────
	pi.registerCommand("orchestrate", {
		description: "Run the active persona's strategy on a task: /orchestrate <task>",
		handler: async (args, ctx) => {
			lastCtx = ctx;
			const task = args.trim();
			const orch = controller.activePersona?.orchestration;
			if (!task) {
				ctx.ui.notify("orchestrate: provide a task — /orchestrate <task>", "warning");
				return;
			}
			// A flow persona (`mode: flow`) is just as runnable — run its flow, like the input hook does.
			if (orch?.mode === "flow" && orch.flow) {
				const parsed = loadFlow(ctx.cwd, orch.flow);
				if (!parsed) {
					ctx.ui.notify(`orchestrate: no flow named "${orch.flow}"`, "error");
					return;
				}
				if (!parsed.ok) {
					ctx.ui.notify(`orchestrate: flow "${orch.flow}" is invalid: ${parsed.error}`, "error");
					return;
				}
				try {
					await runCommandFlow(ctx, parsed.flow, task);
				} catch (err) {
					ctx.ui.notify(`orchestrate failed: ${err instanceof Error ? err.message : String(err)}`, "error");
				}
				return;
			}
			let strategyName: string | undefined;
			try {
				strategyName = orch ? resolveStrategyName(orch) : undefined;
			} catch (err) {
				ctx.ui.notify(personaGrammarError(err), "error");
				return;
			}
			if (!orch || !strategyName) {
				ctx.ui.notify("orchestrate: the active persona declares no runnable strategy/mode", "warning");
				return;
			}
			try {
				const result = await runStrategyVisible(ctx, orch, task, "orchestrate");
				appendOperatorResult(
					`orchestrate ${strategyName}`,
					`${result?.output || "(no output)"}${result?.resultReceipt ? `\n\n${resultReceiptHint(result.resultReceipt)}` : ""}`,
					result?.ok ?? false,
					{
						...(result?.failureKind ? { failureKind: result.failureKind } : {}),
						...(result?.error ? { error: result.error } : {}),
					},
				);
			} catch (err) {
				ctx.ui.notify(`orchestrate failed: ${err instanceof Error ? err.message : String(err)}`, "error");
			}
		},
	});

	// ── /flow (run a *.flow.json DAG over strategies; journaled resume) ───────────
	pi.registerCommand("flow", {
		description: "List flows, preview one with /flow <name>, or run it with /flow <name> <task>",
		handler: async (args, ctx) => {
			lastCtx = ctx;
			const trimmed = args.trim();
			if (!trimmed || trimmed === "list") {
				const flows = flowCatalog(ctx.cwd);
				ctx.ui.notify(
					flows.length
						? [
							"flows — /flow <name> to preview · /flow <name> <task> to run",
							...flows.map((f) =>
								`  ${compactInlineText(f.name)}${f.description ? ` — ${compactInlineText(f.description, { maxChars: 96 })}` : ""}${f.gated ? " [pauses at a checkpoint for your approval]" : ""}`),
						].join("\n")
						: "no flows found — the bundled ones did not load (check the pi-persona install); your own go in .pi/flows/*.flow.json",
					"info",
				);
				return;
			}
			const sp = trimmed.search(/\s/);
			const name = sp < 0 ? trimmed : trimmed.slice(0, sp);
			const task = sp < 0 ? "" : trimmed.slice(sp + 1).trim();
			const parsed = loadFlow(ctx.cwd, name);
			if (!parsed) {
				ctx.ui.notify(`flow: no flow named "${compactInlineText(name)}" (try /flow to list)`, "warning");
				return;
			}
			if (!parsed.ok) {
				ctx.ui.notify(`flow "${compactInlineText(name)}" is invalid: ${compactInlineText(parsed.error)}`, "error");
				return;
			}
			if (!task) {
				const checked = checkFlowDefinition(parsed.flow);
				if (!checked.ok) {
					ctx.ui.notify(`phase "${compactInlineText(checked.phaseId)}": ${compactInlineText(checked.error)}`, "error");
					return;
				}
				ctx.ui.notify(formatFlowPreview(checked.flow), "info");
				return;
			}
			try {
				await runCommandFlow(ctx, parsed.flow, task);
			} catch (err) {
				ctx.ui.notify(`flow failed: ${err instanceof Error ? err.message : String(err)}`, "error");
			}
		},
	});
}
