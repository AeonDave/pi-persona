/**
 * Collaboration tools over the work ledger: claim / ask / answer / decline / wait / progress / release.
 * Wait is non-blocking (MCP cap) — it arms a wake like `timer`.
 */
import { randomUUID } from "node:crypto";
import { type Static, Type } from "typebox";

import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { renderPendingCall } from "../ui/pending-call.ts";

import { attributePeer } from "../core/fence.ts";
import type { LedgerAnswer, LedgerState } from "../exocom/ledger.ts";
import { formatLedgerStatus } from "../exocom/status.ts";
import type { ExocomPlane } from "../exocom/plane.ts";
import type { ExocomSemanticFrame } from "../exocom/envelope.ts";
import { EXOCOM_WAIT_MAX_MS, waitTimeoutMs } from "../exocom/wait.ts";
import { normalizeMetadataText } from "../exocom/registry.ts";
import { armWakeAdvice } from "../extension/shared.ts";
import { renderLiteralToolResult } from "../ui/literal-tool-result.ts";
import { renderOutgoingMessageReceipt } from "../ui/outgoing-message.ts";
import { createReportBody } from "../ui/report-body.ts";

const TOKEN = { minLength: 1, maxLength: 128, pattern: "^[A-Za-z0-9._:-]+$" } as const;

const ClaimParams = Type.Object({
	work_key: Type.String({ ...TOKEN, description: "Stable work key for this slice of collaboration." }),
	write_set: Type.Array(Type.String({ minLength: 1, maxLength: 256 }), { minItems: 1, maxItems: 64, description: "Repository-relative paths this session claims." }),
	slice: Type.String({ minLength: 1, maxLength: 256, description: "Short description of the claimed slice." }),
});

const AskParams = Type.Object({
	work_key: Type.String({ ...TOKEN, description: "Stable work key for this question, 1–128 token characters matching [A-Za-z0-9._:-], e.g. `api-review`; a local claim is not required." }),
	target: Type.String({ minLength: 1, maxLength: 80, description: "One peer's target exactly as exocom_list shows it (never *)." }),
	question: Type.String({ minLength: 1, maxLength: 4_096, description: "The bounded question." }),
	ask_id: Type.Optional(Type.String({ ...TOKEN, description: "Correlation id; generated if omitted." })),
});

const AnswerParams = Type.Object({
	ask_id: Type.String({ ...TOKEN, description: "The ask_id being answered." }),
	work_key: Type.String({ ...TOKEN, description: "Work key of the ask." }),
	ok: Type.Boolean({ description: "Whether the ask is satisfied." }),
	evidence: Type.String({ minLength: 1, maxLength: 8_192, description: "Evidence or decline reason." }),
});

const DeclineParams = Type.Object({
	ask_id: Type.String({ ...TOKEN, description: "The ask_id being declined." }),
	work_key: Type.String({ ...TOKEN, description: "Work key of the ask." }),
	reason: Type.Optional(Type.String({ minLength: 1, maxLength: 8_192, description: "Why this session declines." })),
});

const WaitParams = Type.Object({
	work_key: Type.String({ ...TOKEN, description: "Work key paired with the outbound ask." }),
	ask_id: Type.String({ ...TOKEN, description: "The ask_id returned by your outbound exocom_ask. A retained answer is returned immediately." }),
	timeoutMs: Type.Optional(Type.Number({ description: `Requested wake budget in milliseconds (default ${EXOCOM_WAIT_MAX_MS}); runtime floors fractions and clamps to 1–${EXOCOM_WAIT_MAX_MS}. Does not block this call.` })),
});

const ReleaseParams = Type.Object({
	work_key: Type.String({ ...TOKEN, description: "Work key whose claims and outbound asks this session releases." }),
});

const ProgressParams = Type.Object({
	work_key: Type.String({ ...TOKEN, description: "Work key to journal progress on." }),
	note: Type.String({ minLength: 1, maxLength: 4_096, description: "Progress note." }),
});

export interface ExocomWorkDeps {
	getPlane: () => ExocomPlane | undefined;
	sessionId: () => string;
	name: () => string;
	now: () => number;
	/** False for a Pi that joined from another workspace: ledger paths belong to the scope workspace. */
	canClaim?: () => boolean;
	/** Canonicalize the public exocom_list target to the authenticated raw session id. */
	resolveTarget: (target: string) => string;
	/** Local ledger apply, then wire send routed by kind. */
	dispatch: (frame: ExocomSemanticFrame) => Promise<{ msg_id: string; peerWakeDeferred?: true }>;
	/** Read-before-arm closes the answer-before-wait race. */
	armWait: (work_key: string, ask_id: string, timeoutMs: number) => ExocomWaitArmResult;
	/** Current ledger snapshot for the read-only ownership view. */
	ledger: () => LedgerState;
	/** Peer display name for a session id, or undefined when it cannot be resolved. */
	labelFor: (sessionId: string) => string | undefined;
}

export type ExocomWaitArmResult =
	| { status: "waiting"; id: string }
	| { status: "answered"; answer: LedgerAnswer };

function tokenOrUuid(value: string | undefined): string {
	return value && /^[A-Za-z0-9._:-]+$/.test(value) ? value : randomUUID();
}

function result(text: string, details: Record<string, unknown>) {
	return { content: [{ type: "text" as const, text }], details };
}

function renderWorkMessage(field: "question" | "evidence" | "reason", summary: string): NonNullable<ToolDefinition["renderResult"]> {
	return (result, options, theme, context) => {
		const args = context?.args as Partial<Record<typeof field, unknown>> | undefined;
		const message = args?.[field];
		const details = result.details as { msg_id?: unknown; ok?: unknown; peerWakeDeferred?: unknown } | undefined;
		if (typeof message !== "string" || (context?.isError ?? result.isError) || typeof details?.msg_id !== "string") {
			return renderLiteralToolResult(result, options, theme, context);
		}
		const full = result.content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
		const outcome = field === "evidence" && details.ok === false ? "negative answer recorded" : summary;
		const compact = details.peerWakeDeferred === true ? `${outcome} · peer wake deferred` : outcome;
		return renderOutgoingMessageReceipt(message, { compact, full }, options, theme, context);
	};
}

export function registerExocomWorkTools(pi: ExtensionAPI, deps: ExocomWorkDeps): void {
	const identity = () => {
		const plane = deps.getPlane();
		if (!plane) throw new Error("exocom is not active for this persona");
		return { plane, from_session: deps.sessionId(), from_name: deps.name(), ts: new Date(deps.now()).toISOString() };
	};

	pi.registerTool({
		name: "exocom_claim",
		label: "exocom claim",
		description: "Claim a repository-relative write-set slice on the workspace work ledger. Overlap with an open claim is refused; a Pi joined from an external workspace cannot claim its home paths.",
		parameters: ClaimParams,
		async execute(_id, params: Static<typeof ClaimParams>) {
			if (deps.canClaim?.() === false) {
				throw new Error("exocom_claim: this Pi is in an external workspace and cannot claim repository-relative paths in the joined workspace ledger");
			}
			const { from_session, from_name, ts } = identity();
			const frame: ExocomSemanticFrame = {
				kind: "claim", work_key: params.work_key, from_session, from_name,
				write_set: params.write_set, slice: params.slice, msg_id: randomUUID(), ts,
			};
			const { msg_id } = await deps.dispatch(frame);
			return result(`exocom: claimed ${params.work_key} · msg_id=${msg_id}`, { work_key: params.work_key, msg_id });
		},
		renderCall(args, theme, context) {
			const pending = renderPendingCall("exocom claim", theme, context);
			if (pending) return pending;
			return new Text(`${theme.fg("toolTitle", theme.bold("exocom claim "))}${theme.fg("accent", normalizeMetadataText(args.work_key, 80, "work"))}`, 0, 0);
		},
		renderResult: renderLiteralToolResult,
	});

	pi.registerTool({
		name: "exocom_ask",
		label: "exocom ask",
		description: "Ask one peer session a bounded question on a work key. Use one exact `target` from `exocom_list`; never broadcast (`*`). One pending ask per (work_key, target session).",
		parameters: AskParams,
		async execute(_id, params: Static<typeof AskParams>) {
			const { from_session, from_name, ts } = identity();
			if (params.target === "*") {
				throw new Error("exocom_ask: target must name one other session, never *");
			}
			const safeTarget = normalizeMetadataText(params.target, 80, "peer");
			if (!safeTarget || safeTarget !== params.target.trim()) {
				throw new Error(`exocom_ask: target "${safeTarget}" contains invalid characters or whitespace; use the exact target from exocom_list.`);
			}
			const to_session = deps.resolveTarget(safeTarget);
			if (to_session === from_session) throw new Error("exocom_ask: target cannot be this session");
			const frame: ExocomSemanticFrame = {
				kind: "ask", ask_id: tokenOrUuid(params.ask_id), work_key: params.work_key,
				from_session, from_name, to_session, question: params.question,
				msg_id: randomUUID(), ts,
			};
			const dispatched = await deps.dispatch(frame);
			const deferred = dispatched.peerWakeDeferred === true;
			return result(
				`exocom: asked ${safeTarget} · ask_id=${frame.ask_id} · msg_id=${dispatched.msg_id}${deferred ? " · ledger committed; peer wake deferred" : ""}`,
				{ ask_id: frame.ask_id, msg_id: dispatched.msg_id, work_key: params.work_key, target: safeTarget, ...(deferred ? { peerWakeDeferred: true } : {}) },
			);
		},
		renderCall(args, theme, context) {
			const pending = renderPendingCall("exocom ask", theme, context);
			if (pending) return pending;
			return new Text(`${theme.fg("toolTitle", theme.bold("exocom ask "))}${theme.fg("accent", normalizeMetadataText(args.target, 80, "peer"))}`, 0, 0);
		},
		renderResult: renderWorkMessage("question", "question recorded"),
	});

	pi.registerTool({
		name: "exocom_answer",
		label: "exocom answer",
		description: "Answer a pending ask addressed to this session. Drops the ask and wakes the asker's wait.",
		parameters: AnswerParams,
		async execute(_id, params: Static<typeof AnswerParams>) {
			const { from_session, from_name, ts } = identity();
			const frame: ExocomSemanticFrame = {
				kind: "answer", ask_id: params.ask_id, work_key: params.work_key,
				from_session, from_name, ok: params.ok, evidence: params.evidence,
				msg_id: randomUUID(), ts,
			};
			const dispatched = await deps.dispatch(frame);
			const deferred = dispatched.peerWakeDeferred === true;
			return result(
				`exocom: answered ${params.ask_id} · ok=${params.ok} · msg_id=${dispatched.msg_id}${deferred ? " · ledger committed; peer wake deferred" : ""}`,
				{ ask_id: params.ask_id, msg_id: dispatched.msg_id, ok: params.ok, ...(deferred ? { peerWakeDeferred: true } : {}) },
			);
		},
		renderCall(args, theme, context) {
			const pending = renderPendingCall("exocom answer", theme, context);
			if (pending) return pending;
			return new Text(`${theme.fg("toolTitle", theme.bold("exocom answer "))}${theme.fg("accent", normalizeMetadataText(args.ask_id, 80, "ask"))}`, 0, 0);
		},
		renderResult: renderWorkMessage("evidence", "answer recorded"),
	});

	pi.registerTool({
		name: "exocom_decline",
		label: "exocom decline",
		description: "Decline a pending ask addressed to this session (answer with ok=false).",
		parameters: DeclineParams,
		async execute(_id, params: Static<typeof DeclineParams>) {
			const { from_session, from_name, ts } = identity();
			const frame: ExocomSemanticFrame = {
				kind: "answer", ask_id: params.ask_id, work_key: params.work_key,
				from_session, from_name, ok: false, evidence: params.reason ?? "declined",
				msg_id: randomUUID(), ts,
			};
			const dispatched = await deps.dispatch(frame);
			const deferred = dispatched.peerWakeDeferred === true;
			return result(
				`exocom: declined ${params.ask_id} · msg_id=${dispatched.msg_id}${deferred ? " · ledger committed; peer wake deferred" : ""}`,
				{ ask_id: params.ask_id, msg_id: dispatched.msg_id, ok: false, ...(deferred ? { peerWakeDeferred: true } : {}) },
			);
		},
		renderCall(args, theme, context) {
			const pending = renderPendingCall("exocom decline", theme, context);
			if (pending) return pending;
			return new Text(`${theme.fg("toolTitle", theme.bold("exocom decline "))}${theme.fg("accent", normalizeMetadataText(args.ask_id, 80, "ask"))}`, 0, 0);
		},
		renderResult: renderWorkMessage("reason", "decline recorded"),
	});

	pi.registerTool<typeof WaitParams, Record<string, unknown>>({
		name: "exocom_wait",
		label: "exocom wait",
		description: `Join one ask without blocking this tool call. Returns a retained answer immediately, otherwise schedules a follow-up on answer or timeout (cap ${EXOCOM_WAIT_MAX_MS}ms) while the session stays open. Headless pi -p exits when its turn settles.`,
		parameters: WaitParams,
		async execute(_id, params: Static<typeof WaitParams>, _signal, _onUpdate, ctx) {
			identity();
			const timeoutMs = waitTimeoutMs(params.timeoutMs);
			const armed = deps.armWait(params.work_key, params.ask_id, timeoutMs);
			if (armed.status === "answered") {
				const answer = armed.answer;
				return result(
					`exocom: ${params.ask_id} already answered · ok=${answer.ok}\n${attributePeer(answer.from_session, answer.evidence)}`,
					{ work_key: params.work_key, ask_id: params.ask_id, status: "answered", ok: answer.ok, msg_id: answer.msg_id },
				);
			}
			const advice = armWakeAdvice(ctx, "wait", "peer answer", "End this turn; you will be woken.");
			return result(`exocom: waiting on ${params.work_key} ask_id=${params.ask_id} · timeout ${timeoutMs}ms · ${armed.id}. ${advice}`, { work_key: params.work_key, ask_id: params.ask_id, timeoutMs, id: armed.id, status: "waiting" });
		},
		renderCall(args, theme, context) {
			const pending = renderPendingCall("exocom wait", theme, context);
			if (pending) return pending;
			return new Text(`${theme.fg("toolTitle", theme.bold("exocom wait "))}${theme.fg("accent", normalizeMetadataText(args.work_key, 80, "work"))}`, 0, 0);
		},
		renderResult(res, options, theme, context) {
			// A retained answer is peer prose, not the literal receipt for arming a wait.
			// Its ok=false can be a valid negative answer; only the host error flag is failure.
			if (options.expanded && !(context?.isError ?? res.isError) && res.details?.status === "answered") {
				const text = res.content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
				return createReportBody(text, theme, {}, context?.lastComponent);
			}
			return renderLiteralToolResult(res, options, theme, context);
		},
	});

	pi.registerTool({
		name: "exocom_release",
		label: "exocom release",
		description: "Release this session's open claims on a work key and drop its outbound pending asks.",
		parameters: ReleaseParams,
		async execute(_id, params: Static<typeof ReleaseParams>) {
			const { from_session, from_name, ts } = identity();
			const frame: ExocomSemanticFrame = {
				kind: "release", work_key: params.work_key, from_session, from_name, msg_id: randomUUID(), ts,
			};
			const { msg_id } = await deps.dispatch(frame);
			return result(`exocom: released ${params.work_key} · msg_id=${msg_id}`, { work_key: params.work_key, msg_id });
		},
		renderCall(args, theme, context) {
			const pending = renderPendingCall("exocom release", theme, context);
			if (pending) return pending;
			return new Text(`${theme.fg("toolTitle", theme.bold("exocom release "))}${theme.fg("accent", normalizeMetadataText(args.work_key, 80, "work"))}`, 0, 0);
		},
		renderResult: renderLiteralToolResult,
	});

	pi.registerTool({
		name: "exocom_progress",
		label: "exocom progress",
		description: "Journal a progress note on a work key. Does not change claims or asks.",
		parameters: ProgressParams,
		async execute(_id, params: Static<typeof ProgressParams>) {
			const { from_session, from_name, ts } = identity();
			const frame: ExocomSemanticFrame = {
				kind: "progress", work_key: params.work_key, from_session, from_name, note: params.note, msg_id: randomUUID(), ts,
			};
			const { msg_id } = await deps.dispatch(frame);
			return result(`exocom: progress ${params.work_key} · msg_id=${msg_id}`, { work_key: params.work_key, msg_id });
		},
		renderCall(args, theme, context) {
			const pending = renderPendingCall("exocom progress", theme, context);
			if (pending) return pending;
			return new Text(`${theme.fg("toolTitle", theme.bold("exocom progress "))}${theme.fg("accent", normalizeMetadataText(args.work_key, 80, "work"))}`, 0, 0);
		},
		renderResult: renderLiteralToolResult,
	});

	pi.registerTool({
		name: "exocom_status",
		label: "exocom status",
		description: "Who owns what in this Exocom scope: your claims, peers' claims, asks waiting for you, your open asks.",
		parameters: Type.Object({}),
		async execute() {
			const state = deps.ledger();
			return result(formatLedgerStatus(state, deps.sessionId(), deps.labelFor, deps.now()), { claims: state.claims.length, asks: state.asks.length });
		},
		renderCall(_args, theme, context) {
			const pending = renderPendingCall("exocom status", theme, context);
			if (pending) return pending;
			return new Text(theme.fg("toolTitle", theme.bold("exocom status")), 0, 0);
		},
		renderResult: renderLiteralToolResult,
	});
}
