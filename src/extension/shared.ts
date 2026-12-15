/**
 * Small leaf helpers shared by the extension composition root and extracted hook/tool modules.
 * This module must not import `extension.ts` or any of the registration modules that consume it.
 */
import { type ExtensionAPI, type KeybindingHints } from "@earendil-works/pi-coding-agent";

import { sanitizeDisplayLabel } from "../core/display-label.ts";
import { boundCompletionSurface, MAX_COMPLETION_REPORT_CHARS } from "../engine/async.ts";
import type { InboundDecision } from "../exocom/inbound.ts";
import { EXOCOM } from "../exocom/limits.ts";
import type { DisplayPeer, ExocomInboundResult } from "../exocom/plane.ts";
import { compactInlineText } from "../ui/presentation.ts";
import type { CommunicationMessage } from "../ui/communication-card.ts";

const PI_PERSONA_TOOL_ERROR = "__piPersonaToolError";

export function failureDetails<T extends object>(details: T): T & { __piPersonaToolError: true } {
	return { ...details, [PI_PERSONA_TOOL_ERROR]: true };
}

export function piPersonaToolErrorPatch(details: unknown): { isError: true; details: Record<string, unknown> } | undefined {
	if (!details || typeof details !== "object" || Array.isArray(details)) return undefined;
	const record = details as Record<string, unknown>;
	if (record[PI_PERSONA_TOOL_ERROR] !== true) return undefined;
	const clean = { ...record };
	delete clean[PI_PERSONA_TOOL_ERROR];
	return { isError: true, details: clean };
}

export function canDeliverPersonaNotification(orchestrating: boolean, processingDeferred: boolean, hostIdle: boolean): boolean {
	return !orchestrating && !processingDeferred && hostIdle;
}

export function sanitizePeerField(value: string, max: number): string {
	return value
		.normalize("NFKC")
		.replace(/[^A-Za-z0-9._/@:+#-]+/g, "-")
		.replace(/-{2,}/g, "-")
		.replace(/^[-._/@:+#]+|[-._/@:+#]+$/g, "")
		.slice(0, max);
}

export function sanitizeLabel(s: string): string {
	return sanitizePeerField(s, 80) || "peer";
}

const EXOCOM_ROUTING_TOKEN = /@([a-f0-9]{24})$/i;

/** Mirror transport routing for observability: a qualified target's readable prefix may be stale
 * after rename, while its session-hash suffix remains authoritative. Ambiguity emits no speculative
 * edge; the transport will fail the same collision closed. */
export function canonicalExocomTelemetryTargets(
	peers: ReadonlyArray<Pick<DisplayPeer, "session_id" | "displayName" | "target">>,
	target: string,
): string[] {
	if (target === "*") return peers.map((peer) => peer.session_id);
	const routing = EXOCOM_ROUTING_TOKEN.exec(target);
	if (routing) {
		const suffix = routing[1]!.toLowerCase();
		const matches = peers.filter((peer) => EXOCOM_ROUTING_TOKEN.exec(peer.target)?.[1]?.toLowerCase() === suffix);
		return matches.length === 1 ? [matches[0]!.session_id] : [];
	}
	const display = peers.find((peer) => peer.displayName === target);
	return display ? [display.session_id] : [];
}

export function exocomInboundDisposition(decision: InboundDecision): ExocomInboundResult {
	if ("deliver" in decision) return { accepted: true };
	if ("duplicate" in decision) return { accepted: true, duplicate: true };
	return { accepted: false, reason: decision.drop };
}

export function formatExocomQueuedToast(label: string, inReplyTo: string | undefined): string {
	return `exocom: ${inReplyTo === undefined ? "message" : "reply"} from ${label} queued`;
}

export interface ExocomQueuedToast {
	label: string;
	inReplyTo: string | undefined;
}

export function formatExocomQueuedBatchToast(items: readonly ExocomQueuedToast[]): string {
	if (items.length === 0) return "";
	const first = items[0]!;
	if (items.length === 1) return formatExocomQueuedToast(first.label, first.inReplyTo);
	const counts = new Map<string, number>();
	for (const item of items) counts.set(item.label, (counts.get(item.label) ?? 0) + 1);
	const senders = [...counts.entries()];
	const visible = senders.slice(0, 3).map(([label, count]) => count > 1 ? `${label} ×${count}` : label);
	const omitted = senders.length - visible.length;
	return `exocom: ${items.length} messages/replies queued from ${visible.join(", ")}${omitted > 0 ? `, +${omitted} more` : ""}`;
}

export function boundExocomInboundBatch(items: readonly string[]): string {
	return boundCompletionSurface(
		items.join("\n\n"),
		"exocom inbound message truncated: it is larger than one delivery carries",
	);
}

/** How many LEADING items of a queue one delivery carries untruncated: the largest prefix whose
 *  `\n\n`-joined text stays within the completion bound, never fewer than one. The rest stay queued
 *  for a later delivery. Shared by the planes whose items have no other retrieval path (Exocom
 *  inbound messages, a child's blocking asks). */
export function completionBatchSize(items: readonly string[]): number {
	let chars = 0;
	let count = 0;
	for (const item of items) {
		const withItem = chars + (count > 0 ? 2 : 0) + item.length;
		if (count > 0 && withItem > MAX_COMPLETION_REPORT_CHARS) break;
		chars = withItem;
		count += 1;
	}
	return Math.max(1, count);
}

export const EXOCOM_INBOX_MAX = 3 * EXOCOM.SENDER_MAX_MSGS;

/** A headless session (`pi -p`): a launching tool joins its run before returning, because nothing would
 *  deliver a follow-up once the process exits. Interactive (TUI/RPC) sessions launch and return a receipt. */
export function isInline(ctx: { hasUI?: boolean }): boolean {
	return ctx.hasUI !== true;
}

/** The same delivery boundary applies to alarms, watches and jobs before launch. */
export const WAKE_DELIVERY = "Interactive: work on, then end turn. Headless: only wakes before the turn ends.";

/**
 * The closing advice of a `timer`/`monitor` arm result. Headless `pi -p` exits when the turn settles,
 * so a wake lands only if it fires first: ending the turn to wait for one would drop it.
 */
export function armWakeAdvice(ctx: { hasUI?: boolean } | undefined, noun: string, pending: string, interactive: string): string {
	return ctx?.hasUI === false
		? `Headless pi -p: the process exits when this turn settles, so this ${noun} wakes you only if it fires before then. Do not end your turn expecting it; finish inline, or report the ${pending} as pending.`
		: interactive;
}

export function sendPersonaFollowUp(
	pi: Pick<ExtensionAPI, "sendMessage">,
	content: string,
	customType = "pi-persona",
	details?: unknown,
): void {
	const body = customType === "pi-persona" ? content.replace(/^\[pi-persona\]\s*/, "") : content;
	pi.sendMessage(
		{ customType, content: body, display: true, ...(details === undefined ? {} : { details }) },
		{ deliverAs: "followUp", triggerTurn: true },
	);
}

export function expandDetailHint(hints?: Pick<KeybindingHints, "keyHint">): string {
	return hints?.keyHint?.("app.tools.expand", "to expand") ?? "expand to see full detail";
}

export function formatCouncilCallLabel(strategy: string, roster: string): string {
	const safeStrategy = compactInlineText(strategy, { maxChars: 80 }) || "?";
	const safeRoster = compactInlineText(roster, { maxChars: 80 }) || "?";
	return `council ${safeStrategy}${strategy === roster ? "" : ` · ${safeRoster}`}`;
}

/** Delivery text remains authoritative; optional metadata is only its operator presentation. */
export interface PresentedNotice {
	text: string;
	message?: CommunicationMessage;
}

export interface PendingAsk extends PresentedNotice {
	askId: string;
}

export function reconcileAnsweredAsk(
	askId: string,
	notifier: { discard: (pred: (item: PendingAsk) => boolean) => void },
	inbox: { takeWhere: (handle: string, pred: (env: { id: string }) => boolean) => unknown },
	handle: string,
): void {
	notifier.discard((item) => item.askId === askId);
	inbox.takeWhere(handle, (env) => env.id === askId);
}

export function shouldReportHeartbeatFailure(consecutiveFailures: number): boolean {
	return consecutiveFailures === 1 || consecutiveFailures % 10 === 0;
}

/** One bounded, terminal-safe cause line for an operator toast. Error `message`s interpolate raw
 *  provider/filesystem text (multi-line, ANSI-capable) — every toast that embeds one goes through
 *  this so the notification stays a single sanitized line. The untruncated text keeps its other
 *  surface (stderr, /doctor, the tool result). */
export function toastCause(message: string, maxChars = 160): string {
	return compactInlineText(message, { maxChars });
}

/** A fair prefix of a name list, bounded for one toast line: `"a, b, c, +N more"`. Discovery
 *  reports (collisions, seeded files, installed personas) grow with the user's own directory, so
 *  an unbounded `join(", ")` would let the toast wrap over many terminal rows. */
export function compactNameList(names: readonly string[], max = 8): string {
	const clean = names.map((name) => compactInlineText(name, { maxChars: 80 })).filter((name) => name.length > 0);
	if (clean.length <= max) return clean.join(", ");
	return `${clean.slice(0, max).join(", ")}, +${clean.length - max} more`;
}

export function coachingDisabledHint(personaName: string | undefined): string {
	const who = sanitizeDisplayLabel(personaName ?? "default", "default");
	return `(coaching is OFF for persona "${who}". In-process supervisor contact requires \`coaching: true\`; broker-connected children and opted-in peers may still use the bus when allowed. Use "list" for reachable bus handles or "steer" with a run id to redirect a worker.)`;
}
