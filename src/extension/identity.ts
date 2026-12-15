/** Session identity registration and Pi lifecycle adapter. */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { renderPendingCall } from "../ui/pending-call.ts";
import { type Static, Type } from "typebox";

import { canCallTool, type EffectiveCapabilities } from "../core/capabilities.ts";
import {
	findStoredIdentity,
	IDENTITY_CONTEXT_CUSTOM_TYPE,
	IDENTITY_ENTRY_CUSTOM_TYPE,
	makeIdentityEntry,
	provisionalIdentityName,
	sanitizeIdentityName,
} from "../core/session-identity.ts";
import { compactInlineText } from "../ui/presentation.ts";
import { renderLiteralToolResult } from "../ui/literal-tool-result.ts";

export interface IdentityHost {
	capabilities(): EffectiveCapabilities | undefined;
	reservedNames(): string[];
	exocomActive(): boolean;
	onChanged(ctx: ExtensionContext): void;
}

export interface SessionIdentity {
	start(ctx: ExtensionContext): void;
	rename(raw: string, ctx: ExtensionContext): string;
	readonly name: string;
	readonly chosen: boolean;
}

const AgentNameParams = Type.Object({
	name: Type.String({ minLength: 1, maxLength: 32, description: "A short personal handle, separate from persona and role." }),
});

/** Pi 1.4 supplies both methods. A failed host read is unavailable, never a different owner or branch. */
function readSession(ctx: ExtensionContext): { id: string; entries: readonly SessionEntry[] } | undefined {
	try {
		const id = ctx.sessionManager.getSessionId();
		return id.trim() ? { id, entries: ctx.sessionManager.getBranch() } : undefined;
	} catch {
		return undefined;
	}
}

function setIdentityStatus(ctx: ExtensionContext, name: string): void {
	try {
		ctx.ui.setStatus("persona-identity", name);
	} catch {
		/* Status is cosmetic; the append-only identity entry remains authoritative. */
	}
}

function activeTools(pi: ExtensionAPI): readonly string[] {
	try {
		return pi.getActiveTools();
	} catch {
		return [];
	}
}

function toolIsCallable(pi: ExtensionAPI, host: IdentityHost, name: string): boolean {
	if (!activeTools(pi).includes(name)) return false;
	const caps = host.capabilities();
	return caps === undefined || canCallTool(caps, name);
}

function messageCustomType(message: AgentMessage): string | undefined {
	const item = message as AgentMessage & { customType?: unknown };
	return typeof item.customType === "string" ? item.customType : undefined;
}

// A rejected naming call is not a new task. Keep the error visible but don't
// ask the model to repeat its first action on every tool-loop continuation.
function namingRequest(messages: readonly AgentMessage[], tool: string): "user" | "peer" | "failed" {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i]!;
		if (message.role === "user") return "user";
		if (messageCustomType(message) === "exocom_received") return "peer";
		if (message.role === "toolResult" && message.toolName === tool && message.isError) return "failed";
	}
	return "user";
}

/** Render the one-shot naming bootstrap without copying any user or peer payload into it. */
function buildIdentityContext(namingTool: "agent_name" | "exocom_name", request: "user" | "peer"): string {
	const source = request === "peer" ? "the current task or inbound peer request" : "the current user task or an inbound peer request";
	return (
		`[pi-persona] FIRST action: invent a distinct short personal handle from ${source}, ` +
		`then call ${namingTool}({ name: "<your invented handle>" }) before other work. ` +
		"The handle is separate from your persona and role, persists across turns and persona changes, and must never borrow a peer's or role's name. Do not make an extra model call. " +
		"After the naming tool succeeds, continue the task; no separate acknowledgement is needed."
	);
}

function identityReceipt(name: string, changed: boolean): string {
	return `Session handle: "${name}" (${changed ? "saved" : "unchanged"}).`;
}

export function installIdentity(pi: ExtensionAPI, host: IdentityHost): SessionIdentity {
	let currentSessionId: string | undefined;
	let currentName = "unavailable";
	let currentChosen = false;
	const unavailable = (ctx: ExtensionContext): void => {
		currentSessionId = undefined;
		currentName = "unavailable";
		currentChosen = false;
		setIdentityStatus(ctx, currentName);
	};
	const selectSession = (session: NonNullable<ReturnType<typeof readSession>>): void => {
		if (currentSessionId === session.id) return;
		const stored = findStoredIdentity(session.entries, session.id, host.reservedNames());
		currentSessionId = session.id;
		currentName = stored ?? provisionalIdentityName(session.id);
		currentChosen = stored !== undefined;
	};

	const identity: SessionIdentity = {
		start(ctx) {
			const session = readSession(ctx);
			if (!session) { unavailable(ctx); return; }
			selectSession(session);
			setIdentityStatus(ctx, currentName);
		},

		rename(raw, ctx) {
			const name = sanitizeIdentityName(raw, host.reservedNames());
			if (!name) throw new Error("identity name is empty, unsafe, generic, or reserved by a persona/agent");
			const session = readSession(ctx);
			if (!session) { unavailable(ctx); throw new Error("identity session is unavailable"); }
			selectSession(session);
			if (currentChosen && currentName === name) return currentName;

			// Persistence comes first. A failed append therefore cannot leave memory or telemetry
			// claiming a name that is absent from the session history.
			pi.appendEntry(IDENTITY_ENTRY_CUSTOM_TYPE, makeIdentityEntry(session.id, name));
			currentName = name;
			currentChosen = true;
			setIdentityStatus(ctx, currentName);
			try {
				host.onChanged(ctx);
			} catch {
				/* Identity persistence is authoritative; Exocom/telemetry refresh is best effort. */
			}
			return currentName;
		},

		get name() { return currentName; },
		get chosen() { return currentChosen; },
	};

	pi.registerTool({
		name: "agent_name",
		label: "Agent Name",
		description: "Choose a short personal handle for this session. It is separate from the active persona and role, and persists across turns and persona changes.",
		parameters: AgentNameParams,
		async execute(_toolCallId, params: Static<typeof AgentNameParams>, _signal, _onUpdate, ctx) {
			if (host.exocomActive()) throw new Error("agent_name is unavailable while Exocom is active; use exocom_name");
			if (!activeTools(pi).includes("agent_name")) throw new Error("agent_name is not active in this session");
			const caps = host.capabilities();
			if (caps !== undefined && !canCallTool(caps, "agent_name")) throw new Error("agent_name is not permitted by the active persona");
			const previousName = identity.chosen ? identity.name : undefined;
			const name = identity.rename(params.name, ctx);
			const changed = previousName !== name;
			const text = identityReceipt(name, changed);
			return { content: [{ type: "text", text }], details: { name, changed } };
		},
		renderCall(args, theme, context) {
			const pending = renderPendingCall("agent name", theme, context);
			if (pending) return pending;
			const name = compactInlineText(args.name ?? "", { maxChars: 32 }) || "?";
			return new Text(`${theme.fg("toolTitle", theme.bold("agent name "))}${theme.fg("accent", name)}`, 0, 0);
		},
		// Same card as `exocom_name`: the one-line receipt and any failure share the literal renderer.
		renderResult(result, { expanded }, theme, context) {
			return renderLiteralToolResult(result, { expanded }, theme, context);
		},
	});

	// Context is rebuilt for every provider request. The hidden message is actionable only until a
	// name is chosen; emitting identity metadata afterwards makes it look like a fresh user turn on
	// every tool-loop continuation. Always strip an older copy, then add only the naming bootstrap.
	pi.on("context", (event, _ctx) => {
		const messages = event.messages.filter((message) => messageCustomType(message) !== IDENTITY_CONTEXT_CUSTOM_TYPE);
		if (currentSessionId === undefined || currentChosen) return { messages };
		const namingTool = host.exocomActive() ? "exocom_name" : "agent_name";
		if (!toolIsCallable(pi, host, namingTool)) return { messages };
		const request = namingRequest(messages, namingTool);
		if (request === "failed") return { messages };
		const content = buildIdentityContext(namingTool, request);
		const contextMessage = {
			role: "custom" as const,
			customType: IDENTITY_CONTEXT_CUSTOM_TYPE,
			content,
			display: false,
			timestamp: Date.now(),
		} as unknown as AgentMessage;
		return { messages: [...messages, contextMessage] };
	});

	return identity;
}
