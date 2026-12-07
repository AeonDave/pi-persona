/**
 * Wire-frame catalog and validators (spec B6). Child registration, messaging, steering and
 * peer discovery share explicit structural checks per frame type.
 * Pure module: no Pi imports, unit-tested.
 */

import { MAX_MESSAGE_CHARS, type MsgKind } from "../inproc.ts";

/** The per-child bus token: a 32-byte hex credential. */
export function isToken(value: unknown): value is string {
	return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

function isRequestId(value: unknown): value is string {
	return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
}

export type Frame =
	| { t: "register"; handle: string; token: string }
	| { t: "registered"; handle: string }
	| { t: "send"; to: string; kind: MsgKind; text: string; msgId: string; expectsReply: boolean }
	| { t: "sent"; msgId: string; delivered: boolean }
	| { t: "cancel"; msgId: string }
	| { t: "deliver"; from: string; fromLabel?: string; kind: MsgKind; text: string; msgId: string; expectsReply: boolean }
	| { t: "replied"; askId: string; text: string }
	| { t: "steer"; text: string }
	| { t: "list"; reqId: string }
	| { t: "peers"; reqId: string; peers: Array<{ handle: string; label: string }> }
	| { t: "bye" }
	| { t: "error"; reason: string; msgId?: string };

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Exactly these own enumerable data fields on a plain object: no hidden, accessor or extra keys. */
function closedRecord(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
	if (!isRecord(value)) return false;
	const proto: unknown = Object.getPrototypeOf(value);
	return (proto === Object.prototype || proto === null) && Reflect.ownKeys(value).every((key) => {
		const d = Object.getOwnPropertyDescriptor(value, key);
		return typeof key === "string" && keys.includes(key) && d?.enumerable === true && "value" in d;
	});
}

function isMsgKind(value: unknown): value is MsgKind {
	return value === "progress" || value === "decision" || value === "interview";
}

function isPeerEntry(value: unknown): value is { handle: string; label: string } {
	return isRecord(value) && typeof value.handle === "string" && typeof value.label === "string";
}

export function isFrame(value: unknown): value is Frame {
	if (!isRecord(value)) return false;
	switch (value.t) {
		case "register": {
			// Identity (label, run group, peer opt-in) is what the supervisor recorded at spawn, never wire data.
			if (!closedRecord(value, ["t", "handle", "token"]) || !isToken(value.token)) return false;
			return typeof value.handle === "string" && value.handle.length > 0 && value.handle.length <= 256;
		}
		case "registered":
			return closedRecord(value, ["t", "handle"]) && typeof value.handle === "string"
				&& value.handle.length > 0 && value.handle.length <= 256;
		case "send":
			return (
				typeof value.to === "string" && value.to.length > 0 && value.to.length <= 256 &&
				isMsgKind(value.kind) &&
				typeof value.text === "string" && value.text.length <= MAX_MESSAGE_CHARS &&
				isRequestId(value.msgId) &&
				typeof value.expectsReply === "boolean"
			);
		case "cancel":
			return isRequestId(value.msgId);
		case "sent":
			return closedRecord(value, ["t", "msgId", "delivered"]) && typeof value.msgId === "string" && typeof value.delivered === "boolean";
		case "deliver": {
			if (typeof value.from !== "string") return false;
			if (value.fromLabel !== undefined && typeof value.fromLabel !== "string") return false;
			return (
				isMsgKind(value.kind) &&
				typeof value.text === "string" &&
				typeof value.msgId === "string" &&
				typeof value.expectsReply === "boolean"
			);
		}
		case "replied":
			return typeof value.askId === "string" && typeof value.text === "string";
		case "steer":
			return typeof value.text === "string";
		case "list":
			return isRequestId(value.reqId);
		case "peers":
			return typeof value.reqId === "string" && Array.isArray(value.peers) && value.peers.every(isPeerEntry);
		case "bye":
			return true;
		case "error":
			return typeof value.reason === "string" && (value.msgId === undefined || typeof value.msgId === "string");
		default:
			return false;
	}
}
