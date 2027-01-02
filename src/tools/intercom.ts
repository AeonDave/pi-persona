/**
 * `intercom` — the SUPERVISOR-side tool of the communication plane (the mirror of the
 * child's `contact_supervisor`). Pure core: maps an action over the {@link InProcessBus}
 * and formats a readable result; the extension wraps it in a `pi.registerTool` so the
 * supervisor can, while async children run:
 *   - `list`    — who is reachable (running children + peers)
 *   - `message` — read one child message whole by id (delivered, or still pending), without draining
 *   - `reply`   — answer a child's blocking `need_decision`/`interview_request` by id
 *   - `send`    — push a one-way note to a running child
 *
 * Children's messages reach the supervisor on their own (delivery paths, not an action here).
 * Pure (takes the bus + self handle), so it is unit-tested without a live model.
 */

import { MAX_CHILD_HANDLE_CHARS, type Envelope, type InProcessBus } from "../bus/inproc.ts";
import { sanitizeDisplayLabel } from "../core/display-label.ts";
import { fenceUntrusted } from "../core/fence.ts";
import type { PresentedNotice } from "../ui/communication-card.ts";

/** Rejected in prepareArguments, before Pi can dispatch the call or emit a tool result. */
export function misroutedWorkerTask(raw: unknown): boolean {
	return raw !== null && typeof raw === "object" && !Array.isArray(raw)
		&& (("action" in raw && raw.action === "resume") || Object.hasOwn(raw, "resume") || Object.hasOwn(raw, "task"));
}

export interface IntercomParams {
	action: "list" | "message" | "reply" | "send";
	/** `send` target child handle. */
	to?: string;
	/** `message` target — the id shown in a delivered message. */
	messageId?: string;
	/** `reply` target — the message id of the child's pending ask. */
	askId?: string;
	/** `send`/`reply` body. */
	message?: string;
}

export interface IntercomDetails {
	action: string;
	/** Exact bus route plus display identity frozen when this control operation ran. */
	busId?: string;
	askId?: string;
	target?: string;
	/** Exact accepted outgoing message, retained for literal history expansion. */
	sentMessage?: string;
	peers?: string[];
	message?: Envelope;
	messageId?: string;
	totalPeers?: number;
	omittedPeers?: number;
	ok: boolean;
}

export interface IntercomOutcome {
	text: string;
	details: IntercomDetails;
}

/** Automatic intercom payload limits. Explicit `message` retrieval is the escape hatch for detail. */
export const MAX_INBOX_MESSAGE_CHARS = 2_000;
export const MAX_INBOX_BATCH_CHARS = 16_000;
export const MAX_INTERCOM_MESSAGE_CHARS = 8_000;
export const MAX_INTERCOM_REF_CHARS = 160;
export const MAX_INTERCOM_LIST_PEERS = 64;

export interface InboxFormatOptions {
	maxMessageChars?: number;
	maxBatchChars?: number;
}

/** One canonical, bounded and fenced push surface for sync, live and final inbox delivery. */
export function formatIntercomDelivery(messages: Envelope[], opts?: InboxFormatOptions): string {
	return messages.length ? `📨 from sub-agents:\n${fenceUntrusted(formatInbox(messages, opts))}` : "";
}

function clipBody(value: string, maxChars: number): { text: string; omitted: number } {
	if (value.length <= maxChars) return { text: value, omitted: 0 };
	const marker = `[… ${value.length - maxChars} characters omitted; request the full message by id …]`;
	if (maxChars <= marker.length) return { text: marker.slice(0, Math.max(0, maxChars)), omitted: value.length };
	const content = Math.max(0, maxChars - marker.length);
	const head = Math.ceil(content / 2);
	const tail = Math.max(0, content - head);
	return { text: `${value.slice(0, head)}${marker}${tail > 0 ? value.slice(-tail) : ""}`, omitted: value.length - maxChars };
}

/** Display identity plus the exact handle needed to diagnose collisions and route replies. */
export function formatIntercomSender(message: Pick<Envelope, "from" | "fromLabel">): string {
	const name = sanitizeDisplayLabel(message.fromLabel ?? message.from, "peer", 120);
	const handle = message.fromLabel && message.fromLabel !== message.from ? ` [${sanitizeDisplayLabel(message.from, "peer", MAX_CHILD_HANDLE_CHARS)}]` : "";
	return `[${name}]${handle}`;
}

/** One bounded readable line per inbox message; decision/interview lines always show sender + id. */
export function formatInbox(messages: Envelope[], opts?: InboxFormatOptions): string {
	const maxMessageChars = Math.max(128, opts?.maxMessageChars ?? MAX_INBOX_MESSAGE_CHARS);
	const maxBatchChars = Math.max(512, opts?.maxBatchChars ?? MAX_INBOX_BATCH_CHARS);
	// Reserve a small footer so the batch can state how much was omitted without pushing the
	// rendered response over its hard bound. Every message gets an equal slot: one verbose child
	// cannot consume the whole inbox and hide later reply ids.
	const slot = Math.max(128, Math.floor((maxBatchChars - 96) / messages.length));
	let omittedChars = 0;
	const lines = messages.map((m) => {
		const from = formatIntercomSender(m);
		const kind = sanitizeDisplayLabel(m.kind, "message", 24);
		const id = sanitizeDisplayLabel(m.id, "message", 40);
		const tag = m.expectsReply ? `${kind} · reply with id ${id}` : `${kind} · message id ${id}`;
		const prefix = `• ${from} (${tag}): `;
		const body = clipBody(m.text, Math.min(maxMessageChars, Math.max(0, slot - prefix.length)));
		omittedChars += body.omitted;
		return `${prefix}${body.text}`;
	});
	const footer = omittedChars > 0 ? `\n… ${omittedChars} message characters omitted from this inbox view; use intercom { action: "message", messageId: "<id>" } for full detail.` : "";
	const rendered = `${lines.join("\n")}${footer}`;
	if (rendered.length <= maxBatchChars) return rendered;
	// This is only reachable with unusually long metadata; preserve the first and last lines while
	// keeping the sender/id and omission signal visible at a predictable size.
	const marker = `\n… inbox batch truncated at ${maxBatchChars} characters; ${messages.length} message(s) present, use ids for detail.`;
	const content = Math.max(0, maxBatchChars - marker.length);
	return `${rendered.slice(0, Math.ceil(content * 0.65))}${marker}${rendered.slice(-Math.floor(content * 0.35))}`.slice(0, maxBatchChars);
}

export function runIntercom(params: IntercomParams, bus: InProcessBus, self: string): IntercomOutcome {
	switch (params.action) {
		case "list": {
			const peers = bus.participants().filter((p) => p !== self);
			const listed = peers.slice(0, MAX_INTERCOM_LIST_PEERS);
			const omittedPeers = Math.max(0, peers.length - listed.length);
			const omission = omittedPeers > 0 ? `\n… ${omittedPeers} more reachable sub-agents omitted from this bounded view.` : "";
			return {
				text: peers.length > 0
					? `Reachable sub-agents (${peers.length}):\n${listed.map((p) => `• ${sanitizeDisplayLabel(p, "peer")}`).join("\n")}${omission}`
					: "(no sub-agents are currently reachable)",
				details: {
					action: "list",
					peers: listed,
					totalPeers: peers.length,
					...(omittedPeers > 0 ? { omittedPeers } : {}),
					ok: true,
				},
			};
		}
		case "message": {
			if (!params.messageId) {
				return { text: "intercom message needs { messageId: <message id> }. To message a running child use steer { to: <run id>, message }.", details: { action: "message", ok: false } };
			}
			if (params.messageId.length > MAX_INTERCOM_REF_CHARS) {
				return { text: `intercom messageId exceeds the ${MAX_INTERCOM_REF_CHARS}-character limit.`, details: { action: "message", ok: false } };
			}
			// A delivered message is retained; one still waiting in the supervisor's own inbox is read in place.
			const message = bus.retrieve(params.messageId, self) ?? bus.pending(self).find((pending) => pending.id === params.messageId);
			const displayMessageId = sanitizeDisplayLabel(params.messageId, "message");
			if (!message) {
				return {
					text: `No retained message with id "${displayMessageId}" — it may have expired, exceeded the retention limit, or never have been delivered.`,
					details: { action: "message", ok: false },
				};
			}
			const from = formatIntercomSender(message);
			const kind = sanitizeDisplayLabel(message.kind, "message", 24);
			const id = sanitizeDisplayLabel(message.id, "message", 40);
			const replyHint = message.expectsReply ? ` · reply with id ${id}` : "";
			return {
				text: `${from} (${kind}${replyHint}) message id ${id}:\n${message.text}`,
				details: { action: "message", messageId: message.id, message, ok: true },
			};
		}
		case "reply": {
			if (!params.askId || params.message === undefined) {
				return { text: "intercom reply needs { askId, message }.", details: { action: "reply", ok: false } };
			}
			if (params.askId.length > MAX_INTERCOM_REF_CHARS) {
				return { text: `intercom reply askId exceeds the ${MAX_INTERCOM_REF_CHARS}-character limit.`, details: { action: "reply", ok: false } };
			}
			if (params.message.length > MAX_INTERCOM_MESSAGE_CHARS) {
				return { text: `intercom reply message exceeds the ${MAX_INTERCOM_MESSAGE_CHARS}-character limit.`, details: { action: "reply", ok: false } };
			}
			const asker = bus.pendingAskSender(params.askId);
			const replied = bus.reply(params.askId, params.message);
			const displayAskId = sanitizeDisplayLabel(params.askId, "ask");
			return replied
				? {
					text: `Replied to ${displayAskId}.`,
					details: {
						action: "reply", ok: true, askId: params.askId,
						...(asker ? { busId: asker.from, target: sanitizeDisplayLabel(asker.fromLabel ?? asker.from, "peer", 120) } : {}),
					},
				}
				: {
						text: `No pending ask with id "${displayAskId}". Only pending asks can receive a reply; progress messages cannot. The ask may have settled or the id may be incorrect.`,
						details: { action: "reply", ok: false },
					};
		}
		case "send": {
			if (!params.to || params.message === undefined) {
				return { text: "intercom send needs { to, message }.", details: { action: "send", ok: false } };
			}
			if (params.to.length > MAX_INTERCOM_REF_CHARS) {
				return { text: `intercom send target exceeds the ${MAX_INTERCOM_REF_CHARS}-character limit.`, details: { action: "send", ok: false } };
			}
			if (params.message.length > MAX_INTERCOM_MESSAGE_CHARS) {
				return { text: `intercom send message exceeds the ${MAX_INTERCOM_MESSAGE_CHARS}-character limit.`, details: { action: "send", ok: false } };
			}
			const displayPeer = bus.displayLabel(params.to);
			const target = { busId: params.to, target: displayPeer };
			if (!bus.participants().includes(params.to)) {
				return {
					text: `Unknown peer "${displayPeer}" — nobody by that handle is registered. Use the exact handle from intercom list for send, not a display alias or run id. For steer, use the run id from the delegation receipt.`,
					details: { action: "send", ok: false, ...target },
				};
			}
			const delivered = bus.send(self, params.to, params.message, "progress");
			return delivered
				? { text: `Sent to ${displayPeer}.`, details: { action: "send", ok: true, ...target, sentMessage: params.message } }
				: { text: `Message not delivered to "${displayPeer}": its inbox is full of pending asks.`, details: { action: "send", ok: false, ...target } };
		}
	}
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

export function coachingDisabledHint(personaName: string | undefined): string {
	const who = sanitizeDisplayLabel(personaName ?? "default", "default");
	return `(coaching is OFF for persona "${who}". In-process supervisor contact requires \`coaching: true\`; broker-connected children and opted-in peers may still use the bus when allowed. Use "list" for reachable bus handles or "steer" with a run id to redirect a worker.)`;
}
