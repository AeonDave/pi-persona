/** One opt-in supervisor pursuit. Pi owns input, tool execution, delivery and cancellation. */
import { validateToolArguments, type AssistantMessage, type ToolCall } from "@earendil-works/pi-ai";
import type {
	AgentBeforeSettleEvent, ExtensionAPI, ExtensionCommandContext, ExtensionContext, InputEvent, ToolResultEvent, TurnEndEvent,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { stableHash } from "../core/contract.ts";
import { decideTarget, parseTarget, TARGET_USAGE, usableExit, type Target, type TargetDecision, type TargetEvidence } from "../core/target.ts";
import { misroutedWorkerTask } from "../tools/intercom.ts";
import { compactInlineText } from "../ui/presentation.ts";

const SIGNAL = "target_continue";
const STATUS = "persona-target";
const NATIVE_READS = new Set(["read", "find", "grep", "ls"]);
const MAX_OBSERVATIONS = 256;

type TerminalPhase = Exclude<TargetDecision["kind"], "continue">;
type Phase = "starting" | "active" | "waiting" | TerminalPhase;

interface Pursuit extends Target {
	phase: Phase;
	reason: string;
	used: number;
	owner: string;
	seen: Set<string>;
}

/** Replaced on each launch, worker wake or admitted extra. No previous exit can carry over. */
interface Round {
	evidence: TargetEvidence;
	signalId?: string;
	/** Only executed calls have a receipt. Keep identifiers and digests for one batch. */
	batch: Map<string, Observation>;
	candidate?: TargetDecision;
}

interface Observation {
	key?: string;
	checkExit?: number;
	failed?: boolean;
}

/** Exclude Pi's volatile display metadata. Never open spill files or change the public result. */
function observationKey(event: ToolResultEvent, shell: boolean): string {
	const { toolName, input, content, details } = event;
	if (shell && details && typeof details === "object" && "truncation" in details) {
		const tail = details.truncation;
		if (tail && typeof tail === "object" && "content" in tail && typeof tail.content === "string") {
			return stableHash([toolName, input, tail.content]);
		}
	}
	const header = content[0];
	const timed = toolName === "codemode" && header?.type === "text"
		&& /^Script completed\nWall time \d+\.\d+ seconds\nOutput:\n$/.test(header.text);
	return stableHash([toolName, input, timed ? content.slice(1) : content]);
}

function newRound(fresh = false): Round {
	return { evidence: { fresh, request: false, answer: false }, batch: new Map() };
}

interface TargetHost {
	busy(): boolean;
	/** Only runs with a supervisor completion, including reports still in the idle queue. */
	workers(): string[];
	toolAllowed(name: string): boolean;
	persona(): string | undefined;
}

function guidance(target: Target, visible: boolean): string {
	const objective = visible ? "The preceding request is the objective." : `Objective: ${JSON.stringify(target.objective)}.`;
	const check = target.check ? ` Verify with a separate direct bash call: ${JSON.stringify(target.check)}.` : "";
	return `Target mode. ${objective}${check} ` +
		"Use the requested answer format. Stop if blocked or input is needed. Background results arrive normally. No extra permissions.";
}

function describeTarget(target: Pursuit | undefined): string {
	if (!target) return `No target. ${TARGET_USAGE}`;
	const lines = [
		`Target ${target.phase}: ${target.reason} · ${target.used}/${target.extra} extra`,
		compactInlineText(target.objective, { maxChars: 4096 }),
	];
	if (target.check) lines.push(`Check: ${compactInlineText(target.check, { maxChars: 1024 })}`);
	return lines.join("\n");
}

export function installTarget(pi: ExtensionAPI, host: TargetHost) {
	let current: Pursuit | undefined;
	let pending: { prompt: string; accepted: boolean } | undefined;
	let waiting = new Set<string>();
	let deliveries = new WeakSet<object>();
	let signalShown = false;
	let superseded = false;
	let observeBoundary: (() => void) | undefined;
	let round = newRound();

	const owner = (ctx: ExtensionContext) => JSON.stringify([
		ctx.sessionManager.getSessionId(), host.persona(), ctx.model?.provider, ctx.model?.id,
	]);
	const live = () => current?.phase === "active" || current?.phase === "waiting" || current?.phase === "starting";
	const canRequestExtra = () => current?.phase === "active" && current.used < current.extra && host.toolAllowed(SIGNAL);
	const builtin = (name: string) => pi.getAllTools().some(tool => tool.name === name && tool.sourceInfo.source === "builtin");
	const canCheck = () => host.toolAllowed("bash") && builtin("bash");

	function status(ctx: ExtensionContext) {
		ctx.ui.setStatus(STATUS, current ? `Target: ${current.phase} · ${current.used}/${current.extra} extra` : undefined);
	}

	function disarm(ctx: ExtensionContext) {
		// Only revoke our own outstanding proposal. Never abort a normal tool turn or queued operator work.
		if (round.candidate?.kind === "continue" && !ctx.hasPendingMessages()) ctx.abort();
		delete round.candidate;
		pending = undefined;
		waiting.clear();
		deliveries = new WeakSet();
		observeBoundary?.();
		observeBoundary = undefined;
	}

	function stop(ctx: ExtensionContext, reason: string, phase: TerminalPhase = "paused") {
		if (!current || !live()) return;
		disarm(ctx);
		current.phase = phase;
		current.reason = reason;
		status(ctx);
		ctx.ui.notify(`Target ${phase}: ${reason}.`, phase === "paused" ? "warning" : "info");
	}

	function clear(ctx: ExtensionContext) {
		if (!current) return;
		disarm(ctx);
		current = undefined;
		status(ctx);
	}

	function start(ctx: ExtensionCommandContext, target: Target, resume: boolean) {
		if (!ctx.isIdle() || ctx.hasPendingMessages() || host.busy()) {
			return ctx.ui.notify("Target not started: session work is still pending.", "warning");
		}
		if (pi.getCommands().some(c => c.source === "extension" && /^goal(?::\d+)?$/.test(c.name))) {
			return ctx.ui.notify("Target not started: another extension owns /goal. Use one continuation system at a time.", "warning");
		}
		if (target.check && (!canCheck() || ctx.getSystemPromptOptions().hiddenTools?.includes("bash"))) {
			return ctx.ui.notify("Target check requires an active, permitted direct bash tool.", "warning");
		}
		// sendUserMessage returns void. During input hooks and authorization even a healthy launch
		// can be idle. Only before_agent_start acknowledges it; never guess or automatically resend.
		current = {
			...target, owner: owner(ctx), used: 0, seen: new Set(),
			phase: "starting", reason: "awaiting start; if intercepted, pause or clear",
		};
		pending = { prompt: resume ? `Resume this target from current evidence: ${target.objective}` : target.objective, accepted: false };
		status(ctx);
		try { pi.sendUserMessage(pending.prompt); }
		catch (error) { stop(ctx, "prompt rejected"); throw error; }
	}

	pi.registerCommand("target", {
		description: `Work toward a bounded objective. ${TARGET_USAGE}`,
		handler: async (args, ctx) => {
			if (!ctx.hasUI) {
				process.stderr.write("/target requires interactive Pi (TUI or RPC).\n");
				return;
			}
			const text = args.trim();
			if (!text || text === "status") return ctx.ui.notify(describeTarget(current), "info");
			if (text === "pause") return stop(ctx, "operator pause");
			if (text === "clear") {
				clear(ctx);
				return ctx.ui.notify("Target cleared. No further automatic continuations.", "info");
			}
			if (text === "resume") {
				if (current?.phase !== "paused") return ctx.ui.notify("No paused target.", "warning");
				if (current.owner !== owner(ctx)) return ctx.ui.notify("Restore the original persona and model or clear the target.", "warning");
				start(ctx, current, true);
				return;
			}
			if (live() || current?.phase === "paused") {
				return ctx.ui.notify("A target is open. Use /target status or /target clear first.", "warning");
			}
			let target: Target;
			try { target = parseTarget(text); }
			catch (error) { ctx.ui.notify((error as Error).message, "warning"); return; }
			start(ctx, target, false);
		},
	});

	pi.registerTool({
		name: SIGNAL, label: "Target reassessment", exposure: "model-only", parameters: Type.Object({}, { additionalProperties: false }),
		description: "Optional: call alone instead of a final answer to request one bounded reassessment after new evidence, " +
			"only if unfinished and actionable. Not for waiting, blockers or permission. A refused request stops the run.",
		prepareLoadout: () => {
			signalShown = canRequestExtra();
			return signalShown ? undefined : { hiddenDeclarations: [SIGNAL] };
		},
		async execute(id, _args, _signal, _update, ctx) {
			if (!canRequestExtra() || current?.owner !== owner(ctx)) throw new Error("No active target reassessment available.");
			round.signalId = id;
			// End this tool batch. Pi's runnable tool result is the checkpoint, not a new message.
			return { content: [{ type: "text", text: "Reassessment requested." }], details: {}, terminate: true };
		},
	});

	// Propose only. A later hook can still veto or abort; settlement confirms the outcome.
	function beforeSettle(target: Pursuit, event: AgentBeforeSettleEvent, ctx: ExtensionContext) {
		if (current !== target || target.phase !== "active") return;
		if (event.outcome !== "completed" || target.owner !== owner(ctx)) return stop(ctx, "interrupted or owner changed");
		if (event.continue || event.context.pendingMessages.length || ctx.hasPendingMessages()) {
			return stop(ctx, "other input or continuation");
		}
		waiting = new Set(host.workers());
		if (waiting.size) return;

		round.candidate = decideTarget(round.evidence, !!target.check, target.extra - target.used);
		if (round.candidate.kind !== "continue") return;

		const tail = event.context.llmMessages.at(-1);
		const ownSignal = tail?.role === "toolResult" && tail.toolName === SIGNAL && tail.toolCallId === round.signalId && !tail.isError;
		if (!ownSignal || !event.context.canContinue || !canRequestExtra() || (target.check && !canCheck()) || host.busy()) {
			round.candidate = { kind: "paused", reason: "reassessment unavailable or other work pending" };
			return;
		}
		return { continue: true };
	}

	pi.on("before_agent_start", (event, ctx) => {
		const target = current;
		if (!target || !live()) return;
		if (target.owner !== owner(ctx)) return stop(ctx, "owner changed");
		const wake = target.phase === "waiting" && event.messageType === "custom";
		if (wake) {
			// Other notices (including Exocom and alarms) keep their own turn, without guidance.
			const details = event.message.details;
			if (event.message.customType !== "pi-persona" || !details || typeof details !== "object" || !deliveries.delete(details)) return;
		} else if (target.phase !== "starting" || event.messageType !== "user" || !pending?.accepted || event.prompt !== pending.prompt) {
			return stop(ctx, "input changed");
		}
		pending = undefined;
		round = newRound(wake);
		target.phase = "active";
		target.reason = "working";
		status(ctx);
		// Avoid building Pi's boundary preview on ordinary runs.
		observeBoundary ??= pi.on("agent_before_settle", (boundary, at) => beforeSettle(target, boundary, at));
	});
	pi.on("agent_start", (_, ctx) => {
		if (superseded) {
			superseded = false;
			if (!ctx.hasPendingMessages()) ctx.abort(); // intercepted steer, not a new task
			return;
		}
		if (current?.phase !== "active" || !round.candidate) return;
		if (round.candidate.kind !== "continue") return stop(ctx, "other continuation");
		current.used++;
		round = newRound();
		status(ctx);
	});
	pi.on("agent_settled", (event, ctx) => {
		superseded = false;
		if (current?.phase === "waiting" && !host.workers().some(id => waiting.has(id))) {
			// A different turn may have collected the last report via intercom.
			return stop(ctx, "worker result already collected");
		}
		if (current?.phase !== "active") return;
		const result = round.candidate;
		delete round.candidate;
		if (event.aborted) return stop(ctx, "interrupted");
		if (waiting.size) {
			current.phase = "waiting";
			current.reason = "waiting for worker results";
			status(ctx);
		} else if (!result || result.kind === "continue") stop(ctx, "continuation not admitted");
		else stop(ctx, result.reason, result.kind);
	});
	pi.on("session_tree", (_, ctx) => clear(ctx));
	pi.on("session_shutdown", (_, ctx) => clear(ctx));
	pi.on("model_select", (_, ctx) => stop(ctx, "model changed"));
	pi.on("user_bash", (_, ctx) => stop(ctx, "operator shell command"));

	pi.on("context_with_system", (event, ctx) => {
		const target = current;
		// Pi can reuse the previous loadout on agent.continue(), including for a new steer.
		// Only the request-local projection is mutable, never the active set or transcript.
		if (signalShown && !canRequestExtra()) {
			for (const message of event.messages) {
				if (message.role === "system" && message.toolsAdded) message.toolsAdded = message.toolsAdded.filter(tool => tool.name !== SIGNAL);
			}
		}
		if (target?.phase !== "active" || target.owner !== owner(ctx)) return;
		const messages = event.messages.slice();
		const index = messages.findLastIndex(m => m.role === "user" || m.role === "compactionSummary");
		const previous = messages[index];
		const visible = previous?.role === "user" && (typeof previous.content === "string"
			? previous.content.includes(target.objective)
			: previous.content.some(block => block.type === "text" && block.text.includes(target.objective)));
		messages.splice(Math.max(1, index + 1), 0, { role: "user", content: guidance(target, visible), timestamp: Date.now() });
		return { messages };
	});

	// Classify a missing execution receipt without trusting error text. Pi rejects
	// malformed arguments before tool_call; a well-formed call might have been denied.
	function rejectedBeforeDispatch(call: ToolCall): boolean {
		if (!host.toolAllowed(call.name)) return false;
		if (call.name === "intercom") return misroutedWorkerTask(call.arguments);
		if (!NATIVE_READS.has(call.name)) return false;
		const tool = pi.getAllTools().find(t => t.name === call.name && t.sourceInfo.source === "builtin");
		if (!tool) return false;
		try { validateToolArguments(tool, call); }
		catch { return true; }
		return false;
	}

	function observe(event: ToolResultEvent, mutationIssue: boolean) {
		const target = current;
		if (target?.phase !== "active" || event.parentToolCallId !== undefined || event.toolName === SIGNAL) return;
		const shell = (event.toolName === "bash" || event.toolName === "powershell") && builtin(event.toolName);
		const check = shell && event.toolName === "bash" && target.check !== undefined && event.input.command === target.check;
		const observation: Observation = {};
		round.batch.set(event.toolCallId, observation);
		if (!check && !canRequestExtra()) return;

		if (shell) {
			const data = event.structuredContent;
			const code = data && typeof data === "object" && "exit_code" in data ? data.exit_code : undefined;
			const exit = typeof code === "number" && event.isError === (code !== 0) ? code : undefined;
			if (check) {
				if (exit !== undefined && usableExit(exit) && canCheck()) observation.checkExit = exit;
				else round.evidence.unavailable = true;
				return;
			}
			// A missing command or failed Git invocation (127/128) can be corrected.
			// Never infer recovery from an interrupted shell or an unknown failure.
			if (event.isError && (exit === undefined || !Number.isInteger(exit) || exit < 1 || exit > 128)) {
				round.evidence.unavailable = true;
			}
		}

		// A fulfilled wrapper is not a successful edit. Require a later observation.
		if (event.isError || mutationIssue) observation.failed = true;
		else if (target.seen.size < MAX_OBSERVATIONS) observation.key = observationKey(event, shell);
	}

	function observeBatch(target: Pursuit, message: AssistantMessage, toolResults: TurnEndEvent["toolResults"]) {
		const { evidence, batch } = round;
		// A native read cannot invalidate the checked files. All other calls can.
		const other = toolResults.filter(t => !NATIVE_READS.has(t.toolName) || !builtin(t.toolName));
		if (other.length) delete evidence.exit;
		let failed = false, fresh = false;
		for (const item of toolResults) {
			if (item.toolName === SIGNAL) continue;
			const observation = batch.get(item.toolCallId);
			if (!observation) {
				const call = message.content.find(b => b.type === "toolCall" && b.id === item.toolCallId);
				if (call?.type !== "toolCall" || !rejectedBeforeDispatch(call)) evidence.unavailable = true;
				failed = true;
				continue;
			}
			const { key, checkExit } = observation;
			if (checkExit !== undefined && other.length === 1 && item.toolName === "bash" && item.isError === (checkExit !== 0)) {
				evidence.exit = checkExit;
				if (checkExit !== 0 && !target.used) fresh = true;
			} else if (item.isError || observation.failed) {
				failed = true;
			} else if (key && target.seen.size < MAX_OBSERVATIONS) {
				if (!target.seen.has(key)) fresh = true;
				target.seen.add(key);
			}
		}
		// An ordinary failure invalidates earlier credit, not an independent success
		// in this batch or a later one. Denials and interruptions still veto an extra.
		evidence.fresh = fresh || (!failed && evidence.fresh);
	}

	pi.on("turn_end", event => {
		const { message, toolResults } = event;
		const target = current;
		if (target?.phase !== "active" || message.role !== "assistant") return;
		const { evidence } = round;
		const only = toolResults.length === 1 ? toolResults[0] : undefined;
		evidence.answer = toolResults.length === 0 && message.stopReason === "stop" &&
			message.content.some(block => block.type === "text" && block.text.trim());
		evidence.request = only?.toolName === SIGNAL && only.toolCallId === round.signalId && !only.isError;
		if (!evidence.request) delete round.signalId;
		if (toolResults.length && !evidence.request) observeBatch(target, message, toolResults);
		round.batch.clear();
	});

	return {
		observe,
		// Pi passes this exact envelope through to before_agent_start. Display metadata,
		// worker prose and a replayed notification cannot grant a continuation.
		delivery(details: object, runs: readonly { id: string }[]) {
			if (current?.phase === "waiting" && runs.some(run => waiting.has(run.id))) deliveries.add(details);
		},
		input(event: InputEvent, ctx: ExtensionContext): boolean {
			if (!live()) return false;
			if (pending && !pending.accepted && event.source === "extension" && pending.prompt === event.text && !event.streamingBehavior) {
				pending.accepted = true;
				return true;
			}
			// Pi invokes input *before* queueing a steer. Aborting now would strand it.
			if (round.candidate?.kind === "continue" && event.streamingBehavior) {
				superseded = true;
				delete round.candidate;
			}
			stop(ctx, "new input");
			return false;
		},
		personaChanged(ctx: ExtensionContext) { stop(ctx, "persona changed"); },
	};
}
