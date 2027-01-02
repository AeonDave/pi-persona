/**
 * Exocom plane + work ledger + wait + tools. Owns session-scoped plane state.
 */
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

import { IdleCoalescingNotifier, completionBatchSize } from "../engine/async.ts";
import { attributePeer } from "../core/fence.ts";
import { exocomSelfStatusLabel, exocomSelfWidgetLabel } from "../core/naming.ts";
import type { PiPersonaConfig } from "../core/config.ts";
import { canCallTool, canParticipateInExocom, EXOCOM_TOOL_NAMES } from "../core/capabilities.ts";
import type { DelegationNudge } from "../core/nudge.ts";
import { shortModel, sanitizePeerField } from "../core/display-label.ts";
import { boundExocomInboundBatch, formatExocomQueuedBatchToast, shouldReportHeartbeatFailure, type ExocomQueuedToast } from "./notices.ts";
import { sendPersonaFollowUp } from "../io/follow-up.ts";
import { isThinkingLevel, type ThinkingLevel } from "../core/types.ts";
import { boundDisplayRows, toastCause } from "../ui/presentation.ts";
import { compactWidget } from "../ui/compact-widget.ts";
import { modelEffortText } from "../ui/model-effort.ts";
import { buildCommunicationCardDetails, type PresentedNotice } from "../ui/communication-card.ts";
import type { PersonaController } from "../persona/controller.ts";
import { type InstanceDescriptor, type PeerDescriptor } from "../telemetry/contract.ts";
import type { TelemetryProducer } from "../telemetry/producer.ts";
import { SeenMessages, SenderBudget } from "./guards.ts";
import { EXOCOM, EXOCOM_INBOX_MAX } from "./limits.ts";
import { endpoint as exocomEndpointFor, ledgerPath } from "./paths.ts";
import { createExocomSigningKeys, ExocomPlane, type DisplayPeer } from "./plane.ts";
import type { ExocomArgSelection } from "./activation.ts";
import { formatExocomStartupError, isExocomEndpointBusy } from "./availability.ts";
import { selectExocomScope, type ExocomScope } from "./scope.ts";
import {
	admitLedgerSession,
	answerFor,
	commitLedgerEvent,
	droppedAskIds,
	loadLedger,
	pendingAskBlock,
	pendingAsksTo,
	pruneLedger,
	type LedgerAnswer,
	type LedgerAsk,
	type LedgerPruneOptions,
	type LedgerState,
} from "./ledger.ts";
import { buildInboundDelivery, exocomInboundDisposition } from "./inbound.ts";
import { waitNoticeMatchesAskId } from "./wait.ts";
import type { ExocomSemanticFrame } from "./envelope.ts";
import { prune as pruneExocom, sessionKey, type RegistryEntry } from "./registry.ts";
import { registerExocomTools } from "../tools/exocom.ts";
import { registerExocomWorkTools } from "../tools/exocom-work.ts";
import { registerExocomCollaborationTools } from "../tools/exocom-collaboration.ts";
import { registerExocomProfileTool } from "../tools/exocom-profile.ts";
import { collaborationWriteIntent, deliverCollaborationOffer } from "./collaboration-delivery.ts";
import { collaborationOfferStatus } from "./collaboration.ts";
import type { SessionIdentity } from "../extension/identity.ts";
import { WriteWarnings } from "./write-guard.ts";
import { ExocomPeerPresenceStore, projectExocomPeerPresence, type ExocomPeerPresence } from "./presence.ts";
import { authorizeReload, createReloadSnapshot, EXOCOM_RELOAD_ENTRY, findReloadSnapshot, peekReloadId, takeReloadId, unconsumedReloadIds, type ReloadSnapshot } from "./reload.ts";

interface ExocomNotice extends PresentedNotice {
	receipt?: { sender: string; id: string };
	openEventId?: string;
}

export interface ExocomHost {
	readonly pi: ExtensionAPI;
	readonly identity: SessionIdentity;
	readonly config: PiPersonaConfig;
	readonly controller: PersonaController;
	get lastCtx(): ExtensionContext | undefined;
	get disposed(): boolean;
	/** Shared supervisor admission gate, including orchestration and owned compaction. */
	canDeliverNotifications(): boolean;
	get telemetry(): TelemetryProducer | undefined;
	readonly delegationNudge: DelegationNudge;
	readonly exocomArgs: ExocomArgSelection;
	userAgentDir(): string;
}

export interface ExocomInstall {
	refreshIdentity(): void;
	/** Pass the reload reason on session_start only, to handle its one-use inbox handoff. */
	reconcile(ctx: ExtensionContext, reload?: boolean): Promise<void>;
	queue(op: () => Promise<void>): Promise<void>;
	stop(reloadCtx?: ExtensionContext): Promise<void>;
	onPersonaChanged(ctx: ExtensionContext): Promise<void>;
	syncActiveTools(): void;
	telemetrySessionId(ctx: ExtensionContext): string;
	currentTelemetryInstance(ctx: ExtensionContext): InstanceDescriptor;
	publishTelemetryPeers(peers?: DisplayPeer[]): void;
	get plane(): ExocomPlane | undefined;
	/** Safe human-facing peer presence only; no session ids, routes, endpoints, or controls. */
	peerSnapshot(): readonly ExocomPeerPresence[];
	/** Fires when the safe peer projection changes; read `peerSnapshot()` for current values. */
	onPeersChanged(listener: () => void): () => void;
	get name(): string;
	get namedByModel(): boolean;
	get scope(): ExocomScope | undefined;
	renderWidget(): void;
	get ledgerFile(): string;
	pendingAsks(ctx: ExtensionContext): LedgerAsk[];
	pendingAskPrompt(ctx: ExtensionContext): string | undefined;
	/** Current ledger snapshot (pruned + expired the same way every ledger read is). */
	ledgerState(): LedgerState;
	/** This session's own exocom session id, or "" when exocom is not active. */
	get sessionId(): string;
	/** A peer's display name for a session id, or undefined when it cannot be resolved. */
	peerLabelFor(sessionId: string): string | undefined;
	/** Warn-once memory for writes landing inside a peer's open claim (Task 7). Cleared on stop(). */
	readonly writeWarnings: WriteWarnings;
	readonly startupError: string | undefined;
	readonly endpointBusy: boolean;
	get notifier(): IdleCoalescingNotifier<ExocomNotice> | undefined;
	get waitNotifier(): IdleCoalescingNotifier<PresentedNotice> | undefined;
	kickWait(): void;
}

export function installExocom(pi: ExtensionAPI, host: ExocomHost): ExocomInstall {
	// ── exocom (opt-in, T9): the EXTERNAL peer-to-peer plane ─────────────────────
	// Independent top-level pi instances in this selected scope discover + message each other
	// directly (flat) — distinct from the broker/intercom plane above, which is strictly
	// hierarchical (a supervisor and its OWN spawned children). Off by default (host.config.exocom /
	// --exocom), additionally gated by the active persona's canUseBus capability; no active
	// persona ⇒ unrestricted (like the delegation brief's interpretation of an absent capability set,
	// rather than silently refusing to join for an unpersona'd session — see startExocom below).
	let exocomPlane: ExocomPlane | undefined;
	const peerPresence = new ExocomPeerPresenceStore();
	/** This session's own Pi effort, self-reported beside its model; omitted unless a valid level. */
	const selfThinking = (): { thinking?: ThinkingLevel } => {
		try {
			const level: unknown = host.pi.getThinkingLevel();
			return isThinkingLevel(level) ? { thinking: level } : {};
		} catch {
			return {};
		}
	};
	let exocomLedgerFile = "";
	let exocomAgentDir = "";
	let exocomSessionId = "";
	let refreshIdentity: (() => void) | undefined;
	let exocomScope: ExocomScope | undefined;
	interface ExocomWaiter { id: string; work_key: string; ask_id: string; handle: ReturnType<typeof setTimeout>; }
	const exocomWaiters: ExocomWaiter[] = [];
	let exocomWaitSeq = 0;
	let exocomWaitNotifier: IdleCoalescingNotifier<PresentedNotice> | undefined;
	// A persona pause replaces the transport, not its owner. Keep its signer in memory so
	// peers' pinned reply routes can still authenticate receipts. Keep the receive guards
	// with it so re-admitting the same owner does not reopen a dedup or rate window.
	let transportOwner: {
		manager: ExtensionContext["sessionManager"]; sessionId: string; agentDir: string; hash: string;
		keys: ReturnType<typeof createExocomSigningKeys>; budget: SenderBudget; seen: SeenMessages;
	} | undefined;
	let exocomNotifier: IdleCoalescingNotifier<ExocomNotice> | undefined;
	let startupError: string | undefined;
	let endpointBusy = false;
	let exocomStarted = false;
	const exocomAcceptsDelivery = (): boolean => exocomStarted && !host.disposed && canParticipateInExocom(host.controller.capabilities);
	/** Latched while the inbox is at EXOCOM_INBOX_MAX, so a peer hammering a full inbox produces one
	 *  operator warning rather than one per refused message. */
	let exocomInboxFull = false;
	let exocomToastNotifier: IdleCoalescingNotifier<ExocomQueuedToast> | undefined;
	let exocomHeartbeat: ReturnType<typeof setInterval> | undefined;
	let exocomHeartbeatFailures = 0; // consecutive failed ticks — drives the report cadence, reset by any success
	let exocomResetTimer: ReturnType<typeof setInterval> | undefined;
	// Lives for the whole install (not just one plane instance), so it survives a stop/start
	// cycle's OWN teardown — but stopExocom() still clears it, since a fresh plane means fresh
	// claims and a stale "already warned" memory would silently hide a real overlap.
	const writeWarnings = new WriteWarnings();

	function exocomRequested(): boolean {
		return host.config.exocom
			|| pi.getFlag("exocom") === true
			|| host.exocomArgs.joinCode !== undefined
			|| host.exocomArgs.error !== undefined;
	}

	function inboxNotice(ctx: ExtensionContext, text: string): void {
		try { ctx.ui.notify("exocom: " + text, "warning"); } catch { /* teardown remains best effort */ }
	}
	function reloadWarning(ctx: ExtensionContext): void {
		inboxNotice(ctx, "pending peer messages could not be restored.");
	}

	// Revoking the bus must stop the plane immediately, but the sender may already
	// hold a receipt. Keep only the bounded, fenced postcards, never an old plane,
	// live claims, waits or a second queue for ledger-backed asks.
	let held: { snapshot: ReloadSnapshot; anchor: string | null; timer: NodeJS.Timeout } | undefined;
	function holdInbox(ctx: ExtensionContext, snapshot: ReloadSnapshot): void {
		const anchor = ctx.sessionManager.getLeafId();
		const timer = setTimeout(() => {
			held = undefined;
			inboxNotice(ctx, "held peer messages expired undelivered.");
		}, EXOCOM.SEEN_TTL_MS);
		timer.unref();
		held = { snapshot, anchor, timer };
		inboxNotice(ctx, `${snapshot.items.length} peer message(s) held while disconnected. Rejoin on this branch within ${EXOCOM.SEEN_TTL_MS / 60_000} minutes to receive them.`);
	}
	function takeHeld(ctx: ExtensionContext, dir: string): ReloadSnapshot | undefined {
		if (!held) return;
		const { snapshot, anchor, timer } = held;
		held = undefined;
		clearTimeout(timer);
		const age = Date.now() - snapshot.createdAt;
		try {
			if (snapshot.sessionId === ctx.sessionManager.getSessionId() && snapshot.scope === exocomScope?.scopeWorkspaceId &&
				snapshot.agentDir === dir && age >= 0 && age <= EXOCOM.SEEN_TTL_MS &&
				(anchor === null || ctx.sessionManager.getBranch().some(entry => entry.id === anchor))) return snapshot;
		} catch { /* never guess the branch */ }
		reloadWarning(ctx);
		return;
	}
	function storeReload(ctx: ExtensionContext, snapshot: ReloadSnapshot): void {
		pi.appendEntry(EXOCOM_RELOAD_ENTRY, snapshot);
		authorizeReload(ctx.sessionManager, snapshot.id);
	}

	/** Only the manager that saved this handoff may consume it in the shared session history. */
	function consumeReload(ctx: ExtensionContext, restoreId: string, scope?: ExocomScope): ReloadSnapshot | undefined {
		try {
			const sessionId = ctx.sessionManager.getSessionId();
			const entries = ctx.sessionManager.getEntries();
			const outstanding = unconsumedReloadIds(entries, sessionId);
			let snapshot: ReloadSnapshot | undefined;
			try {
				if (scope) {
					snapshot = findReloadSnapshot(ctx.sessionManager.getBranch(), entries, sessionId, scope.scopeWorkspaceId, exocomAgentDir, Date.now(), restoreId);
				}
			} finally {
				if (outstanding.includes(restoreId)) pi.appendEntry(EXOCOM_RELOAD_ENTRY, { kind: "consumed", id: restoreId, sessionId });
			}
			if (!snapshot) reloadWarning(ctx);
			return snapshot;
		} catch {
			reloadWarning(ctx);
			return undefined;
		}
	}

	function peerWorkspace(peer: DisplayPeer): { label: string; code: string; same: boolean } | undefined {
		const scope = exocomScope;
		if (!scope) return undefined;
		const id = peer.workspace_id ?? scope.scopeWorkspaceId;
		const code = peer.workspace_code ?? (id === scope.scopeWorkspaceId ? scope.scopeCode : "");
		if (!code) return undefined;
		return {
			label: peer.workspace_label ?? (id === scope.homeWorkspaceId ? scope.homeWorkspaceLabel : "workspace"),
			code,
			same: id === scope.homeWorkspaceId,
		};
	}

	function currentLedgerPruneOptions(): LedgerPruneOptions | undefined {
		if (!exocomPlane || !exocomScope || !exocomSessionId) return undefined;
		try {
			const now = Date.now();
			const leases = exocomPlane.retainedLeaseKeys(now);
			return {
				now,
				ttlMs: EXOCOM.LEDGER_RESULT_TTL_MS,
				liveSessions: { has: (session) => session === exocomSessionId || leases.has(sessionKey(session)) },
			};
		} catch {
			// Registry uncertainty must not erase ownership in memory. Keep the durable state until
			// liveness can be established again; the hooks will still fail closed on ledger I/O itself.
			return undefined;
		}
	}

	// Declared with `function` (not a const arrow) so hoisting makes it callable from
	// `currentLedgerState` above regardless of definition order — it only touches `exocomWaiters`/
	// `exocomWaitNotifier`, both already in scope at the top of `installExocom`.
	/** Wake every waiter whose ask was pruned because a party left the pool — the next heartbeat,
	 *  not the ten-minute cap, is when the supervisor learns the answer will never come. */
	function expireWaiters(previous: LedgerState, pruned: LedgerState): void {
		if (exocomWaiters.length === 0) return;
		const retained = new Set(pruned.askIds); // both pending asks and retained answers
		const left = new Set(droppedAskIds(previous, pruned));
		for (let i = exocomWaiters.length - 1; i >= 0; i--) {
			const waiter = exocomWaiters[i]!;
			if (retained.has(waiter.ask_id)) continue;
			clearTimeout(waiter.handle);
			exocomWaiters.splice(i, 1);
			const reason = left.has(waiter.ask_id) ? "the peer left the pool before answering" : "the ask closed without a retained answer";
			exocomWaitNotifier?.notify({ text: `[pi-persona] exocom wait ended: ${reason} · work_key=${waiter.work_key} ask_id=${waiter.ask_id}` });
		}
	}

	function currentLedgerState(): LedgerState {
		if (!exocomLedgerFile) throw new Error("exocom ledger is not available");
		const state = loadLedger(exocomLedgerFile);
		const prune = currentLedgerPruneOptions();
		if (!prune) return state;
		const pruned = pruneLedger(state, prune);
		expireWaiters(state, pruned);
		return pruned;
	}

	function pendingAsksFor(ctx: ExtensionContext): LedgerAsk[] {
		if (!exocomLedgerFile) return [];
		return pendingAsksTo(currentLedgerState(), exocomSessionId || ctx.sessionManager.getSessionId());
	}

	/** A peer's display name for a session id, or undefined when the registry can't resolve it.
	 *  Session ids are validated tokens and remain safe fallback attribution on their own. */
	function peerLabelFor(sessionId: string): string | undefined {
		try {
			return exocomPlane?.listPeers().find((peer) => peer.session_id === sessionId)?.displayName;
		} catch {
			return undefined;
		}
	}

	function pendingAskPromptFor(ctx: ExtensionContext): string | undefined {
		const asks = pendingAsksFor(ctx);
		return pendingAskBlock(asks, peerLabelFor);
	}

	function renderLedgerAnswer(answer: LedgerAnswer, label = answer.from_session): string {
		return [
			`[pi-persona] exocom answer · work_key=${answer.work_key} ask_id=${answer.ask_id} ok=${answer.ok}`,
			attributePeer(label, answer.evidence),
		].join("\n");
	}
	function answerNotice(answer: LedgerAnswer, label = peerLabelFor(answer.from_session) ?? answer.from_session): PresentedNotice {
		return { text: renderLedgerAnswer(answer, label), message: { from: label, text: answer.evidence, id: answer.ask_id, kind: answer.ok ? "answer" : "decline" } };
	}
	function deliverNotice(text: string, notices: readonly PresentedNotice[], customType = "exocom_received"): void {
		sendPersonaFollowUp(pi, text, customType, buildCommunicationCardDetails("exocom", notices.map((notice) => notice.message ?? { text: notice.text.replace(/^\[pi-persona\]\s*/, "") })));
	}
	function deliverInboundNotices(text: string, notices: readonly ExocomNotice[]): void {
		let live = notices;
		if (notices.some((notice) => notice.openEventId !== undefined)) {
			// A queued ask can close, and an invitation can expire or lose its task.
			// Wake the recipient only for the generations that are still actionable.
			try {
				const state = currentLedgerState();
				const open = new Set(pendingAsksTo(state, exocomSessionId).map((ask) => ask.msg_id));
				const now = Date.now();
				if (state.collaboration) {
					for (const offer of state.collaboration.offers) {
						if (offer.to_session === exocomSessionId && collaborationOfferStatus(offer, state.collaboration.tasks, now) === "open") open.add(offer.msg_id);
					}
				}
				live = notices.filter((notice) => notice.openEventId === undefined || open.has(notice.openEventId));
			} catch {
				// A failed read cannot establish closure. Preserve the accepted batch.
			}
		}
		if (live.length === 0) return;
		deliverNotice(live.length === notices.length ? text : boundExocomInboundBatch(live.map((notice) => notice.text)), live);
	}

	// A tiny, stable name→color hash for the `color` this session publishes in its registry entry
	// and telemetry descriptor — exocom peers carry no persona "label colour" of their own to read,
	// so this derives one deterministically instead of hardcoding one default for every peer. The
	// pool widget paints no swatch.
	const EXOCOM_PALETTE = ["#36F9F6", "#FF6B6B", "#FFD93D", "#6BCB77", "#4D96FF", "#C780FA", "#FF9F1C", "#00C2A8"];
	function exocomColorFor(name: string): string {
		let h = 0;
		for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
		return EXOCOM_PALETTE[h % EXOCOM_PALETTE.length]!;
	}

	function telemetrySessionId(ctx: ExtensionContext): string {
		return ctx.sessionManager.getSessionId();
	}

	function currentTelemetryInstance(ctx: ExtensionContext): InstanceDescriptor {
		const displayName = exocomSelfStatusLabel(host.identity.name);
		return {
			displayName,
			persona: host.controller.activePersona?.name ?? "",
			model: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "",
			status: ctx.isIdle() ? "idle" : "active",
			pid: process.pid,
			// Clamped HERE, not merely in the producer's `sanitizeInstance`: that one runs only for
			// `instance.started`, so an out-of-range reading would ride `instance.updated` and
			// `instance.heartbeat` out to consumers, where the contract rejects the WHOLE event over
			// the one bad field.
			contextPercent: Math.max(0, Math.min(100, Math.round(ctx.getContextUsage()?.percent ?? 0))),
			exocomEnabled: exocomPlane !== undefined,
			color: exocomColorFor(displayName),
		};
	}

	function publishTelemetryPeers(peers?: DisplayPeer[]): void {
		const producer = host.telemetry;
		if (!producer) return;
		let pool = peers;
		if (!pool) {
			try { pool = exocomPlane?.listPeers() ?? []; } catch { pool = []; }
		}
		const now = Date.now();
		const payload: PeerDescriptor[] = pool.map((peer) => ({
			sessionId: peer.session_id,
			displayName: peer.displayName,
			persona: peer.persona,
			model: peer.model,
			contextPercent: peer.context_pct,
			status: now - Date.parse(peer.heartbeat_at) > EXOCOM.QUIET_AFTER_MS ? "idle" : "online",
			...(peer.color ? { color: peer.color } : {}),
			sent: exocomPlane?.sentToPeer(peer.session_id) ?? 0,
			received: exocomPlane?.receivedFromPeer(peer.session_id) ?? 0,
		}));
		producer.publish("peers.snapshot", { peers: payload });
	}

	// One row per live peer (the registry read itself IS the pool — each peer refreshes its
	// own entry on its own heartbeat, so no ping fan-out is needed here). Best-effort/cosmetic,
	// mirrors renderAgentWidget above.
	function renderExocomWidget(): void {
		if (!host.lastCtx || !exocomPlane) return;
		// The pool read is disk I/O (readdir + a read per entry) and can fail like any other, so it
		// is guarded too — otherwise "best-effort" would be false of the very first statement, and
		// a registry hiccup would escape into whatever tick asked for a repaint. There is nothing
		// to draw without it; the next heartbeat repaints.
		let peers: DisplayPeer[];
		try {
			peers = exocomPlane.listPeers();
		} catch {
			return;
		}
		const now = Date.now();
		peerPresence.publish(projectExocomPeerPresence(peers.map((peer) => ({
			sessionId: peer.session_id,
			name: sanitizePeerField(peer.displayName, 48) || "peer",
			persona: sanitizePeerField(peer.persona, 48),
			model: sanitizePeerField(peer.model, 96),
			...(peer.thinking ? { thinking: peer.thinking } : {}),
			contextPercent: peer.context_pct,
			heartbeatAt: peer.heartbeat_at,
		})), now, EXOCOM.QUIET_AFTER_MS));
		publishTelemetryPeers(peers);
		try {
			const selfPersona = sanitizePeerField(host.controller.activePersona?.name ?? "", 48);
			const ident = exocomSelfWidgetLabel(host.identity.name);
			const roleBit = host.identity.chosen && selfPersona ? ` · ${selfPersona}` : "";
			const scopeBit = exocomScope
				? exocomScope.joined
					? ` · home ${exocomScope.homeWorkspaceLabel} [${exocomScope.homeWorkspaceCode}] → scope [${exocomScope.scopeCode}]`
					: ` · workspace ${exocomScope.homeWorkspaceLabel} [${exocomScope.scopeCode}]`
				: "";
			// This session's own model and context are Pi's footer's to show (live, not on this
			// heartbeat); peer rows keep theirs, which nothing else displays.
			const local = `📡 ${ident}${roleBit}${scopeBit}`;
			const peerRows = peers.map((p) => {
							const quiet = now - Date.parse(p.heartbeat_at) > EXOCOM.QUIET_AFTER_MS;
							const name = sanitizePeerField(p.displayName, 48) || "peer";
							const persona = sanitizePeerField(p.persona, 48);
							const model = sanitizePeerField(p.model, 96);
							const contextPct = Number.isFinite(p.context_pct) ? Math.max(0, Math.min(100, Math.round(p.context_pct))) : 0;
							// Viewer-centric: THIS row's in/out is what WE exchanged with THIS peer, not
							// the peer's own global self-report (which reads inverted from our side).
							const workspace = peerWorkspace(p);
							const workspaceBit = workspace ? ` · ${workspace.same ? "ws" : "external"} ${workspace.label} [${workspace.code}]` : "";
							return `${quiet ? "💤" : "📡"} ${name}${persona ? ` (${persona})` : ""} · ${modelEffortText(shortModel(model) || "?", p.thinking)} · ctx ${contextPct}% · recv ${exocomPlane?.receivedFromPeer(p.session_id) ?? 0} · sent ${exocomPlane?.sentToPeer(p.session_id) ?? 0}${workspaceBit}`;
						});
			const lines = boundDisplayRows(local, peerRows, 7, "exocom_list for the full pool");
			host.lastCtx.ui.setWidget("persona-exocom", compactWidget(lines), { placement: "aboveEditor" });
		} catch {
			/* cosmetic — the widget is best-effort */
		}
		try {
			host.lastCtx.ui.setStatus(
				"persona-exocom",
				`📡 ${exocomSelfStatusLabel(host.identity.name)} · ${exocomScope?.joined ? `scope ${exocomScope.scopeCode} · home ${exocomScope.homeWorkspaceCode}` : `workspace ${exocomScope?.scopeCode ?? "?"}`} · ${peers.length} peer${peers.length === 1 ? "" : "s"} · ${exocomPlane?.totalReceived ?? 0} in · ${exocomPlane?.totalSent ?? 0} out`,
			);
		} catch {
			/* cosmetic */
		}
	}

	// Re-register with the CURRENT persona/model/context% (so a `/persona` switch or a model change
	// is reflected, not a stale snapshot from session_start) and prune dead peers — one unref'd tick
	// covers both heartbeat AND pool refresh. Routed through `plane.heartbeat` rather than a bare
	// `writeEntry`: the plane re-attaches its ed25519 public key on every re-registration, including
	// one that RE-CREATES an entry a peer deleted underneath us (plane.ts) — the key lives nowhere
	// but this process, and an entry without it makes every frame we sign unverifiable.
	function exocomHeartbeatTick(agentDir: string, hash: string, sessionId: string, ep: string, cwd: string): void {
		const plane = exocomPlane;
		const scope = exocomScope;
		if (!plane || !scope) return;
		const persona = sanitizePeerField(host.controller.activePersona?.name ?? "", 48);
		const model = sanitizePeerField(host.lastCtx?.model ? `${host.lastCtx.model.provider}/${host.lastCtx.model.id}` : "", 96);
		const entry: RegistryEntry = {
			session_id: sessionId,
			name: host.identity.name,
			persona,
			purpose: host.controller.activePersona?.description ?? "",
			color: exocomColorFor(host.identity.name),
			model,
			...selfThinking(),
			pid: process.pid,
			endpoint: ep,
			cwd,
			context_pct: Math.round(host.lastCtx?.getContextUsage()?.percent ?? 0),
			inbox: exocomNotifier?.peekPending().length ?? 0,
			heartbeat_at: new Date().toISOString(),
			workspace_id: scope.homeWorkspaceId,
			workspace_code: scope.homeWorkspaceCode,
			workspace_label: scope.homeWorkspaceLabel,
		};
		plane.heartbeat(entry);
		// Everything past the re-registration is local upkeep: sweeping OTHER instances' dead entries
		// and repainting our own widget. Letting a failure there out would be counted as a heartbeat
		// failure and tell the user "peers drop this instance from the pool" — which would be false,
		// since the write above is exactly what keeps us in it. Only the registration decides that.
		try {
			pruneExocom(agentDir, hash, { now: Date.now(), staleMs: EXOCOM.STALE_AFTER_MS });
			if (exocomWaiters.length > 0) currentLedgerState(); // a waiter's peer may have just been pruned
			renderExocomWidget();
		} catch (err) {
			if (process.env.PI_PERSONA_DEBUG) {
				process.stderr.write(`[pi-persona] exocom: pool upkeep failed after a good heartbeat: ${err instanceof Error ? err.message : String(err)}\n`);
			}
		}
	}

	// Join the plane for this session — called from session_start ONCE the persona is applied,
	// so identity + the canUseBus gate reflect the persona actually active. Never throws: a
	// bind/registry failure degrades to "exocom inactive", it must never block a normal session
	// from starting (mirrors the broker host's own fire-and-forget-on-failure discipline).
	async function startExocom(ctx: ExtensionContext): Promise<void> {
		if (!exocomRequested()) return;
		if (!canParticipateInExocom(host.controller.capabilities)) return;
		startupError = undefined;
		endpointBusy = false;
		let restoringInbox = false;
		try {
			if (host.exocomArgs.error) throw new Error(host.exocomArgs.error);
			const sessionId = ctx.sessionManager.getSessionId();
			const requestedDir = host.userAgentDir();
			const scope = exocomScope ?? selectExocomScope(requestedDir, ctx.cwd, host.exocomArgs.joinCode);
			const agentDir = realpathSync.native(requestedDir);
			const hash = scope.scopeWorkspaceId;
			// Identity belongs to the session, including when Exocom is disabled or restarted.
			// Until a name is chosen, the unique provisional label stays distinct from its persona.
			const ep = exocomEndpointFor(agentDir, hash, sessionId, process.platform);
			const persona = sanitizePeerField(host.controller.activePersona?.name ?? "", 48);
			const model = sanitizePeerField(ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "", 96);
			const manager = ctx.sessionManager;
			const owner = transportOwner?.manager === manager && transportOwner.sessionId === sessionId &&
				transportOwner.agentDir === agentDir && transportOwner.hash === hash ? transportOwner : {
					manager, sessionId, agentDir, hash,
					keys: createExocomSigningKeys(),
					budget: new SenderBudget({ windowMs: EXOCOM.SENDER_WINDOW_MS, maxMsgs: EXOCOM.SENDER_MAX_MSGS, maxBytes: EXOCOM.SENDER_MAX_BYTES }),
					seen: new SeenMessages({ ttlMs: EXOCOM.SEEN_TTL_MS }),
				};
			const { budget, seen } = owner;
			exocomWaitNotifier = new IdleCoalescingNotifier<PresentedNotice>({
				isIdle: () => exocomAcceptsDelivery() && host.canDeliverNotifications(),
				deliver: (message, items) => deliverNotice(message, items, "pi-persona"),
				render: (items) => items.map((item) => item.text).join("\n\n"),
				setTimer: (fn, ms) => { const h = setTimeout(fn, ms); h.unref?.(); return h; },
				clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
			});
			// Fenced, attributed follow-up delivery — idle-gated + rate-limited (R6), the same
			// discipline completionNotifier/intercomNotifier/timerNotifier apply above, but through
			// pi.sendMessage (a distinct, labellable custom message) rather than pi.sendUserMessage
			// (mirrors the bridge's own `sendFollowUp` for inbound cross-process text).
			exocomNotifier = new IdleCoalescingNotifier<ExocomNotice>({
				isIdle: () => exocomAcceptsDelivery() && host.canDeliverNotifications(),
				deliver: deliverInboundNotices,
				// A burst of independent peers must not turn one idle wake into an unbounded model
				// payload. Each item is already attributed and peer-fenced by buildInboundDelivery;
				// boundCompletionSurface keeps every retained line's quote prefix (its tail starts at a line
				// break) while retaining a bounded head/tail sample and an actionable drill-down marker.
				render: (items) => boundExocomInboundBatch(items.map((item) => item.text)),
				// Deliver whole peer messages — as many as one wake renders untruncated — and retain the
				// rest in FIFO order; truncating a coalesced burst would silently lose communication that
				// has no other retrieval path. Sized by content, so the drain keeps pace with ordinary
				// traffic instead of being pinned to one message per wake (see completionBatchSize).
				maxBatchItems: (items) => completionBatchSize(items.map((item) => item.text)),
				setTimer: (fn, ms) => {
					const h = setTimeout(fn, ms);
					h.unref?.();
					return h;
				},
				clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
				minIntervalMs: EXOCOM.DELIVER_MIN_INTERVAL_MS,
				maxDeliveries: EXOCOM.DELIVER_MAX_PER_MIN,
			});
			exocomToastNotifier = new IdleCoalescingNotifier<ExocomQueuedToast>({
				// This channel is human-only and deliberately independent from model idleness: it folds a
				// burst of arrivals into one small receipt instead of emitting one toast per peer message.
				isIdle: () => true,
				deliver: (message) => {
					try {
						host.lastCtx?.ui.notify(message, "info");
					} catch {
						/* cosmetic */
					}
				},
				render: formatExocomQueuedBatchToast,
				setTimer: (fn, ms) => {
					const h = setTimeout(fn, ms);
					h.unref?.();
					return h;
				},
				clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
				debounceMs: 200,
			});
			const clearAnsweredWaiters = (answer: LedgerAnswer): boolean => {
				let matched = false;
				for (let i = exocomWaiters.length - 1; i >= 0; i--) {
					const waiter = exocomWaiters[i]!;
					if (waiter.work_key !== answer.work_key || waiter.ask_id !== answer.ask_id) continue;
					clearTimeout(waiter.handle);
					exocomWaiters.splice(i, 1);
					matched = true;
				}
				return matched;
			};
			const collectAnswer = (answer: LedgerAnswer) => {
				// The receipt can be read before the signed frame arrives. Collecting it also
				// consumes that wake and every timeout still armed for the answered question.
				clearAnsweredWaiters(answer);
				seen.seenBefore(answer.from_session, answer.msg_id);
				exocomWaitNotifier?.discard((item) => waitNoticeMatchesAskId(item.text, answer.ask_id));
				exocomNotifier?.discard((item) => waitNoticeMatchesAskId(item.text, answer.ask_id));
				return { status: "answered" as const, answer };
			};
			const armExocomWait = (work_key: string, ask_id: string, timeoutMs: number) => {
				// One snapshot supplies both branches. If an answer commits after this read, the
				// post-registration read below observes it. Taking a second pre-registration
				// snapshot for the pending ask would instead create a gap where the answer removes
				// the ask and we falsely report "no pending outbound ask".
				const initial = currentLedgerState();
				const existing = answerFor(initial, ask_id, sessionId);
				if (existing) {
					if (existing.work_key !== work_key) throw new Error("exocom_wait: work_key does not match the retained answer");
					return collectAnswer(existing);
				}
				const pending = initial.asks.find((ask) => ask.ask_id === ask_id && ask.from_session === sessionId);
				if (!pending) throw new Error(`exocom_wait: no pending outbound ask "${ask_id}"`);
				if (pending.work_key !== work_key) throw new Error("exocom_wait: work_key does not match the pending ask");
				const id = `exocom-wait-${++exocomWaitSeq}`;
				const handle = setTimeout(() => {
					const idx = exocomWaiters.findIndex((w) => w.id === id);
					if (idx >= 0) exocomWaiters.splice(idx, 1);
					try {
						const landed = answerFor(currentLedgerState(), ask_id, sessionId);
						if (landed) {
							collectAnswer(landed);
							exocomWaitNotifier?.notify(answerNotice(landed));
						} else {
							exocomWaitNotifier?.notify({ text: `[pi-persona] exocom wait timed out after ${timeoutMs}ms · work_key=${work_key} ask_id=${ask_id}` });
						}
					} catch (error) {
						exocomWaitNotifier?.notify({ text: `[pi-persona] exocom wait could not read the ledger · ask_id=${ask_id} · ${error instanceof Error ? error.message : String(error)}` });
					}
				}, timeoutMs);
				handle.unref?.();
				const waiter: ExocomWaiter = { id, work_key, ask_id, handle };
				exocomWaiters.push(waiter);
				const disarm = (): void => {
					clearTimeout(handle);
					const idx = exocomWaiters.indexOf(waiter);
					if (idx >= 0) exocomWaiters.splice(idx, 1);
				};
				// Close the small cross-process window between the first read and waiter registration.
				let raced: LedgerAnswer | undefined;
				try {
					raced = answerFor(currentLedgerState(), ask_id, sessionId);
				} catch (error) {
					// The tool call is failing, so it must not leave a hidden waiter that later starts
					// an unrelated Pi turn with a timeout/read-error follow-up.
					disarm();
					throw error;
				}
				if (raced) {
					return collectAnswer(raced);
				}
				return { status: "waiting" as const, id };
			};
			const dispatchSemantic = async (frame: ExocomSemanticFrame): Promise<{ msg_id: string; peerWakeDeferred?: true }> => {
				const plane = exocomPlane;
				if (!plane) throw new Error("exocom is not active for this persona");
				if (!exocomLedgerFile) throw new Error("exocom ledger is not available");
				let target: DisplayPeer | undefined;
				if (frame.kind === "ask" || (frame.kind === "offer" && frame.to_session !== undefined)) {
					target = plane.listPeers().find((peer) => peer.session_id === frame.to_session);
					if (!target) throw new Error(`exocom: unknown peer session "${frame.to_session}"`);
				} else if (frame.kind === "answer") {
					const ask = currentLedgerState().asks.find((candidate) => candidate.ask_id === frame.ask_id);
					if (!ask) throw new Error(`exocom: answer for unknown ask_id "${frame.ask_id}"`);
					try {
						target = plane.listPeers().find((peer) => peer.session_id === ask.from_session);
					} catch {
						// The answer is a ledger transition first. Registry uncertainty may defer the
						// immediate wake, but must not keep the receiver trapped behind the ask gate.
					}
				}
				if (collaborationWriteIntent(frame, currentLedgerState())
					&& (exocomScope?.joined === true || (host.controller.capabilities && !canCallTool(host.controller.capabilities, "exocom_claim")))) {
					throw new Error("exocom: this session cannot claim write paths in the selected scope");
				}
				const applied = commitLedgerEvent(exocomLedgerFile, frame, {
					prune: currentLedgerPruneOptions,
					canClaim: exocomScope?.joined !== true && (!host.controller.capabilities || canCallTool(host.controller.capabilities, "exocom_claim")),
				});
				if (!applied.ok) throw new Error(`exocom: ${applied.error}`);
				if (applied.duplicate === true) return { msg_id: frame.msg_id };
				// Claims/progress/releases are authoritative in the shared ledger and need no postcard.
				// Ask/answer use the wire only as a signed immediate-wake signal; durable state remains
				// recoverable if that signal fails.
				if (frame.kind === "answer" && !target) {
					try {
						host.lastCtx?.ui.notify("exocom: ledger updated, but answer wake was deferred.", "warning");
					} catch { /* the durable result is still recoverable from the ledger */ }
					return { msg_id: frame.msg_id, peerWakeDeferred: true };
				}
				if (target && (frame.kind === "ask" || frame.kind === "answer" || frame.kind === "offer")) {
					try {
						await plane.sendSemantic(target.target, frame);
					} catch {
						try {
							host.lastCtx?.ui.notify(
								`exocom: ledger updated, but ${frame.kind} wake to ${target.displayName} was deferred.`,
								"warning",
							);
						} catch { /* the durable result is still recoverable from the ledger */ }
						return { msg_id: frame.msg_id, peerWakeDeferred: true };
					}
				}
				return { msg_id: frame.msg_id };
			};

			const plane = new ExocomPlane({
				agentDir,
				hash,
				identity: {
					session_id: sessionId,
					get name() { return host.identity.name; },
					persona,
					purpose: host.controller.activePersona?.description ?? "",
					color: exocomColorFor(host.identity.name),
					model,
					endpoint: ep,
					cwd: ctx.cwd,
					workspace: {
						id: scope.homeWorkspaceId,
						code: scope.homeWorkspaceCode,
						label: scope.homeWorkspaceLabel,
					},
				},
				getCard: () => ({
					name: host.identity.name,
					persona: sanitizePeerField(host.controller.activePersona?.name ?? "", 48),
					model: sanitizePeerField(host.lastCtx?.model ? `${host.lastCtx.model.provider}/${host.lastCtx.model.id}` : "", 96),
					...selfThinking(),
					context_pct: Math.round(host.lastCtx?.getContextUsage()?.percent ?? 0),
					inbox: exocomNotifier?.peekPending().length ?? 0,
				}),
				onInbound: (msg, fromEntry) => {
					if (!exocomAcceptsDelivery()) return { accepted: false, reason: "receiver starting or stopping" };
					const pending = exocomNotifier?.peekPending() ?? [];
					const queued = pending.length;
					if (pending.some((item) => item.receipt?.sender === msg.from_session && item.receipt.id === msg.msg_id)) {
						seen.seenBefore(msg.from_session, msg.msg_id);
						return { accepted: true, duplicate: true };
					}
					if (queued >= EXOCOM_INBOX_MAX) {
						// An accepted id stays accepted even when a later arrival filled the queue.
						// A genuinely new id must remain retryable after the queue drains.
						if (seen.seenBefore(msg.from_session, msg.msg_id)) return { accepted: true, duplicate: true };
						seen.forget(msg.from_session, msg.msg_id);
						if (!exocomInboxFull) {
							exocomInboxFull = true;
							try {
								host.lastCtx?.ui.notify(`exocom: inbox full (${queued} undelivered peer messages) — refusing further messages until it drains.`, "warning");
							} catch {
								/* cosmetic */
							}
						}
						return { accepted: false, reason: `receiver inbox full (${queued} queued) — retry once it drains` };
					}
					exocomInboxFull = false;
					// Attribution from the REGISTRY entry keyed by the connecting session — never from
					// msg.from_name (the envelope's own self-report, not to be trusted; see inbound.ts).
					// Sanitized (I2): fromEntry.name/persona are PEER-WRITTEN registry fields, and
					// The inbound builder places this label OUTSIDE the quote — a CR/LF-laden name must
					// not be able to inject pseudo-instructions there.
					const peerName = sanitizePeerField(
						fromEntry ? (exocomPlane?.humanDisplayLabelFor(fromEntry) ?? fromEntry.name) : msg.from_session,
						48,
					) || "peer";
					const peerPersona = sanitizePeerField(fromEntry?.persona ?? "", 48);
					const label = peerPersona ? `${peerName} (${peerPersona})` : peerName;
					// The reply hint is a stable qualified token from the authenticated registry entry,
					// not the human display name. Raw names are shared by live twins and can become stale
					// between delivery and the model's reply; the plane caches this token with the sender's
					// endpoint/key so it remains routable even after registry pruning. Attribution remains
					// the separate sanitized human label above.
					const replyTarget = fromEntry ? exocomPlane?.replyTargetFor(fromEntry) : undefined;
					const decision = buildInboundDelivery(msg, label, {
						budget, seen,
						injectMaxBytes: EXOCOM.INJECT_MAX_BYTES,
						...(replyTarget ? { replyTarget } : {}),
					});
					const disposition = exocomInboundDisposition(decision);
					host.telemetry?.publish("message.received", {
						id: msg.msg_id,
						channel: "exocom",
						from: fromEntry?.session_id ?? msg.from_session,
						to: sessionId,
						kind: "message",
						status: disposition.accepted ? "delivered" : "rejected",
						expectsReply: false,
						size: Buffer.byteLength(msg.text, "utf8"),
						...(msg.in_reply_to ? { replyTo: msg.in_reply_to } : {}),
					});
					if ("deliver" in decision) {
						exocomNotifier?.notify({ text: decision.deliver, message: { ...decision.message, from: peerName }, receipt: { sender: msg.from_session, id: msg.msg_id } });
						// Never inject peer text into a live model turn. A compact human-only toast makes
						// receipt visible while a long tool loop keeps the follow-up idle-gated.
						if (host.lastCtx?.isIdle() !== true) {
							exocomToastNotifier?.notify({ label, inReplyTo: msg.in_reply_to });
						}
					}
					// Plane accounting happens after this callback returns. Defer the render one
					// microtask so the inbound counter shown in the widget is the post-ACK value.
					queueMicrotask(() => {
						if (host.disposed) return;
						try {
							renderExocomWidget();
						} catch {
							/* cosmetic */
						}
					});
					return disposition;
				},
				onSemantic: (frame, fromEntry) => {
					if (!exocomAcceptsDelivery()) return { accepted: false, reason: "receiver starting or stopping" };
					if (!exocomLedgerFile) return { accepted: false, reason: "ledger unavailable" };
					if (seen.seenBefore(frame.from_session, frame.msg_id)) return { accepted: true, duplicate: true };
					const bytes = Buffer.byteLength(JSON.stringify(frame), "utf8");
					if (!budget.allow(frame.from_session, bytes)) {
						seen.forget(frame.from_session, frame.msg_id);
						return { accepted: false, reason: "semantic rate budget" };
					}
					let state: LedgerState;
					try {
						state = currentLedgerState();
					} catch (error) {
						seen.forget(frame.from_session, frame.msg_id);
						return { accepted: false, reason: error instanceof Error ? error.message : "ledger unavailable" };
					}
					const label = exocomPlane?.humanDisplayLabelFor(fromEntry) ?? fromEntry.session_id;
					if (frame.kind === "offer") {
						const delivery = deliverCollaborationOffer(frame, state, sessionId, label, Date.now());
						if (!delivery.accepted) { seen.forget(frame.from_session, frame.msg_id); return delivery; }
						if (delivery.notice) exocomNotifier?.notify({
							text: delivery.notice.text, openEventId: frame.msg_id,
							message: { from: label, text: delivery.notice.preview, id: frame.offer_id, kind: "offer" },
						});
					} else if (frame.kind === "ask") {
						if (frame.to_session !== sessionId) {
							seen.forget(frame.from_session, frame.msg_id);
							return { accepted: false, reason: "ask addressed to another session" };
						}
						const stored = state.asks.find((ask) => ask.msg_id === frame.msg_id && ask.ask_id === frame.ask_id && ask.to_session === sessionId);
						if (!stored) {
							seen.forget(frame.from_session, frame.msg_id);
							return { accepted: false, reason: "ask is not durable in the shared ledger" };
						}
						const block = pendingAskBlock([stored], () => label);
						if (block) exocomNotifier?.notify({
							text: block,
							openEventId: stored.msg_id,
							message: { from: label, text: stored.question, id: stored.ask_id, kind: "ask" },
						});
					} else {
						const stored = answerFor(state, frame.ask_id, sessionId);
						if (!stored || stored.msg_id !== frame.msg_id || stored.work_key !== frame.work_key) {
							seen.forget(frame.from_session, frame.msg_id);
							return { accepted: false, reason: "answer is not durable for this requester" };
						}
						const notifier = clearAnsweredWaiters(stored) ? exocomWaitNotifier : exocomNotifier;
						notifier?.notify(answerNotice(stored, label));
					}
					return { accepted: true };
				},
				onPoolChange: () => renderExocomWidget(),
				onSent: () => renderExocomWidget(),
			}, owner.keys);
			const ledgerFile = ledgerPath(agentDir, hash);
			await plane.start((publish) => {
				// All tool accessors stay closed until both registration and ledger admission succeed.
				registerExocomTools(pi, () => exocomPlane, (raw) => {
					return host.identity.rename(raw, host.lastCtx ?? ctx);
				}, () => exocomScope);
				registerExocomWorkTools(pi, {
					getPlane: () => exocomPlane,
					sessionId: () => sessionId,
					name: () => host.identity.name,
					now: () => Date.now(),
					canClaim: () => exocomScope?.joined !== true,
					resolveTarget: (target) => {
						const plane = exocomPlane;
						if (!plane) throw new Error("exocom is not active for this persona");
						return plane.resolvePeer(target).session_id;
					},
					dispatch: dispatchSemantic,
					armWait: armExocomWait,
					ledger: () => currentLedgerState(),
					labelFor: peerLabelFor,
				});
				registerExocomCollaborationTools(pi, {
					getPlane: () => exocomPlane,
					sessionId: () => sessionId, name: () => host.identity.name, now: () => Date.now(),
					canClaim: () => exocomScope?.joined !== true,
					canCallTool: (name) => !host.controller.capabilities || canCallTool(host.controller.capabilities, name),
					resolveTarget: (target) => {
						if (!exocomPlane) throw new Error("exocom is not active for this persona");
						return exocomPlane.resolvePeer(target).session_id;
					},
					dispatch: dispatchSemantic, ledger: currentLedgerState, labelFor: peerLabelFor,
					targetForSession: (id) => exocomPlane?.listPeers().find((peer) => peer.session_id === id)?.target,
				});
				registerExocomProfileTool(pi, () => exocomPlane);
				// Pi applies the host's tool selectors when each registration refreshes its registry.
				// A filtered-out closer leaves the peer unable to answer or decline an incoming ask.
				if (!pi.getAllTools().some((tool) => tool.name === "exocom_answer")) {
					throw new Error("Allow exocom_answer in the Pi session's tool selection to join Exocom.");
				}
				admitLedgerSession(ledgerFile, sessionId, Date.now(), EXOCOM.LEDGER_RESULT_TTL_MS, publish);
			});
			transportOwner = owner;
			exocomScope = scope;
			exocomPlane = plane;
			exocomSessionId = sessionId;
			exocomLedgerFile = ledgerFile;
			exocomAgentDir = agentDir;
			refreshIdentity = () => exocomHeartbeatTick(agentDir, hash, sessionId, ep, ctx.cwd);
			renderExocomWidget();
			// A throw from a bare timer callback is an uncaughtException — it would take the whole host
			// session down over a transient registry write error (a full volume, an AV-held destination,
			// a prune racing our rename). exocom failures must never block a normal session, so the tick
			// is contained here; a failure that PERSISTS is still surfaced (see the report policy) rather
			// than leaving the user with a plane no peer can see.
			exocomHeartbeat = setInterval(() => {
				try {
					exocomHeartbeatTick(agentDir, hash, sessionId, ep, ctx.cwd);
					exocomHeartbeatFailures = 0;
				} catch (err) {
					exocomHeartbeatFailures += 1;
					const message = err instanceof Error ? err.message : String(err);
					if (process.env.PI_PERSONA_DEBUG) {
						process.stderr.write(`[pi-persona] exocom: heartbeat failed (${exocomHeartbeatFailures}×): ${message}\n`);
					}
					if (shouldReportHeartbeatFailure(exocomHeartbeatFailures)) {
						try {
							host.lastCtx?.ui.notify(
								`exocom: heartbeat failed ${exocomHeartbeatFailures}× in a row (${toastCause(message)}) — peers drop this instance from the pool until it recovers.`,
								"warning",
							);
						} catch {
							/* cosmetic */
						}
					}
				}
			}, EXOCOM.HEARTBEAT_MS);
			exocomHeartbeat.unref?.();
			// Makes maxDeliveries a per-MINUTE ceiling (R6) instead of a one-shot lifetime cap.
			exocomResetTimer = setInterval(() => exocomNotifier?.resetDeliveries(), 60_000);
			exocomResetTimer.unref?.();
			// Bind, tool selection and ledger admission all succeeded. Only now spend the
			// original authorization and validate the snapshot against the current branch and scope.
			const restoreId = takeReloadId(manager);
			const snapshot = restoreId ? consumeReload(ctx, restoreId, scope) : takeHeld(ctx, agentDir);
			if (snapshot) {
				restoringInbox = true;
				for (const item of snapshot.items) {
					if (!plane.restoreInboundContext(item.context)) throw new Error("invalid restored peer reply context");
					seen.seenBefore(item.receipt.sender, item.receipt.id);
					exocomNotifier.notify({ text: item.text, ...(item.message ? { message: item.message } : {}), receipt: item.receipt });
				}
			}
			// Open delivery only after the restored FIFO is ready.
			exocomStarted = true;
			exocomNotifier.kick();
		} catch (err) {
			startupError = formatExocomStartupError(err);
			if (restoringInbox) reloadWarning(ctx);
			else if (peekReloadId(ctx.sessionManager)) {
				inboxNotice(ctx, "pending peer messages could not be restored on this attempt; the original handoff remains pending with its expiry unchanged.");
			}
			// A refused bind never replaced the paused transport. Leave its
			// checkpoint intact for a retry; startExocom rechecks the owner.
			await stopExocom(undefined, !exocomPlane && transportOwner !== undefined);
			const busy = isExocomEndpointBusy(err);
			endpointBusy = busy;
			let surfacedInUi = false;
			if (ctx.hasUI) {
				try {
					ctx.ui.notify(busy ? startupError : `exocom failed to start: ${toastCause(startupError)}`, busy ? "warning" : "error");
					surfacedInUi = true;
				} catch {
					/* the session may already be tearing down; stderr remains available */
				}
			}
			if (!surfacedInUi) process.stderr.write(`[pi-persona] ${busy ? startupError : `exocom: failed to start: ${startupError}`}\n`);
			if (process.env.PI_PERSONA_DEBUG && (surfacedInUi || busy)) {
				const detail = err instanceof Error ? err.message : String(err);
				process.stderr.write(`[pi-persona] exocom: ${busy ? "bind diagnostic" : "failed to start"}: ${detail}\n`);
			}
		}
	}

	/**
	 * `agent_name` refuses a joined session (`exocom_name` names it), so it is not offered there.
	 * The flag stays set until the tool is actually back: a persona that denies it at the exit must
	 * not lose it for the next one. `forSnapshot` restores it whatever the persona allows, for the
	 * loadout Pi saves at a reload (the persona controller has already restored its own part).
	 */
	let agentNameHidden = false;
	function syncExocomActiveTools(forSnapshot = false): void {
		try {
			const available = new Set(pi.getAllTools().map((tool) => tool.name));
			const active = new Set(pi.getActiveTools());
			const caps = host.controller.capabilities;
			const enabled = exocomPlane !== undefined && canParticipateInExocom(caps);
			let changed = false;
			for (const name of EXOCOM_TOOL_NAMES) {
				if (!available.has(name)) continue;
				const scopeAllows = name !== "exocom_claim" || exocomScope?.joined !== true;
				const allowed = enabled && scopeAllows && (!caps || canCallTool(caps, name));
				if (allowed && !active.has(name)) {
					active.add(name);
					changed = true;
				} else if (!allowed && active.delete(name)) {
					changed = true;
				}
			}
			if (exocomPlane !== undefined) {
				if (active.delete("agent_name")) agentNameHidden = changed = true;
			} else if (agentNameHidden && (forSnapshot || !caps || canCallTool(caps, "agent_name"))) {
				// Only what this function hid comes back.
				agentNameHidden = false;
				if (available.has("agent_name") && !active.has("agent_name")) {
					active.add("agent_name");
					changed = true;
				}
			}
			if (changed) pi.setActiveTools([...active]);
		} catch {
			/* a stale runtime is already shutting down; live tool getters still fail closed */
		}
	}

	// Idempotent: recompute the gate and start/stop the plane to match. `startExocom` only ever
	// runs at `session_start`, so a mid-session persona change (a/persona switch, the f8 cycle)
	// would otherwise leave a stale decision in place until the next heartbeat (up to
	// HEARTBEAT_MS later) — or, worse, never revoke a plane that should now be denied
	// (containment leak: the persona changed to one whose canUseBus is false, but the plane, its
	// tools, and inbound delivery all keep running under the OLD identity). Every other canUseBus
	// consumer (engine/adapter.ts, engine/inproc.ts, the buildEngine call sites) reads
	// `host.controller.capabilities` FRESH at bind time — this does the same for exocom. Already
	// running and still gated on ⇒ a no-op (the heartbeat already relabels under the new persona).
	async function applyExocomGate(ctx: ExtensionContext): Promise<void> {
		const requested = exocomRequested();
		if (requested && canParticipateInExocom(host.controller.capabilities)) {
			if (!exocomPlane) await startExocom(ctx);
		} else {
			// Muting keeps the one-use receipt pending. Explicitly disabling Exocom discards it.
			if (!requested) {
				const id = takeReloadId(ctx.sessionManager);
				if (id) consumeReload(ctx, id);
			}
			if (exocomPlane) await stopExocom(ctx, true);
		}
		syncExocomActiveTools();
	}
	// Serialize bind, persona changes and shutdown so teardown also joins a pending registration.
	let exocomReconcile: Promise<void> = Promise.resolve();
	function queueExocom(op: () => Promise<void>): Promise<void> {
		const next = exocomReconcile.then(op);
		// A rejected transition must not wedge every later one behind it (startExocom already
		// degrades on its own; this only keeps the queue's tail alive).
		exocomReconcile = next.catch(() => {});
		return next;
	}
	function reconcileExocom(ctx: ExtensionContext, reload?: boolean): Promise<void> {
		return queueExocom(() => {
			if (reload === false && takeReloadId(ctx.sessionManager)) reloadWarning(ctx);
			return applyExocomGate(ctx);
		});
	}

	// Every mid-session persona change funnels through here. Besides re-gating exocom, the incoming
	// persona starts with a clean by-hand run: the nudge's streak, cumulative burn, and backoff
	// belong to the persona that accumulated them (nudge.ts's reset contract), so leaving them in
	// place would bill persona A's sweep to B's first command — and let A's fired nudges suppress
	// B's legitimate early ones.
	async function onPersonaChanged(ctx: ExtensionContext): Promise<void> {
		host.delegationNudge.reset();
		await reconcileExocom(ctx);
	}

	// Clean shutdown: stop timers, best-effort `bye` + registry cleanup (plane.stop()). Pi's own
	// session_shutdown already fires on Ctrl+C/SIGHUP/SIGTERM (not just a normal exit), so wiring
	// teardown only here — like the broker teardown above — covers every exit path without a
	// redundant raw process.on(SIGINT/SIGTERM) handler.
	async function stopExocom(handoff?: ExtensionContext, pause = false): Promise<void> {
		const wasActive = exocomStarted;
		exocomStarted = false;
		if (!pause) transportOwner = undefined;
		if (exocomHeartbeat) {
			clearInterval(exocomHeartbeat);
			exocomHeartbeat = undefined;
		}
		exocomHeartbeatFailures = 0; // a later re-start reports its own first failure, not this plane's tail
		if (exocomResetTimer) {
			clearInterval(exocomResetTimer);
			exocomResetTimer = undefined;
		}
		if (!handoff) exocomNotifier?.cancel();
		if (pause && handoff && (exocomNotifier?.peekPending().some(item => !item.receipt) ||
			exocomWaiters.length || exocomWaitNotifier?.peekPending().length)) {
			inboxNotice(handoff, "disconnect interrupted pending requests, offers or waits. Check shared work after rejoining; these notifications are not replayed.");
		}
		exocomWaitNotifier?.cancel();
		exocomWaitNotifier = undefined;
		for (const waiter of exocomWaiters) clearTimeout(waiter.handle);
		exocomWaiters.length = 0;
		// A clean shutdown best-effort relinquishes every slice/question owned by this exact session.
		// Crash or write-failure recovery is the registry-liveness prune.
		if (wasActive) {
			try {
				const state = currentLedgerState();
				const workKeys = new Set([
					...state.claims.filter((claim) => claim.from_session === exocomSessionId).map((claim) => claim.work_key),
					...state.asks.filter((ask) => ask.from_session === exocomSessionId).map((ask) => ask.work_key),
					...(state.collaboration?.tasks.filter((task) => !task.finished && (task.taken?.from_session ?? task.created.from_session) === exocomSessionId).map((task) => task.created.work_key) ?? []),
				]);
				for (const work_key of workKeys) {
					const released = commitLedgerEvent(exocomLedgerFile, {
						kind: "release",
						work_key,
						from_session: exocomSessionId,
						from_name: host.identity.name || exocomSessionId,
						msg_id: randomUUID(),
						ts: new Date().toISOString(),
					}, { prune: currentLedgerPruneOptions });
					// A failed ledger transaction affects this whole ledger. Drop the lease below
					// so peers reconcile the rest, instead of spending a lock retry window per key.
					if (!released.ok && "transactionFailed" in released) break;
				}
			} catch {
				/* Teardown stays best-effort; registry lease reconciliation handles a crash-equivalent. */
			}
		}
		if (exocomPlane) {
			const plane = exocomPlane;
			// Revoke every tool's live accessor before the first asynchronous step in teardown.
			exocomPlane = undefined;
			refreshIdentity = undefined;
			peerPresence.publish([]);
			try {
				publishTelemetryPeers([]);
			} catch {
				/* the dying instance's last roster must not linger as live presence */
			}
			let stopped = false;
			try {
				await plane.stop(pause ? "pause" : "leave");
				stopped = true;
			} catch {
				transportOwner = undefined;
				/* never block shutdown on a teardown error */
			}
			if (handoff) {
				const queued = exocomNotifier?.peekPending().filter((item) => item.receipt !== undefined) ?? [];
				if (queued.length > 0) {
					try {
						const items = queued.map((item) => {
							const receipt = item.receipt!;
							const context = plane.getInboundContext(receipt.sender, receipt.id);
							if (!context) throw new Error("missing authenticated reply context");
							return { ...item, receipt, context };
						});
						const snapshot = stopped && exocomScope && createReloadSnapshot(randomUUID(), exocomSessionId, exocomScope.scopeWorkspaceId, exocomAgentDir, Date.now(), items);
						if (!snapshot) throw new Error("invalid reload snapshot");
						if (pause) holdInbox(handoff, snapshot);
						else storeReload(handoff, snapshot);
					} catch { reloadWarning(handoff); }
				}
			}
		}
		exocomNotifier?.cancel();
		exocomNotifier = undefined;
		exocomLedgerFile = "";
		exocomAgentDir = "";
		exocomSessionId = "";
		writeWarnings.clear();
		exocomInboxFull = false;
		exocomToastNotifier?.cancel();
		exocomToastNotifier = undefined;
		try {
			host.lastCtx?.ui.setWidget("persona-exocom", undefined, { placement: "aboveEditor" });
		} catch {
			/* cosmetic */
		}
		try {
			host.lastCtx?.ui.setStatus("persona-exocom", undefined);
		} catch {
			/* cosmetic */
		}
		syncExocomActiveTools(handoff !== undefined && !pause);
	}
	return {
		refreshIdentity() { refreshIdentity?.(); },
		reconcile: reconcileExocom,
		queue: queueExocom,
		async stop(reloadCtx) {
			if (!reloadCtx && host.lastCtx && takeReloadId(host.lastCtx.sessionManager)) reloadWarning(host.lastCtx);
			if (held) {
				if (reloadCtx) {
					try {
						const snapshot = takeHeld(reloadCtx, realpathSync.native(host.userAgentDir()));
						if (snapshot) storeReload(reloadCtx, snapshot);
					} catch { reloadWarning(reloadCtx); }
				} else if (host.lastCtx) inboxNotice(host.lastCtx, "held peer messages discarded undelivered at shutdown.");
				if (held) { clearTimeout(held.timer); held = undefined; }
			}
			await stopExocom(reloadCtx);
		},
		onPersonaChanged,
		syncActiveTools: syncExocomActiveTools,
		telemetrySessionId,
		currentTelemetryInstance,
		publishTelemetryPeers,
		get plane() { return exocomPlane; },
		peerSnapshot: () => peerPresence.snapshot(),
		onPeersChanged: (listener) => peerPresence.onChange(listener),
		get name() { return host.identity.name; },
		get startupError() { return startupError; },
		get endpointBusy() { return endpointBusy; },
		get namedByModel() { return host.identity.chosen; },
		get scope() { return exocomScope; },
		renderWidget: renderExocomWidget,
		get ledgerFile() { return exocomLedgerFile; },
		pendingAsks: pendingAsksFor,
		pendingAskPrompt: pendingAskPromptFor,
		ledgerState: currentLedgerState,
		get sessionId() { return exocomSessionId; },
		peerLabelFor,
		writeWarnings,
		get notifier() { return exocomNotifier; },
		get waitNotifier() { return exocomWaitNotifier; },
		kickWait() { exocomWaitNotifier?.kick(); },
	};
}
