/**
 * `exocom_list` + `exocom_send` — the supervisor-facing tools over the exocom plane
 * (Task 7's {@link ExocomPlane}): independent top-level Pi instances in one selected scope
 * messaging each other peer-to-peer, one-way and non-blocking.
 *
 *   - `exocom_list` — who else is reachable right now (live, pruned peers).
 *   - `exocom_send` — fire a message at a named peer, or `target: "*"` to broadcast to
 *     all of them. `plane.send` only resolves a SINGLE named target (Task 7), so the
 *     broadcast fan-out is this tool's job: best-effort, one unreachable peer does not
 *     abort the rest.
 *
 * Pure over `getPlane` (a stub accessor is enough to unit-test), registered directly with
 * `pi.registerTool` — the same shape as the other `pi.registerTool` calls in extension.ts.
 * `getPlane` is a live accessor rather than a captured plane so a downgrade can fail these
 * tools closed without an `unregisterTool` API — see the doc comment on `registerExocomTools`.
 */

import { type Static, Type } from "typebox";

import { type ExtensionAPI, type KeybindingHints } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { renderPendingCall } from "../ui/pending-call.ts";
import { renderLiteralToolResult } from "../ui/literal-tool-result.ts";

import { fencePeer } from "../core/fence.ts";
import { inventedExocomNameHint } from "../core/naming.ts";
import { MAX_IDENTITY_NAME_CHARS } from "../core/session-identity.ts";
import { ExocomPeerRejection, type DisplayPeer, type ExocomPlane } from "../exocom/plane.ts";
import { EXOCOM_AVAILABILITIES, MAX_PROFILE_CAPABILITIES, MAX_PROFILE_CAPABILITY_CHARS, normalizeExocomProfile } from "../exocom/profile.ts";
import { normalizeMetadataText, normalizePeerName } from "../exocom/registry.ts";
import type { ExocomScope } from "../exocom/scope.ts";
import { compactInlineText } from "../ui/presentation.ts";
import { renderOutgoingMessageReceipt } from "../ui/outgoing-message.ts";
import { modelEffortText } from "../ui/model-effort.ts";
import { isThinkingLevel, THINKING_LEVELS } from "../core/types.ts";

const COLLAPSED_PEER_LIMIT = 8;
/** Model-facing presence is a sample, not a dump. Keep the count and a refresh action below. */
export const MAX_MODEL_PEER_ROWS = 24;
/** Structured broadcast details retain enough IDs/errors to act while exact totals cover the rest. */
export const MAX_BROADCAST_DETAIL_ITEMS = 64;
const MODEL_BROADCAST_ID_SAMPLE = 12;
const MODEL_BROADCAST_FAILURE_SAMPLE = 8;

/** Keep a correlation token only when it is already safe and bounded; never truncate a route token. */
function isExactBoundedMetadataText(value: unknown, max: number): value is string {
	return typeof value === "string" && value.length > 0 && normalizeMetadataText(value, max, "") === value;
}

const ExocomListParams = Type.Object({
	offset: Type.Optional(Type.Integer({ minimum: 0, maximum: 1_000_000, description: "Zero-based page offset into the live peer list." })),
	limit: Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_MODEL_PEER_ROWS, description: `Maximum peers to show (default ${MAX_MODEL_PEER_ROWS}).` })),
});

const ExocomSendParams = Type.Object({
	target: Type.String({ minLength: 1, maxLength: 80, description: 'The peer\'s qualified `target` from `exocom_list`, 1–80 characters; its session suffix stays routable if that peer later renames. A display name alone still works but can be reassigned. Use "*" to broadcast to every reachable peer.' }),
	message: Type.String({ minLength: 1, maxLength: 1_000_000, description: "The message body." }),
	in_reply_to: Type.Optional(Type.String({ minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9._:-]+$", description: 'The original `msg_id` token (1–128 characters matching [A-Za-z0-9._:-]) when replying; omit for a new message. Broadcast target "*" cannot carry a reply id.' })),
});

const ExocomNameParams = Type.Object({
	name: Type.String({
		minLength: 1,
		maxLength: 96,
		description: `${inventedExocomNameHint()} Keep it to ${MAX_IDENTITY_NAME_CHARS} characters; longer legacy inputs are accepted for compatibility and clipped by the shared identity validator. Names that normalize to empty are rejected.`,
	}),
});

/** Single-target send vs. `target: "*"` broadcast — two distinct result shapes, so `execute`'s
 *  return type is spelled out explicitly instead of leaving it to per-branch inference (which
 *  otherwise unifies the two into an ill-typed merged shape). */
type ExocomSendDetails =
	| { msg_id: string; target: string; displayName?: string }
	| {
		target: "*";
		/** The bounded samples below are accompanied by exact totals so a large fan-out never
		 * turns the tool result into an unbounded model/context payload. */
		peerCount: number;
		queuedCount: number;
		failedCount: number;
		msg_ids: string[];
		/** Bounded transport receipts, retaining the exact route token needed to correlate each peer. */
		sent: Array<{ target: string; msg_id: string }>;
		failed: Array<{ target: string; error: string }>;
		omittedMsgIds: number;
		omittedFailures: number;
	};

const PeerSummary = Type.Object({
	displayName: Type.String(), target: Type.String(), persona: Type.String(), model: Type.String(),
	thinking: Type.Optional(Type.Enum(THINKING_LEVELS)), context_pct: Type.Number({ minimum: 0, maximum: 100 }),
	workspace_id: Type.Optional(Type.String()), workspace_code: Type.Optional(Type.String()),
	workspace_label: Type.Optional(Type.String()), sameWorkspace: Type.Optional(Type.Boolean()),
	profile: Type.Optional(Type.Object({
		capabilities: Type.Array(Type.String({ minLength: 1, maxLength: MAX_PROFILE_CAPABILITY_CHARS }), { maxItems: MAX_PROFILE_CAPABILITIES }),
		availability: Type.Optional(Type.Enum(EXOCOM_AVAILABILITIES)),
	}, { additionalProperties: false, description: "Self-reported peer profile." })),
}, { additionalProperties: false });
type ExocomPeerSummary = Static<typeof PeerSummary>;

const pageCount = Type.Integer({ minimum: 0 });
const PresencePage = Type.Object({
	peers: Type.Array(PeerSummary, { maxItems: MAX_MODEL_PEER_ROWS }), total: pageCount, offset: pageCount,
	limit: Type.Integer({ minimum: 1, maximum: MAX_MODEL_PEER_ROWS }), omitted: pageCount, nextOffset: Type.Optional(pageCount),
	scopeCode: Type.Optional(Type.String()),
	homeWorkspace: Type.Optional(Type.Object({ label: Type.String(), code: Type.String(), sameAsScope: Type.Boolean() }, { additionalProperties: false })),
}, { additionalProperties: false });

function peerWord(count: number): string {
	return `${count} peer${count === 1 ? "" : "s"}`;
}

/** Human-facing rows are bounded in terminal columns. Expanded mode spends a second line on the
 * model so it can retain useful detail without turning one peer into a 300-column wall. */
function peerRows(peer: ExocomPeerSummary, expanded: boolean): string[] {
	const context = `${Math.max(0, Math.min(100, Number(peer.context_pct) || 0))}%`;
	const availability = peer.profile?.availability ?? "unknown";
	const capabilities = peer.profile?.capabilities ?? [];
	const visibleCapabilities = capabilities.slice(0, expanded ? 8 : 2).join(" · ")
		|| "capabilities not reported";
	const omittedCapabilities = Math.max(0, capabilities.length - (expanded ? 8 : 2));
	const profileLine = expanded
		? `  self-reported availability: ${availability} · capabilities: ${compactInlineText(visibleCapabilities, { maxChars: 420 })}${omittedCapabilities ? ` · +${omittedCapabilities} more` : ""}`
		: `  self-reported: ${availability} · ${compactInlineText(visibleCapabilities, { maxChars: 44 })}${omittedCapabilities ? ` · +${omittedCapabilities} more` : ""}`;
	const workspace = peer.workspace_code && peer.workspace_label
		? `  workspace: ${compactInlineText(peer.workspace_label, { maxChars: expanded ? 64 : 40 }) || "workspace"} [${peer.workspace_code}] · ${peer.sameWorkspace === false ? "external" : "same"}`
		: undefined;
	if (expanded) {
		const name = compactInlineText(peer.displayName, { maxChars: 48 }) || "peer";
		const persona = compactInlineText(peer.persona, { maxChars: 32 }) || "unknown";
		const model = compactInlineText(peer.model, { maxChars: 88 }) || "unknown";
		return [`- ${name} · ${persona} · ctx ${context}`, `  model: ${modelEffortText(model, peer.thinking)}`, profileLine, ...(workspace ? [workspace] : [])];
	}
	const name = compactInlineText(peer.displayName, { maxChars: 24 }) || "peer";
	const persona = compactInlineText(peer.persona, { maxChars: 18 }) || "unknown";
	const model = compactInlineText(peer.model, { maxChars: 36 }) || "unknown";
	return [`- ${name} · ${persona} · ${modelEffortText(model, peer.thinking)} · ctx ${context}`, profileLine, ...(workspace ? [workspace] : [])];
}

/** The model-facing row carries the ROUTE as well as the human label: a display name is
 *  recomputed from the live set on every call, so the label a roster showed can belong to a
 *  different session by the time the model sends. The TUI row above stays human-sized. */
function modelPeerRow(peer: ExocomPeerSummary): string {
	const workspace = peer.workspace_code && peer.workspace_label
		? ` · workspace: ${peer.workspace_label} [${peer.workspace_code}] · ${peer.sameWorkspace === false ? "external workspace" : "same workspace"}`
		: "";
	const availability = peer.profile?.availability ?? "unknown";
	const capabilities = peer.profile?.capabilities.length
		? peer.profile.capabilities.join(", ")
		: "not reported";
	return `- ${peer.displayName} · ${peer.persona} · ${peer.model} · ctx ${peer.context_pct}% · target: ${peer.target} · self-reported availability: ${availability} · capabilities: ${capabilities}${workspace}`;
}

function summarizePeer(peer: DisplayPeer, scope: ExocomScope | undefined): ExocomPeerSummary {
	const profile = normalizeExocomProfile(peer.profile);
	const summary: ExocomPeerSummary = {
		displayName: normalizeMetadataText(peer.displayName, 80, "peer"),
		target: normalizeMetadataText(peer.target, 80, "peer"),
		persona: normalizeMetadataText(peer.persona, 64, "unknown"),
		model: normalizeMetadataText(peer.model, 160, "unknown"),
		...(isThinkingLevel(peer.thinking) ? { thinking: peer.thinking } : {}),
		context_pct: Math.max(0, Math.min(100, Number(peer.context_pct) || 0)),
		...(profile ? { profile: { ...profile, capabilities: [...profile.capabilities] } } : {}),
	};
	if (!scope) return summary;
	// Legacy peers predate workspace metadata. Their registry location still proves they belong
	// to the selected scope; infer that identity, but never invent an absolute path or label.
	const workspaceId = peer.workspace_id ?? scope.scopeWorkspaceId;
	const workspaceCode = peer.workspace_code ?? (workspaceId === scope.scopeWorkspaceId ? scope.scopeCode : undefined);
	const workspaceLabel = peer.workspace_label
		?? (workspaceId === scope.homeWorkspaceId ? scope.homeWorkspaceLabel : "workspace");
	return {
		...summary,
		workspace_id: workspaceId,
		...(workspaceCode ? { workspace_code: workspaceCode } : {}),
		workspace_label: normalizeMetadataText(workspaceLabel, 80, "workspace"),
		sameWorkspace: workspaceId === scope.homeWorkspaceId,
	};
}

/** One readable line per live peer: `displayName` (not the possibly-shared `.name`) disambiguates
 *  two peers registered under the same persona name — see plane.ts's `dedupeDisplayNames` — and
 *  `target` is what the model must actually address with. */
function formatPeers(page: Static<typeof PresencePage>, scope?: ExocomScope): string {
	const { peers, offset, total, limit, omitted, nextOffset } = page;
	const scopeHead = scope
		? scope.joined
			? `Exocom joined scope [${scope.scopeCode}] from workspace ${scope.homeWorkspaceLabel} [${scope.homeWorkspaceCode}]`
			: `Exocom workspace ${scope.homeWorkspaceLabel} [${scope.scopeCode}]`
		: "Exocom";
	const head = `${scopeHead} presence only (${peerWord(total)}; ${total === 0 ? "no reachable peers" : "not a message inbox"})`;
	if (total === 0) return head;
	const paged = offset > 0 || total > limit;
	const pageHead = paged
		? `${scopeHead} presence only (${peerWord(total)}; showing ${peers.length === 0 ? "none" : `${offset + 1}–${offset + peers.length}`} of ${total}; not a message inbox)`
		: head;
	const lines = [pageHead, peers.map(modelPeerRow).join("\n")];
	if (omitted > 0) {
		const next = nextOffset !== undefined ? `call exocom_list with offset: ${nextOffset} to continue` : "call exocom_list with offset: 0 to return to the first page";
		lines.push(`…and ${omitted} peers omitted from this bounded page; ${next}.`);
	}
	lines.push("Use each peer's qualified target as shown. Its session suffix stays routable if the peer later renames; display names alone can be reassigned.");
	return lines.join("\n");
}

function renderListResult(
	peers: ExocomPeerSummary[],
	expanded: boolean,
	total = peers.length,
	offset = 0,
	nextOffset?: number,
	scope?: { scopeCode: string; homeWorkspace: { label: string; code: string; sameAsScope: boolean } },
	keybindings?: Pick<KeybindingHints, "keyHint">,
): string {
	const scopeLabel = scope
		? scope.homeWorkspace.sameAsScope
			? ` · workspace ${compactInlineText(scope.homeWorkspace.label, { maxChars: 48 })} [${scope.scopeCode}]`
			: ` · joined [${scope.scopeCode}] · home ${compactInlineText(scope.homeWorkspace.label, { maxChars: 48 })} [${scope.homeWorkspace.code}]`
		: "";
	if (total === 0) return `Exocom${scopeLabel} · 0 peers · no reachable peers`;
	const shown = expanded ? peers : peers.slice(0, COLLAPSED_PEER_LIMIT);
	const pageEnd = Math.min(total, offset + shown.length);
	const paged = offset > 0 || pageEnd < total;
	const page = paged
		? shown.length === 0 ? `; showing none of ${total}` : `; showing ${offset + 1}–${pageEnd} of ${total}`
		: "";
	const lines = [`Exocom${scopeLabel} · ${peerWord(total)} (presence only${page})`];
	for (const peer of shown) lines.push(...peerRows(peer, expanded));
	if (offset > 0) lines.push(`…and ${offset} peers before this page`);
	if (pageEnd < total) lines.push(`…and ${total - pageEnd} more peers after this page`);
	if (!expanded && total > shown.length) lines.push(`(${keybindings?.keyHint("app.tools.expand", "to expand") ?? "to expand"})`);
	if (nextOffset !== undefined && nextOffset < total) lines.push(`next offset: ${nextOffset}`);
	return lines.join("\n");
}

/** A refusal in OUR voice: the peer's own prose is stripped out of it and carried separately, so it
 *  can travel to the model behind the peer fence instead of inside this agent's tool output. */
function refusalLine(target: string, err: unknown): string {
	if (err instanceof ExocomPeerRejection) return `exocom: peer "${normalizeMetadataText(target, 80, "peer")}" rejected the message; its stated reason is quoted below`;
	return normalizeMetadataText(err instanceof Error ? err.message : String(err), 240, "exocom: send failed");
}

/** The peer half of one or more refusals, quoted into a single fence. Each reason is flattened to
 *  one bounded line first (`normalizeMetadataText`), so a peer can neither fake a fence terminator
 *  nor spend the receiving turn's context, and the fence keeps it marked as what it is. */
function fencedPeerReasons(reasons: Array<{ target: string; reason: string }>): string {
	if (reasons.length === 0) return "";
	return fencePeer(reasons
		.map((item) => `${normalizeMetadataText(item.target, 80, "peer")}: ${normalizeMetadataText(item.reason, 240, "no reason given")}`)
		.join("\n"));
}

function isSendDetails(details: unknown): details is ExocomSendDetails {
	if (!details || typeof details !== "object") return false;
	const shape = details as { msg_id?: unknown; failed?: unknown };
	return Array.isArray(shape.failed) || typeof shape.msg_id === "string";
}

function renderSendResult(details: ExocomSendDetails): string {
	if ("failed" in details) {
		const failed = details.failedCount ?? details.failed.length;
		const queued = details.queuedCount ?? details.msg_ids.length;
		const summary = `queued ${queued} peer${queued === 1 ? "" : "s"}${failed > 0 ? ` · ${failed} failed` : ""}`;
		const lines = [summary];
		if (details.msg_ids.length > 0) lines.push(`msg_ids: ${details.msg_ids.join(", ")}`);
		for (const failure of details.failed) {
			lines.push(`✗ ${normalizeMetadataText(failure.target, 80, "peer")}: ${normalizeMetadataText(failure.error, 240, "send failed")}`);
		}
		if ((details.omittedMsgIds ?? 0) > 0) lines.push(`…and ${details.omittedMsgIds} more msg_ids omitted; use the returned count to track the remaining queued peers.`);
		if ((details.omittedFailures ?? 0) > 0) lines.push(`…and ${details.omittedFailures} more failures omitted; retry only the failed targets shown above.`);
		return lines.join("\n");
	}
	return `queued to ${details.target} · msg_id=${details.msg_id}`;
}

/** `getPlane` is a LIVE accessor, not a captured value: a `canUseBus` downgrade (`stopExocom`,
 *  see extension.ts) nulls the plane out from under these tool closures without needing an
 *  `unregisterTool` API (pi's `ExtensionAPI` has none) — each call re-reads the current plane and
 *  fails closed if it's gone, so the tools genuinely stop working the instant exocom is torn down
 *  (I3: previously the tools captured the plane BY VALUE, so they stayed callable — and `send`
 *  stayed able to connect out — even after a downgrade revoked the persona's bus capability). */
export function registerExocomTools(
	pi: ExtensionAPI,
	getPlane: () => ExocomPlane | undefined,
	onRename?: (name: string) => string,
	getScope?: () => ExocomScope | undefined,
): void {
	pi.registerTool({
		name: "exocom_list",
		label: "exocom list",
		description: "List current exocom peer presence only; this is not a message inbox and replies arrive automatically.",
		parameters: ExocomListParams,
		outputSchema: PresencePage,
		async execute(_toolCallId, params: Static<typeof ExocomListParams>) {
			const plane = getPlane();
			if (!plane) throw new Error("exocom is not active for this persona");
			const peers = plane.listPeers();
			const scope = getScope?.();
			const offset = Math.min(peers.length, Math.max(0, Math.floor(params?.offset ?? 0)));
			const limit = Math.max(1, Math.min(MAX_MODEL_PEER_ROWS, Math.floor(params?.limit ?? MAX_MODEL_PEER_ROWS)));
			const shown = peers.slice(offset, offset + limit).map((peer) => summarizePeer(peer, scope));
			const page: Static<typeof PresencePage> = {
				peers: shown,
				total: peers.length,
				offset,
				limit,
				omitted: peers.length - shown.length,
				...(scope ? {
					scopeCode: scope.scopeCode,
					homeWorkspace: {
						label: scope.homeWorkspaceLabel,
						code: scope.homeWorkspaceCode,
						sameAsScope: !scope.joined,
					},
				} : {}),
				...(offset + shown.length < peers.length ? { nextOffset: offset + shown.length } : {}),
			};
			return { content: [{ type: "text", text: formatPeers(page, scope) }], details: page, structuredContent: page };
		},
		renderCall(_args, theme, context) {
			const pending = renderPendingCall("exocom list", theme, context);
			if (pending) return pending;
			return new Text(theme.fg("toolTitle", theme.bold("exocom list")), 0, 0);
		},
		renderResult(result, { expanded }, theme, context) {
			const details = result.details as unknown as {
				peers?: ExocomPeerSummary[];
				total?: number;
				offset?: number;
				nextOffset?: number;
				scopeCode?: string;
				homeWorkspace?: { label?: string; code?: string; sameAsScope?: boolean };
			} | undefined;
			if (context?.isError || !details || !Array.isArray(details.peers)) {
				return renderLiteralToolResult(result, { expanded }, theme, { ...context, isError: true });
			}
			const peers = details.peers;
			const total = typeof details.total === "number" ? details.total : peers.length;
			const offset = typeof details.offset === "number" ? Math.max(0, details.offset) : 0;
			const nextOffset = typeof details.nextOffset === "number" ? details.nextOffset : undefined;
			const scope = typeof details.scopeCode === "string"
				&& typeof details.homeWorkspace?.label === "string"
				&& typeof details.homeWorkspace.code === "string"
				&& typeof details.homeWorkspace.sameAsScope === "boolean"
				? {
					scopeCode: details.scopeCode,
					homeWorkspace: {
						label: details.homeWorkspace.label,
						code: details.homeWorkspace.code,
						sameAsScope: details.homeWorkspace.sameAsScope,
					},
				}
				: undefined;
			return new Text(theme.fg(expanded ? "toolOutput" : "accent", renderListResult(peers, expanded, total, offset, nextOffset, scope, context)), 0, 0);
		},
	});

	pi.registerTool({
		name: "exocom_send",
		label: "exocom send",
		description: [
			"Send a ONE-WAY, non-blocking message to another top-level pi instance in this Exocom scope",
			"(see `exocom_list`) — it returns a `msg_id` immediately and does not wait for the peer to",
			"act on it. If you're replying to something a peer sent you, set `in_reply_to` to its",
			'`msg_id`. `target: "*"` broadcasts the message to every reachable peer.',
		].join(" "),
		parameters: ExocomSendParams,
		async execute(
			_toolCallId,
			params: Static<typeof ExocomSendParams>,
		): Promise<{ content: [{ type: "text"; text: string }]; details: ExocomSendDetails }> {
			const plane = getPlane();
			if (!plane) throw new Error("exocom is not active for this persona");
			if (params.target === "*" && params.in_reply_to) {
				throw new Error('exocom_send: target "*" cannot carry in_reply_to — a broadcast cannot be a reply (N−1 peers would reject it).');
			}
			if (params.target === "*") {
				const peers = plane.listPeers();
				const sent: Array<{ target: string; msg_id: string }> = [];
				const failed: Array<{ target: string; error: string }> = [];
				// Peer-authored refusal prose, kept apart from our own failure lines so the whole
				// fan-out's worth of it can be quoted into ONE peer fence below.
				const rejections: Array<{ target: string; reason: string }> = [];
				const outcomes = await Promise.all(
					// By the session-pinned target, not the possibly-shared `.name` nor the display
					// label: two LIVE peers can share a raw name (session_id-keyed registry, PartA),
					// and a label is recomputed from the live set on every call — a peer that joins or
					// leaves mid-fan-out can inherit another's label and receive its message.
					peers.map(async (p) => {
						try {
							const { msg_id } = await plane.send(p.target, params.message, params.in_reply_to);
							return { ok: true as const, target: p.target, msg_id };
						} catch (err) {
							return {
								ok: false as const, target: p.target,
								error: err instanceof Error ? err.message : String(err),
								reason: err instanceof ExocomPeerRejection ? err.reason : undefined,
							};
						}
					}),
				);
				// Promise completion order is not a presentation contract. Fold after all sends settle so
				// sampled IDs/errors retain the stable registry order even when peers answer at different speeds.
				for (const outcome of outcomes) {
					if (outcome.ok) { sent.push({ target: outcome.target, msg_id: outcome.msg_id }); continue; }
					failed.push({ target: outcome.target, error: outcome.error });
					if (outcome.reason !== undefined) rejections.push({ target: outcome.target, reason: outcome.reason });
				}
				const failNote = failed.length > 0 ? `; ${failed.length} failed` : "";
				const marker = sent.length > 0 ? "✓" : "✗";
				const shownIds = sent.slice(0, MODEL_BROADCAST_ID_SAMPLE).map((item) =>
					`${normalizeMetadataText(item.target, 80, "peer")}=${normalizeMetadataText(item.msg_id, 128, "msg")}`,
				);
				const omittedIds = sent.length - shownIds.length;
				// The model-facing sample describes each failure in OUR words; a peer's own explanation
				// travels only inside the fence appended below (`details` keeps it verbatim for the
				// operator's card, which is rendering, not context).
				const rejectedTargets = new Set(rejections.map((item) => item.target));
				const shownFailures = failed.slice(0, MODEL_BROADCAST_FAILURE_SAMPLE).map((item) =>
					`${normalizeMetadataText(item.target, 80, "peer")}: ${rejectedTargets.has(item.target) ? "rejected by the peer; reason quoted below" : normalizeMetadataText(item.error, 160, "send failed")}`,
				);
				const omittedFailures = failed.length - shownFailures.length;
				const shownReceipts = sent.flatMap((item) =>
					isExactBoundedMetadataText(item.target, 80) && isExactBoundedMetadataText(item.msg_id, 128)
						? [{ target: item.target, msg_id: item.msg_id }]
						: [],
				).slice(0, MAX_BROADCAST_DETAIL_ITEMS);
				const action = omittedIds > 0 || omittedFailures > 0
					? `; ${[
						shownIds.length > 0 ? `msg_ids: ${shownIds.join(", ")}${omittedIds > 0 ? `; +${omittedIds} more msg_ids omitted` : ""}` : "",
						shownFailures.length > 0 ? `failures: ${shownFailures.join("; ")}${omittedFailures > 0 ? `; +${omittedFailures} more failures omitted` : ""}` : "",
					].filter(Boolean).join("; ")}`
					: shownIds.length > 0 ? `; msg_ids: ${shownIds.join(", ")}` : "";
				const quoted = fencedPeerReasons(rejections.slice(0, MODEL_BROADCAST_FAILURE_SAMPLE));
				const summary = `${marker} queued ${sent.length}/${peers.length} ${peers.length === 1 ? "peer" : "peers"}${failNote}${action}`;
				return {
					content: [{ type: "text", text: peers.length === 0 ? "⚠ no reachable peers; nothing queued" : [summary, quoted].filter(Boolean).join("\n") }],
					details: {
						target: "*",
						peerCount: peers.length,
						queuedCount: sent.length,
						failedCount: failed.length,
						msg_ids: sent.slice(0, MAX_BROADCAST_DETAIL_ITEMS).map((item) => normalizeMetadataText(item.msg_id, 128, "msg")),
						sent: shownReceipts,
						failed: failed.slice(0, MAX_BROADCAST_DETAIL_ITEMS).map((failure) => ({
							target: normalizeMetadataText(failure.target, 80, "peer"),
							error: normalizeMetadataText(failure.error, 240, "send failed"),
						})),
						omittedMsgIds: Math.max(0, sent.length - shownReceipts.length),
						omittedFailures: Math.max(0, failed.length - MAX_BROADCAST_DETAIL_ITEMS),
					},
				};
			}

			let receipt: Awaited<ReturnType<ExocomPlane["send"]>>;
			try {
				receipt = await plane.send(params.target, params.message, params.in_reply_to);
			} catch (err) {
				// pi turns a thrown execute() into model-facing tool-result text, so a refusal carrying
				// the PEER's own NACK prose would land in the supervisor's context as this agent's own
				// words. Our half stays ours; the peer's half is flattened and fenced, exactly as an
				// inbound peer message is (src/core/fence.ts).
				const quoted = err instanceof ExocomPeerRejection ? fencedPeerReasons([{ target: params.target, reason: err.reason }]) : "";
				throw new Error([refusalLine(params.target, err), quoted].filter(Boolean).join("\n"));
			}
			const { msg_id, displayName } = receipt;
			return {
				content: [{ type: "text", text: `✓ queued to ${params.target} · msg_id=${msg_id}` }],
				details: { msg_id, target: params.target, ...(displayName ? { displayName } : {}) },
			};
		},
		renderCall(args, theme, context) {
			const pending = renderPendingCall("exocom send", theme, context);
			if (pending) return pending;
			const title = theme.fg("toolTitle", theme.bold("exocom send"));
			if (context?.isPartial === false && !context.isError) return new Text(title, 0, 0);
			const target = normalizeMetadataText(args.target, 80, "*");
			return new Text(`${title} ${theme.fg("accent", target)}`, 0, 0);
		},
		renderResult(result, { expanded }, theme, context) {
			const details = result.details as unknown as ExocomSendDetails | undefined;
			// pi renders this for a FAILED call too, handing us the error's empty details object — an
			// unrecognised shape is a failure to show, not a send to congratulate the user on.
			if (context?.isError || !isSendDetails(details)) {
				return renderLiteralToolResult(result, { expanded }, theme, { ...context, isError: true });
			}
			const receipt = renderSendResult(details);
			// Pi persists the call arguments in the same transcript as the receipt. A spill can be
			// large, so reuse that body for expansion without storing a second copy of it in details.
			const message = context?.args?.message;
			const broadcast = "failed" in details;
			if (typeof message !== "string" || (broadcast && (details.queuedCount ?? details.msg_ids.length) === 0)) {
				return renderLiteralToolResult({ ...result, content: [{ type: "text", text: receipt }] }, { expanded }, theme, context);
			}
			const target = broadcast ? undefined : normalizeMetadataText(details.displayName ?? details.target, 80, "peer");
			const destination = target && !broadcast && target !== details.target ? `\nPeer: ${target}` : "";
			const replyTo = typeof context?.args?.in_reply_to === "string" ? `\nIn reply to: ${normalizeMetadataText(context.args.in_reply_to, 128)}` : "";
			const summary = target ? `queued to ${target}` : receipt.split("\n", 1)[0]!;
			return renderOutgoingMessageReceipt(message, { compact: summary, full: `${receipt}${destination}${replyTo}` }, { expanded }, theme, context);
		},
	});

	pi.registerTool({
		name: "exocom_name",
		label: "exocom name",
		description: inventedExocomNameHint(),
		parameters: ExocomNameParams,
		async execute(_toolCallId, params: Static<typeof ExocomNameParams>) {
			const plane = getPlane();
			if (!plane || !onRename) throw new Error("exocom is not active for this persona");
			// Check for surviving text before display normalization can substitute "peer".
			if (!normalizeMetadataText(params.name, 1)) throw new Error("exocom_name: name must contain visible characters");
			const applied = normalizePeerName(onRename(normalizePeerName(params.name)));
			return { content: [{ type: "text", text: `exocom: you are now "${applied}"` }], details: { name: applied } };
		},
		renderCall(args, theme, context) {
			const pending = renderPendingCall("exocom name", theme, context);
			if (pending) return pending;
			return new Text(`${theme.fg("toolTitle", theme.bold("exocom name "))}${theme.fg("accent", normalizeMetadataText(args.name, 96, "(invalid)"))}`, 0, 0);
		},
		renderResult(result, { expanded }, theme, context) {
			const details = result.details as unknown as { name?: string } | undefined;
			if (context?.isError || !details?.name) {
				return renderLiteralToolResult(result, { expanded }, theme, { ...context, isError: true });
			}
			const name = normalizeMetadataText(details.name, 96, "(unchanged)");
			const text = `exocom: you are now "${name}"`;
			return renderLiteralToolResult({ ...result, content: [{ type: "text", text }] }, { expanded }, theme, context);
		},
	});
}
