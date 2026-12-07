/** `delegate` tool registration. */
import type { AgentToolUpdateCallback, ExtensionAPI, ExtensionContext, KeybindingHints, ToolInfo } from "@earendil-works/pi-coding-agent";
import { resolve } from "node:path";
import type { AgentConfig } from "../agents/agent.ts";
import { Type, type Static } from "typebox";
import { StringEnum } from "@earendil-works/pi-ai";
import { THINKING_LEVELS, isThinkingLevel, type ThinkingLevel } from "../core/types.ts";
import { findLiveWriteConflicts, validateParallelWriteSets, writeSetPathError } from "../core/ownership.ts";
import { canCallTool } from "../core/capabilities.ts";
import { VERIFICATION_MAX_COMMAND_CHARS, VERIFICATION_MAX_TIMEOUT_MS } from "../core/worktree-verification.ts";
import { END_TURN_NOTE } from "../core/brief.ts";
import { fenceUntrusted } from "../core/fence.ts";
import { Text, visibleWidth } from "@earendil-works/pi-tui";
import { configuredModels } from "../extension/engine.ts";
import { compactDiagnosticPreview } from "../ui/failure-report.ts";
import { delegateSettlementPreview } from "../ui/delegate-settlement.ts";
import { compactInlineText, compactVisibleLine, compactVisibleText, MAX_COLLAPSED_CARD_COLUMNS, sanitizeTerminalText } from "../ui/presentation.ts";
import { createReportBody } from "../ui/report-body.ts";
import { hiddenLaunchRequestHint, launchRequestLines, readLaunchRequest, snapshotLaunchRequest, type LaunchRequest } from "../ui/launch-request.ts";
import { effortText, modelEffortText } from "../ui/model-effort.ts";
import { renderPendingCall } from "../ui/pending-call.ts";
import { renderDelegateRejection } from "../ui/delegate-rejection.ts";
import { snapshotRejectionDiagnostics, type WorkspaceAssessment } from "./delegate-diagnostics.ts";
import { resolveModelRef } from "../core/models.ts";
import { inventedLegNameHint } from "../core/naming.ts";
import { toolUsageField } from "../ui/usage.ts";
import { flowOf, flowRunResult, type FlowResultDetails, type FlowScope } from "../flow/scope.ts";
import { expandDetailHint, failureDetails, isInline } from "../extension/shared.ts";
import {
	DelegationLedger, type DelegateParams as DelegateCall, keyInputOf, nameFor, normalizeDelegateConcurrency,
	shortModel, shouldRecordDelegationOutcome, specOf, unknownAgentError, unknownContractError,
	validateDelegationBrief, coerceDelegateParams, prepareDelegateArguments,
} from "./delegate.ts";
import { Semaphore } from "../orchestration/parallel.ts";
import type { AgentRunSpec, SteerFn, StrategyEngine } from "../orchestration/sdk.ts";
import type { AgentResult } from "../orchestration/types.ts";
import { sanitizeLabel } from "../extension/shared.ts";
import type { PersonaController } from "../persona/controller.ts";
import type { AgentTree } from "../ui/agent-tree.ts";
import { buildCompletionReport, observedRunModel, runDisplayName, type AsyncRunTracker, type RunLauncher } from "../engine/async.ts";
import type { BackgroundRuns } from "./background-run.ts";
import { emptyUsage, type ProgressSnapshot, type ToolEvent } from "../engine/stream.ts";
import { progressPatch } from "../ui/agent-tree.ts";
import type { RunLimits } from "../core/capabilities.ts";
import type { ConversationTurn, WorkerConversations } from "../extension/conversations.ts";

interface DelegateLaunchSnapshot {
	id: string;
	label: string;
	agent: string;
	model?: string;
	/** Requested launch effort, including selected agent/child defaults; never an observed Pi level. */
	thinking?: ThinkingLevel;
	request?: LaunchRequest;
}

interface DelegateLaunchRow extends DelegateLaunchSnapshot {
	detailLabel: string;
	displayLabel: string;
	clipped: boolean;
	hasAlias: boolean;
}

interface CollapsedLaunchLine {
	prefix: string;
	label: string;
	metadata: string;
	suffix: string;
}

const COLLAPSED_LAUNCH_ROWS = 3;

/** Launch intent in the shared `model · effort` grammar. Bound the model before hiding a known effort. */
function launchRowMetadata(row: { agent?: string; model?: string; thinking?: ThinkingLevel }, maxChars?: number): string {
	const base = [row.agent, row.model].filter((value): value is string => !!value).join(" · ");
	const effort = effortText(row.thinking);
	const full = modelEffortText(base, row.thinking);
	if (maxChars === undefined) return full;
	if (!effort || visibleWidth(full) <= maxChars) return compactInlineText(full, { maxChars });
	const baseBudget = maxChars - visibleWidth(` · ${effort}`);
	return base && baseBudget >= 16 ? `${compactInlineText(base, { maxChars: baseBudget })} · ${effort}` : effort;
}

/** Prefer session-persisted identity, then recover old launch cards from the live tracker. */
function launchRows(
	details: { runId?: unknown; runIds?: unknown; runs?: unknown },
	tracker: AsyncRunTracker,
	allowTracker: boolean,
): DelegateLaunchRow[] {
	const persisted = new Map<string, DelegateLaunchSnapshot>();
	if (Array.isArray(details.runs)) {
		for (const item of details.runs) {
			if (!item || typeof item !== "object") continue;
			const run = item as Record<string, unknown>;
			if (typeof run.id !== "string" || typeof run.label !== "string" || typeof run.agent !== "string") continue;
			const request = readLaunchRequest(run.request);
			persisted.set(run.id, {
				id: run.id,
				label: run.label,
				agent: run.agent,
				...(typeof run.model === "string" ? { model: run.model } : {}),
				...(isThinkingLevel(run.thinking) ? { thinking: run.thinking } : {}),
				...(request ? { request } : {}),
			});
		}
	}
	const storedIds = Array.isArray(details.runIds)
		? details.runIds.filter((id): id is string => typeof id === "string")
		: typeof details.runId === "string" ? [details.runId] : [];
	const ids = [...storedIds];
	const seenIds = new Set(ids);
	for (const id of persisted.keys()) {
		if (seenIds.has(id)) continue;
		seenIds.add(id);
		ids.push(id);
	}
	const entries = ids.map((id): { run: DelegateLaunchSnapshot; hasAlias: boolean } => {
		const saved = persisted.get(id);
		if (saved) return { run: saved, hasAlias: true };
		const tracked = allowTracker ? tracker.peek(id) : undefined;
		if (tracked) {
			return {
				run: {
					id,
					label: tracked.label ?? tracked.agent,
					agent: tracked.agent,
					...(tracked.model ? { model: tracked.model } : {}),
					request: { task: tracked.task },
				},
				hasAlias: true,
			};
		}
		// Older history may outlive both its launch snapshot and tracker entry. Retain the
		// routing id as an explicitly diagnostic fallback so the batch count stays complete.
		return { run: { id, label: id, agent: id }, hasAlias: false };
	});
	const named = entries.map(({ run, hasAlias }) => ({
		id: compactInlineText(run.id, { maxChars: 64 }) || "run",
		label: sanitizeTerminalText(run.label),
		agent: sanitizeTerminalText(run.agent),
		...(run.model ? { model: sanitizeTerminalText(run.model) } : {}),
		...(run.thinking ? { thinking: run.thinking } : {}),
		...(run.request ? { request: run.request } : {}),
		fullName: runDisplayName(run),
		hasAlias,
	}));
	const counts = new Map<string, number>();
	for (const row of named) counts.set(row.fullName, (counts.get(row.fullName) ?? 0) + 1);
	return named.map((row) => {
		const duplicateSuffix = counts.get(row.fullName)! > 1 ? ` [${compactInlineText(row.id, { maxChars: 16 })}]` : "";
		const detailLabel = `${row.label}${duplicateSuffix}`;
		const displayLabel = compactInlineText(detailLabel, { maxChars: 80 });
		const displayMetadata = launchRowMetadata(row);
		return {
			...row,
			detailLabel,
			displayLabel,
			clipped: displayLabel !== detailLabel || compactInlineText(displayMetadata, { maxChars: 80 }) !== displayMetadata,
		};
	});
}

function collapsedLaunchRows(rows: readonly DelegateLaunchRow[], dropped: number | undefined, hints?: Pick<KeybindingHints, "keyHint">): CollapsedLaunchLine[] {
	if (rows.length === 0) return [{ prefix: "launched ", label: "", metadata: "", suffix: "" }];
	const visibleCount = Math.min(rows.length, COLLAPSED_LAUNCH_ROWS);
	const omitted = rows.length - visibleCount;
	const droppedCount = typeof dropped === "number" && Number.isFinite(dropped) ? Math.max(0, Math.floor(dropped)) : 0;
	const suffixParts = [
		...(omitted > 0 ? [`+${omitted} more`] : []),
		...(droppedCount > 0 ? [`${droppedCount} task${droppedCount === 1 ? "" : "s"} dropped`] : []),
	];
	const hintText = compactInlineText(expandDetailHint(hints), { maxChars: 32 });
	const rowsNeedHint = rows.slice(0, visibleCount).some((row, index) => {
		const metadata = launchRowMetadata(row);
		const prefixWidth = index === 0 ? visibleWidth("launched ") : visibleWidth("  ");
		return row.clipped || prefixWidth + visibleWidth(row.displayLabel) + (metadata ? 3 + visibleWidth(metadata) : 0) > MAX_COLLAPSED_CARD_COLUMNS;
	});
	if (omitted > 0 || droppedCount > 0 || rowsNeedHint || rows.some((row) => hiddenLaunchRequestHint(row.request))) suffixParts.push(hintText);
	const suffix = suffixParts.length > 0 ? ` · ${compactInlineText(suffixParts.join(" · "), { maxChars: 56 })}` : "";
	return rows.slice(0, visibleCount).map((row, index) => {
		const prefix = index === 0 ? "launched " : "  ";
		const fixedWidth = visibleWidth(prefix) + (index === visibleCount - 1 ? visibleWidth(suffix) : 0);
		const budget = Math.max(16, MAX_COLLAPSED_CARD_COLUMNS - fixedWidth);
		const metadata = launchRowMetadata(row);
		const metadataBudget = Math.min(36, visibleWidth(metadata));
		const labelBudget = Math.max(16, budget - (metadata ? metadataBudget + 3 : 0));
		const label = compactInlineText(row.displayLabel, { maxChars: labelBudget });
		const separator = metadata && budget - visibleWidth(label) >= 19 ? " · " : "";
		const availableMetadata = budget - visibleWidth(label) - visibleWidth(separator);
		const shownMetadata = separator && availableMetadata >= 16
			? launchRowMetadata(row, availableMetadata)
			: "";
		const lineSuffix = index === visibleCount - 1 ? suffix : "";
		return { prefix, label, metadata: shownMetadata, suffix: lineSuffix };
	});
}

function expandedLaunchDetails(text: string, rows: readonly DelegateLaunchRow[]): string {
	if (rows.length === 0 || !rows.some((row) => row.hasAlias)) return text;
	const diagnostics = rows.map((row) => [`- ${[row.detailLabel, launchRowMetadata(row)].filter(Boolean).join(" · ")} [${row.id}]`, ...launchRequestLines(row.request)].join("\n")).join("\n\n");
	return `${text}\n\nLaunched workers:\n${diagnostics}`;
}

function matchesCompleteSingleCall(args: unknown, argsComplete: boolean, isPartial: boolean, row: DelegateLaunchRow): boolean {
	if (!argsComplete || isPartial || !row.hasAlias) return false;
	const coerced = coerceDelegateParams(args);
	if (!coerced.ok || coerced.params.tasks || !coerced.params.agent || !coerced.params.task?.trim()) return false;
	const params = coerced.params;
	const agent = params.agent;
	if (typeof agent !== "string") return false;
	const expectedLabel = nameFor({ agent, ...(params.name ? { name: params.name } : {}) }, 0);
	return row.label === expectedLabel
		&& row.agent === agent
		&& (row.model ?? "") === shortModel(params.model);
}

function singleLaunchReceipt(row: DelegateLaunchRow, hints?: Pick<KeybindingHints, "keyHint">): string[] {
	const prefix = "launched ";
	const suffix = row.clipped || hiddenLaunchRequestHint(row.request) ? ` · ${compactInlineText(expandDetailHint(hints), { maxChars: 32 })}` : "";
	const labelBudget = Math.max(16, MAX_COLLAPSED_CARD_COLUMNS - visibleWidth(prefix) - visibleWidth(suffix));
	const label = compactInlineText(row.displayLabel, { maxChars: labelBudget });
	const rows = [compactVisibleLine(`${prefix}${label}${suffix}`, MAX_COLLAPSED_CARD_COLUMNS)];
	const metadata = launchRowMetadata(row);
	if (metadata) rows.push(`  ${launchRowMetadata(row, MAX_COLLAPSED_CARD_COLUMNS - 2)}`);
	return rows;
}

export interface DelegateToolDeps {
	conversations?: WorkerConversations;
	get lastCtx(): ExtensionContext | undefined;
	set lastCtx(value: ExtensionContext | undefined);
	controller: PersonaController;
	agents: AgentConfig[];
	contractNames: () => string[];
	buildEngine: (signal?: AbortSignal, onProgress?: (s: ProgressSnapshot) => void, opts?: { async?: boolean }) => StrategyEngine;
	/** Selected requested effort at launch; Pi may clamp it later for the selected model. */
	launchThinking(spec: AgentRunSpec): ThinkingLevel | undefined;
	agentTree: AgentTree;
	tracker: AsyncRunTracker;
	/** Headless: joins the runs a call launched (see background-run.ts). */
	runs: BackgroundRuns;
	/** The launch pool, shared with the background `council` and `flow` runs (absent ⇒ a private one). */
	launchPool?: Semaphore;
	/** Current host registry metadata; missing entries are conservatively treated as writers. */
	getAllTools: () => ToolInfo[];
	/** Exact source file registered by this extension, used only to recognize its own AST reader. */
	ownExtensionPath: string;
	config: { ledgerV2: boolean };
	RUN_LIMITS: RunLimits;
	publishAgentTool(agentId: string, event: ToolEvent): void;
	stopRegistry: Map<string, () => void>;
	steerRegistry: Map<string, SteerFn>;
	drainBusBlock(): string;
	startPeek(): void;
}

export function registerDelegateTool(pi: ExtensionAPI, d: DelegateToolDeps): void {
	const toolIsReadOnly = (name: string): boolean => {
		const info = d.getAllTools().find((tool) => tool.name === name);
		if (!info) return false;
		if (["read", "grep", "find", "ls"].includes(name)) return info.sourceInfo.source === "builtin";
		if (name !== "code_outline") return false;
		const normalize = (value: string) => {
			const path = resolve(value);
			return process.platform === "win32" ? path.toLowerCase() : path;
		};
		return normalize(info.sourceInfo.path) === normalize(d.ownExtensionPath);
	};
	// ── delegate tool (opportunistic L0) ────────────────────────────────────────
	// A worker field means the same in `tasks[]` as at the top level, so the model reads each description
	// once: the top-level copy carries it, and the `tasks` description says the entries share it.
	const told = <T extends object>(schema: T, description: string): T => ({ ...schema, description });
	const ThinkingSchema = StringEnum(THINKING_LEVELS);
	const SkillsSchema = Type.Array(Type.String());
	const BriefListSchema = Type.Union([Type.String(), Type.Array(Type.String())]);
	const BriefSchema = Type.Object({
		objective: Type.String(), scopeRoe: Type.String(), position: Type.String(),
		constraints: BriefListSchema, requiredArtifacts: BriefListSchema, stopConditions: BriefListSchema,
	});
	const WriteSetSchema = Type.Array(Type.String());
	const ToolsSchema = Type.Array(Type.String());
	const IsolationSchema = Type.Union([Type.Literal("none"), Type.Literal("worktree")]);
	const VerificationSchema = Type.Object({
		command: Type.String({ minLength: 1, maxLength: VERIFICATION_MAX_COMMAND_CHARS }),
		timeoutMs: Type.Optional(Type.Integer({ minimum: 1, maximum: VERIFICATION_MAX_TIMEOUT_MS })),
	}, { additionalProperties: false });
	// Both copies keep these two: a batch that misses them launches with the wrong window or provider.
	const IdleWindowSchema = Type.Optional(Type.Number({
		description: `Maximum silence between worker events in ms. For a quiet tool, allow more than its longest expected silence. Omitted or nonpositive uses ${d.RUN_LIMITS.timeoutMs} ms. In a batch, set it on each tasks[] entry.`,
	}));
	const ModelSchema = Type.Optional(Type.String({ description: "Optional provider/id, or a loose name that resolves on your provider. Prefer cached nearby family/generation candidates; use `models` for targeted lookup or refresh only when needed. Omission retains saved/agent selections and defaults; an explicit current supervisor provider/id selects it deliberately, maintaining provider/billing authorization. Explicit user selections win." }));
	const DelegateTaskItem = Type.Object({
		agent: Type.String({ description: 'Agent to run — use "operator" for a dynamic, skill-driven executor' }),
		task: Type.String({ description: "Self-contained packet: objective, scope, allowed tools, success signal, non-goals" }),
		brief: Type.Optional(BriefSchema),
		name: Type.Optional(Type.String()),
		skills: Type.Optional(SkillsSchema),
		role: Type.Optional(Type.String()),
		thinking: Type.Optional(ThinkingSchema),
		model: ModelSchema,
		tools: Type.Optional(ToolsSchema),
		isolation: Type.Optional(IsolationSchema),
		mcp: Type.Optional(Type.Boolean()),
		timeoutMs: IdleWindowSchema,
		writeSet: Type.Optional(WriteSetSchema),
		verification: Type.Optional(VerificationSchema),
		outputContract: Type.Optional(Type.String()),
	});
	const DelegateParams = Type.Object({
		resume: Type.Optional(Type.String({ description: "Exact latest run id of a completed worker to continue with its saved conversation. Supply only resume, task and optionally brief; configuration stays pinned. Use intercom conversations to discover available workers." })),
		agent: Type.Optional(Type.String({ description: "Agent to delegate to (single mode)" })),
		task: Type.Optional(Type.String({ description: "Task for the agent (single mode)" })),
		brief: Type.Optional(Type.Object({
			objective: Type.String({ description: "Verifiable objective and success signal" }),
			scopeRoe: Type.String({ description: "In-scope targets plus hard scope/authorization boundaries" }),
			position: Type.String({ description: "Minimum starting state, foothold, credentials, or assumptions the worker may rely on" }),
			constraints: BriefListSchema, requiredArtifacts: BriefListSchema, stopConditions: BriefListSchema,
		}, {
			description: "This worker's structured brief. Required when the active persona has requireBrief, including read-only scouts. A batch needs a separate complete brief inside every tasks[] entry; task prose and this top-level field do not replace it.",
		})),
		name: Type.Optional(Type.String({ description: `${inventedLegNameHint()} As the supervisor, assign and pass this name before launch so the worker sees it from its first turn; omission remains valid and uses the configured agent's generic fallback.` })),
		skills: Type.Optional(told(SkillsSchema, "Exact installed skill names to preload for this worker. A nonempty selection supplies those instructions once instead of the full skill catalog; missing or model-disabled names fail before inference. Does not grant tools. Omit or use [] for normal discovery.")),
		role: Type.Optional(Type.String({ description: "On-the-fly specialist persona: extra system-prompt text appended to the agent's own (e.g. 'You are a Rust unsafe-code auditor…') — combine with `skills` to shape a dynamic sub-agent without authoring a file" })),
		thinking: Type.Optional(told(ThinkingSchema, "Requested effort for this leg (off, minimal, low, medium, high, xhigh, max). Overrides the agent and shared child defaults; Pi clamps to the selected model's capabilities. Results distinguish requested from observed Pi effort, not provider cognition.")),
		model: ModelSchema,
		tools: Type.Optional(told(ToolsSchema, "Tool allowlist override for this sub-agent; [] explicitly grants no tools")),
		isolation: Type.Optional(told(IsolationSchema, "worktree = run the sub-agent in an isolated git worktree (edits never touch the main tree)")),
		mcp: Type.Optional(Type.Boolean({ description: "true = give the sub-agent working MCP tools (runs it on the child engine so pi-mcp-adapter initializes; the default engine leaves MCP tools 'not initialized'). Pass any server session id in the task to share a server-keyed backend's state." })),
		timeoutMs: IdleWindowSchema,
		writeSet: Type.Optional(told(WriteSetSchema, "Repository-relative files/directories this leg alone may modify. Required for each parallel writer when the persona requires disjoint writes. bash/powershell/script/monitor, MCP and unknown tools may write even if the task says read-only. For temp-only shell work, omit writeSet and run without other writers. Parallel overlaps are rejected.")),
		verification: Type.Optional(told(VerificationSchema, "Optional foreground shell check after this worker succeeds, before exporting its isolated worktree. Requires isolation worktree and bash permission for supervisor and worker. Default deadline 120000 ms. A failed check fails the run and retains recovery files; no automatic retry. Never start background services.")),
		outputContract: Type.Optional(Type.String({ description: "Name of an installed output contract (see /doctor; built-in: default). Omit for free-form output — describe the report shape in requiredArtifacts instead." })),
		tasks: Type.Optional(Type.Array(DelegateTaskItem, {
			description: `Independent tasks as an array of objects (at most ${d.RUN_LIMITS.maxChildren} workers per call; split larger batches). Each entry carries its own agent, task, and any policy-required brief; top-level single-mode fields are not inherited. Its other fields are the top-level fields of the same names, applied to that worker only. Give each a bounded scope; parallel writers need disjoint writeSet values.`,
		})),
		concurrency: Type.Optional(
			Type.Integer({ minimum: 1, description: `Max children to run at once (default ${d.RUN_LIMITS.maxConcurrency}; larger requests are clamped)` }),
		),
	});

	// Canonicalise a delegate's requested model names to provider/id; return a clear
	// error (no spawn) when one is ambiguous/unknown so the supervisor retries with a
	// valid id instead of wasting a child on an unauthenticated provider.
	function resolveDelegateModels(params: DelegateCall, ctx: ExtensionContext): string | undefined {
		const models = configuredModels(ctx);
		if (models.length === 0) return undefined;
		const preferProvider = ctx.model?.provider; // the loader/session provider (the authenticated one)
		const slots: Array<{ ref: string; set: (v: string) => void; who: string }> = [];
		if (params.model) slots.push({ ref: params.model, set: (v) => { params.model = v; }, who: "the sub-agent" });
		params.tasks?.forEach((t, i) => {
			if (t.model) slots.push({ ref: t.model, set: (v) => { t.model = v; }, who: `task ${i + 1} (${t.agent})` });
		});
		for (const s of slots) {
			const r = resolveModelRef(s.ref, models, preferProvider);
			if (r.ok) {
				s.set(r.ref);
				continue;
			}
			const list = r.candidates.slice(0, 10).join(", ");
			return `delegate: model "${s.ref}" for ${s.who} is ${r.reason} — use an exact model id. Candidates: ${list}${r.candidates.length > 10 ? ", …" : ""}.`;
		}
		return undefined;
	}

	// The launch pool: EVERY delegate run passes through here, headless ones included, so a 20-task
	// fan-out respects one concurrency ceiling instead of opening 20 model sessions at once. Queued
	// runs show as "running" with no progress yet; stopping a queued run works (the engine settles a
	// pre-aborted signal without a model call). A background `council` takes ONE slot of this same
	// pool for its whole run (tools/background-run.ts); its inner legs are gated by the strategy SDK's own semaphore.
	// A `flow` takes none: the runs its script launches take their own.
	const asyncSlots = d.launchPool ?? new Semaphore(d.RUN_LIMITS.maxConcurrency);
	let asyncNameSequence = 0;

	// Runtime anti-loop guard: an identical (agent, model, task) delegation that failed
	// twice is vetoed BEFORE it spawns — the completion report's "don't re-issue" guidance
	// is advice; this is the enforcement (capabilities are never prompt-only).
	const ledger = new DelegationLedger({ ledgerV2: d.config.ledgerV2 });

	// One classifier for in-batch gates and the cross-call gate below. Built-in read tools are
	// readers only while Pi reports the builtin implementation; code_outline is read-only only when
	// its exact source path is this extension's registration. Unknown and overridden tools are writers.
	// `skills`/`role` remain prompt text; enforced session allowlists are the basis for this classification.
	function assessWorkspace(spec: { agent: string; tools?: string[] | undefined; mcp?: boolean | undefined }): WorkspaceAssessment {
		const configured = d.agents.find((agent) => agent.name === spec.agent);
		const effectiveTools = spec.tools !== undefined ? spec.tools : configured?.tools;
		const effectiveMcp = spec.mcp ?? configured?.mcp;
		const nonReadOnlyTools = effectiveMcp === true || effectiveTools === undefined ? null : effectiveTools.filter((tool) => !toolIsReadOnly(tool));
		const mayWrite = effectiveMcp === true || effectiveTools === undefined || (nonReadOnlyTools?.length ?? 0) > 0;
		return {
			mayWrite,
			tools: { source: spec.tools !== undefined ? "task" : configured?.tools !== undefined ? "agent" : "session-default", values: effectiveTools ?? null },
			mcp: { source: spec.mcp !== undefined ? "task" : configured?.mcp !== undefined ? "agent" : "default", value: effectiveMcp === true },
			reason: effectiveMcp === true ? "MCP enabled" : effectiveTools === undefined ? "session-default tools (host grant not enumerated)" : mayWrite ? "tools may write or are unrecognized" : "only recognized read-only tools (or no tools)",
			nonReadOnlyTools,
		};
	}
	const mayMutateWorkspace = (spec: { agent: string; tools?: string[] | undefined; mcp?: boolean | undefined }): boolean => assessWorkspace(spec).mayWrite;

	// Ownership intent belongs to the agent definition, not to the caller. An agent that declares the area
	// it alone writes (`writeSet` in its frontmatter: research → `.research/`) hands that area to each writing leg
	// that names none of its own, so the persona's ownership gate sees a writer with disjoint ownership
	// rather than an unknown one the supervisor would have to guess a fix for. A leg's own non-empty
	// writeSet always wins, and an agent that declares nothing leaves the leg exactly as the caller wrote
	// it. Declarative like the field it fills: the paths annotate and gate, nothing enforces them at runtime.
	function inheritAgentWriteSets(call: DelegateCall, assessments: readonly WorkspaceAssessment[]): DelegateCall {
		const declared = (agent: string | undefined, own: readonly string[] | undefined): string[] | undefined => {
			if (own?.some((path) => path.trim())) return undefined;
			const set = d.agents.find((candidate) => candidate.name === agent)?.writeSet;
			return set && set.length > 0 ? [...set] : undefined;
		};
		if (call.tasks && call.tasks.length > 0) {
			return {
				...call,
				tasks: call.tasks.map((task, index) => {
					const inherited = assessments[index]!.mayWrite ? declared(task.agent, task.writeSet) : undefined;
					return inherited ? { ...task, writeSet: inherited } : task;
				}),
			};
		}
		if (!call.agent || !mayMutateWorkspace({ ...call, agent: call.agent })) return call;
		const inherited = declared(call.agent, call.writeSet);
		return inherited ? { ...call, writeSet: inherited } : call;
	}

	// An interactive `tasks` fan-out of 2+ legs gets one header row — `delegate · N legs`, detail `k/N settled`
	// — that leaves with its last leg. Settlement only ever updates or removes it, never adds, so a leg that
	// settles after the tree was cleared (/new, shutdown) cannot resurrect it. Legs are counted as they
	// settle (not derived from the tracker), so a leg failing inside launch() cannot close it early.
	const batchRows = new Map<string, { size: number; settled: number }>();
	const batchRowId = (batch: string): string => `delegate:${batch}`;
	function openBatchRow(batch: string, size: number): string {
		batchRows.set(batch, { size, settled: 0 });
		const id = batchRowId(batch);
		d.agentTree.add({ id, label: `delegate · ${size} legs`, kind: "delegate", status: "running", detail: `0/${size} settled` });
		return id;
	}
	d.tracker.onComplete(({ batch }) => {
		if (batch === undefined) return;
		const row = batchRows.get(batch);
		if (!row) return;
		row.settled += 1;
		if (row.settled < row.size) {
			d.agentTree.update(batchRowId(batch), { detail: `${row.settled}/${row.size} settled` });
			return;
		}
		batchRows.delete(batch);
		d.agentTree.update(batchRowId(batch), { status: "done" }); // a node removed while "running" is reported as stopped
		d.agentTree.remove(batchRowId(batch));
	});

	// Launch one agent (tracked) and add its live async node to the tree. `label` is the bare codename
	// (nameFor) — the model is folded in here (and stored on the d.tracker entry) so the tree node and
	// every intercom digest show the SAME composed name. `inline` (headless) means the launching call
	// stays parked until the run settles, so the leg may not block on a supervisor reply it cannot give.
	// `fanOut` is set for a leg of a `tasks` call: its batch id, the per-call concurrency gate, and the
	// header row it hangs under (interactive fan-outs of 2+ legs only).
	function launchAsyncRun(agent: string, task: string, runSpec: AgentRunSpec, label: string, inline: boolean, fanOut?: { batch: string; slots: Semaphore | undefined; groupId: string | undefined }, continuation?: ConversationTurn, brief?: DelegateCall["brief"], ctx = d.lastCtx, flow?: FlowScope,
		launch: RunLauncher = (meta, run) => d.tracker.launch(meta, run)): string {
		let turn = continuation;
		// A worker a flow's script starts (`flow`) saves no conversation: a script's fan-out would fill the
		// continuation store, which never evicts.
		const model = shortModel(runSpec.model);
		const thinking = d.launchThinking(runSpec);
		// The writer classification travels WITH the run (d.tracker metadata), not in a side Set keyed by
		// the returned id: a thunk that throws synchronously settles the run inside launch(), so a
		// registration after launch() returns would re-insert an already-dead run and leak it.
		const id = launch({ agent, task, label, ...(model ? { model } : {}), mutates: mayMutateWorkspace(runSpec), ...(runSpec.writeSet ? { writeSet: runSpec.writeSet } : {}), queued: true, ...(fanOut ? { batch: fanOut.batch } : {}) }, (onProgress, runId) => {
			const nodeId = `async:${runId}`;
			// A real, HARD stop for the async run (a steer is only a soft request the child may
			// ignore): aborting this signal makes the engine call the sub-agent's `agent.abort()`.
			const ac = new AbortController();
			d.stopRegistry.set(nodeId, () => ac.abort());
			const execute = () =>
				asyncSlots.with(async () => {
					if (ac.signal.aborted) throw new DOMException("Agent aborted", "AbortError");
					d.tracker.markAdmitted(runId);
					if (!turn && ctx && !flow) turn = d.conversations?.start(ctx, runSpec, brief);
					const engine = d.buildEngine(
						undefined,
						(snap) => {
							if (ac.signal.aborted || d.tracker.peek(runId)?.settled) return;
							onProgress(snap);
							flow?.onProgress(runId, snap);
							if (snap.toolEvent) d.publishAgentTool(nodeId, snap.toolEvent);
							const now = Date.now();
							d.agentTree.update(nodeId, progressPatch(snap, now));
							// Any leg advancing is the batch advancing: its header must not show a false stall.
							if (fanOut?.groupId) d.agentTree.update(fanOut.groupId, { lastAdvanceAt: now });
						},
						{ async: !inline },
						// STOP via `ac.signal` (hard abort) and STEER via the run-id key (soft redirect) —
						// both work for the supervisor (intercom `stop`/`steer`) and the f9 overlay (`x`/`s`),
						// for ANY persona (these are supervisor→child controls, not child tools).
					);
					const actualSpec = turn ? turn.prepare(runSpec) : runSpec;
					const result = await engine.run(actualSpec, undefined, ac.signal, (steer) => {
						if (ac.signal.aborted || d.tracker.peek(runId)?.settled) return;
						d.steerRegistry.set(nodeId, steer);
						// live now — clear the "queued" marker and re-stamp the clock from run time, not
						// the queue-time seed, so the elapsed reading and stall badge are both honest.
						const now = Date.now();
						d.agentTree.update(nodeId, { detail: "", startedAt: now, lastAdvanceAt: now });
					});
					// A misbehaving or slow engine may resolve successfully after shutdown requested
					// cancellation. Never save its turn into a subsequent activation of the same session.
					const settled = ac.signal.aborted ? { ...result, ok: false, failureKind: "abort" as const, sessionSaved: false } : result;
					return turn ? turn.settle(runId, runSpec, settled) : settled;
				}, ac.signal);
			// A per-call semaphore composes with the process-wide ceiling. Acquire it first so a
			// queued member of a serial batch never occupies a global slot while waiting for its
			// predecessor, so `concurrency: 1` means one leg at a time.
			return (fanOut?.slots ? fanOut.slots.with(execute, ac.signal) : execute())
				.catch((error: unknown): AgentResult => {
					if (!ac.signal.aborted) throw error;
					return { agent, output: "", usage: emptyUsage(), ok: false, error: "agent aborted", failureKind: "abort" };
				})
				.then((r) => {
					if (shouldRecordDelegationOutcome(r)) {
						ledger.record(keyInputOf({ ...runSpec, task }), r.ok);
					}
					return r;
				}).finally(() => turn?.release());
		});
		const nodeId = `async:${id}`;
		const parentId = fanOut?.groupId ?? flow?.rootId;
		// "queued" until the semaphore grants a slot and the engine reports it steerable. Every
		// `async:*` node IS async by construction, so no "(async)" tag is needed — fold in the
		// model instead, matching the canonical `<codename> · <model>` name shown elsewhere.
		d.agentTree.add({
			id: nodeId,
			label: model ? `${label} · ${model}` : label,
			...(parentId ? { parentId } : {}),
			status: "running",
			kind: "subagent",
			agent,
			...(runSpec.model ? { model: runSpec.model } : {}),
			// The requested effort the launch card shows — the same resolver (explicit > agent >
			// child default), so the row and the card never disagree. Nothing observed is claimed here.
			...(thinking ? { thinking } : {}),
			detail: "queued",
		});
		// Arm the async-run status/stall monitor (no-op if both cadences are disabled). A headless leg runs
		// inline with nobody to read a status card, exactly as the pre-tracker headless path did.
		if (!inline) d.startPeek();
		return id;
	}

	// Headless (`pi -p`): nothing drains a follow-up once the process exits, so the call that launched
	// the runs joins them and returns the very report their completion follow-up would have carried.
	// A flow's script joins the same way and also receives each worker's own text (`forScript`).
	async function settleInline(ids: string[], signal: AbortSignal | undefined, onUpdate: AgentToolUpdateCallback | undefined, droppedNote = "", flow?: FlowScope) {
		const { runs, usage } = await d.runs.settle(ids, signal, (done, total) => {
			onUpdate?.({ content: [{ type: "text", text: `delegate: ${done}/${total} done` }], details: {} });
		}, flow);
		const ok = runs.every((run) => run.status === "done");
		const dropped = droppedNote && `

[pi-persona]${droppedNote}`;
		const settledRuns = runs.map((run) => {
			const modelUsed = observedRunModel(run);
			return { id: run.id, agent: run.agent, ...(run.label ? { label: run.label } : {}),
				...(run.model ? { requestedModel: run.model } : {}), ...(modelUsed ? { modelUsed } : {}) };
		});
		const scriptResults: FlowResultDetails | undefined = flow ? { flowResults: runs.map(flowRunResult) } : undefined;
		return {
			// A script's call must not take the supervisor's unread notes: its result is not the supervisor's.
			content: [{ type: "text" as const, text: `${buildCompletionReport(runs, fenceUntrusted, { bounded: false })}${dropped}${flow ? "" : d.drainBusBlock()}` }],
			details: ok ? { settledRuns, ...scriptResults } : failureDetails({ settledRuns, settlementPreview: delegateSettlementPreview(runs), ...scriptResults }),
			isError: !ok,
			...toolUsageField(usage),
		};
	}

	pi.registerTool({
		name: "delegate",
		label: "Delegate",
		description: [
			"Delegate bounded independent work to supervised sub-agents by default; you own the objective, decisions and result review. Keep quick, trivial or tightly coupled work local when a hand-off would add more overhead than value.",
			"Pass agent and task for one worker, or a tasks array for parallel workers. Required fields follow the active persona's delegation policy (the per-turn delegation brief shows the exact call shape); an incomplete call is rejected before any worker starts, and the error names what is missing.",
			"Continue a completed worker with { resume: '<latest run id>', task: '<follow-up>' }; intercom conversations lists resumable workers. This opens its saved conversation as a new tracked run, preserving its configuration and provider. It does not restart a live or stopped task. Configuration changes require a fresh worker.",
			"When disjoint writes are required, give every parallel writer a non-empty disjoint writeSet, including a writer started while earlier writers still run. Shells (bash/powershell), script/monitor, MCP and unknown tools count as writers even for read-only task prose. Readers need a runtime read-only tools grant and mcp: false; otherwise serialize with concurrency: 1. Top-level tools/writeSet are single-mode fields, never inherited by tasks[].",
			"Interactive sessions ALWAYS run it in the BACKGROUND: you get run ids at once and stay free, and each result wakes you as a completion follow-up (a `tasks` call wakes you ONCE, when its last leg settles). Work independently meanwhile; when only children remain, end your turn. NEVER sleep, poll, or arm a `timer` to wait for a child. Headless sessions (`pi -p`) block for the turn and return results inline.",
			"Steering received during an active tool may be acted on after that tool returns; do not assume arbitrary tool work is interrupted immediately.",
			"No fitting agent? Shape one on the fly: `operator` + `role` (extra system prompt) + `skills`.",
			"Assign each worker's name before launch so it sees the same identity from its first turn; omitted names keep the generic fallback.",
			"A `model` may be a loose name ('sonnet', 'opus-4.6', 'claude-pro-max-native/opus-4-6') — it resolves to YOUR provider's id; ambiguous names return",
			"candidates. Other options: name, thinking (per-leg effort; Pi clamps), tools, outputContract, writeSet, isolation: \"worktree\", mcp, concurrency, timeoutMs.",
		].join(" "),
		parameters: DelegateParams,
		// Pi validates after preparation, including its native primitive/null coercion.
		prepareArguments: (raw) => prepareDelegateArguments(raw) as Static<typeof DelegateParams>,
		async execute(toolCallId, rawParams, signal, onUpdate, ctx) {
			d.lastCtx = ctx;
			// Interactive sessions (TUI and RPC) ALWAYS run in the background: the supervisor stays free
			// and results return as follow-ups (the idle-gated push path). Headless (`pi -p`) launches the
			// SAME runs but joins them before returning — the single turn must carry the result. A runtime
			// constraint, not a model-facing choice, so there is no flag.
			const inline = isInline(ctx);
			// A flow's script waits for its workers too, but they still run as background legs: the
			// supervisor is free to answer them.
			const flow = flowOf(toolCallId);
			const joined = inline || flow !== undefined;
			const coerced = coerceDelegateParams(rawParams);
			if (!coerced.ok) return { content: [{ type: "text", text: coerced.error }], details: failureDetails({}), isError: true };
			let params = coerced.params;
			let continuation: ConversationTurn | undefined;
			let transferred = false;
			try {
			if (params.resume !== undefined) {
				const resumed = d.conversations?.resume(ctx, params as unknown as Record<string, unknown>);
				if (!resumed?.ok) return { content: [{ type: "text", text: resumed?.error ?? "Worker conversation storage is unavailable." }], details: failureDetails({}), isError: true };
				params = resumed.value.params;
				continuation = resumed.value.turn;
			}
			const executionGate = d.controller.gate("delegate", params);
			if (executionGate) return { content: [{ type: "text", text: executionGate.reason }], details: failureDetails({}), isError: true };
			for (const task of params.tasks?.length ? params.tasks : [params]) {
				if (!task.verification) continue;
				const agent = d.agents.find((entry) => entry.name === task.agent);
				const caps = d.controller.capabilities;
				const error = (task.isolation ?? agent?.isolation) !== "worktree"
					? "delegate: verification requires isolation: worktree (or an agent configured for worktree isolation)."
					: !pi.getActiveTools().includes("bash") || (caps && !canCallTool(caps, "bash"))
						? "delegate: verification requires callable supervisor bash permission." : undefined;
				if (error) return { content: [{ type: "text", text: error }], details: failureDetails({}), isError: true };
			}
			const policy = d.controller.activePersona?.delegation;
			const defaultOutputContract = policy?.outputContract;
			if (defaultOutputContract) {
				params = params.tasks && params.tasks.length > 0
					? {
							...params,
							tasks: params.tasks.map((task) => task.outputContract?.trim() ? task : { ...task, outputContract: defaultOutputContract }),
						}
					: params.agent && params.task && !params.outputContract?.trim()
						? { ...params, outputContract: defaultOutputContract }
						: params;
			}
			// Before classification and every ownership consumer (the gate, the overlap check, the run specs).
			const requestedTasks = params.tasks ?? [];
			const assessments = requestedTasks.map(assessWorkspace);
			params = inheritAgentWriteSets(params, assessments);
			if (policy?.requireBrief) {
				const briefError = validateDelegationBrief(params);
				if (briefError) return { content: [{ type: "text", text: briefError }], details: failureDetails({}), isError: true };
			}
			if (params.tasks && params.tasks.length > 0) {
				const effectiveConcurrency = normalizeDelegateConcurrency(params.concurrency, d.RUN_LIMITS.maxConcurrency);
				const admittedTasks = params.tasks.slice(0, d.RUN_LIMITS.maxChildren);
				const classified = admittedTasks.map((task, index) => ({ task, index, requested: requestedTasks[index]!, assessment: assessments[index]! }));
				const writing = classified.filter((entry) => entry.assessment.mayWrite);
				if (policy?.requireFreshVerification && policy.verificationAgents && policy.verificationAgents.length > 0) {
					const verifierNames = new Set(policy.verificationAgents);
					const droppedVerifiers = params.tasks
						.slice(d.RUN_LIMITS.maxChildren)
						.filter((task) => verifierNames.has(task.agent));
					if (droppedVerifiers.length > 0) {
						const names = [...new Set(droppedVerifiers.map((task) => `"${task.agent}"`))].join(", ");
						const message =
							`delegate: the max-children limit (${d.RUN_LIMITS.maxChildren}) would truncate declared fresh verifier ${names}. ` +
							"Split the mutations into smaller batches and run every verifier after the final material mutation; no partial batch was started.";
						return { content: [{ type: "text", text: message }], details: failureDetails({}), isError: true };
					}
					const verifiers = classified.filter(({ task }) => verifierNames.has(task.agent));
					// A declared verifier may itself have `bash` for running tests; that makes it a
					// potential filesystem writer for ownership purposes, but not the material mutation
					// it is meant to approve. Compare it only with the other mutating roles here.
					const mutations = writing.filter(({ task }) => !verifierNames.has(task.agent));
					const lastMutation = mutations.reduce((last, entry) => Math.max(last, entry.index), -1);
					const staleOrder = effectiveConcurrency === 1 && verifiers.some(({ index }) => index <= lastMutation);
					if (mutations.length > 0 && verifiers.length > 0 && (effectiveConcurrency > 1 || staleOrder)) {
						const names = verifiers.map(({ index, task }) => `tasks[${index}] ("${task.agent}")`).join(", ");
						const reason = effectiveConcurrency > 1
							? "would overlap a material mutation"
							: "is ordered before a material mutation";
						const message = `delegate: fresh verification must run after every material mutation; ${names} ${reason}. Serialize the batch with every writer first and every declared verifier last, or start the verifier in a later call once every writer has SETTLED (interactive: end your turn; its completion follow-up wakes you) — a later call while a writer is still running is rejected the same way.`;
						return { content: [{ type: "text", text: message }], details: failureDetails({}), isError: true };
					}
				}
				if (effectiveConcurrency > 1) {
					if (policy?.requireDisjointWrites) {
						if (writing.length > 1) {
							const unowned = writing.filter(({ task }) => !task.writeSet?.some((path) => path.trim()));
							if (unowned.length > 0) {
								const missing = unowned.map(({ index, task }) => `tasks[${index}] ("${task.agent}")`);
								// One remedy per leg, naming the parameters: the caller should never have to guess a fix.
								const remedies = unowned.map(({ index, task }) => `tasks[${index}] ("${task.agent}"): add writeSet: ["<files or directories only this leg edits>"].`);
								const message = `delegate: this persona requires disjoint ownership for parallel writers; missing non-empty writeSet on ${missing.join(", ")}.\n${remedies.join(" ")}\nOr make readers with tools: ["read","grep","find","ls","code_outline"] (or pick scout). Set mcp: false for readers. Shells, script/monitor, MCP and unknown tools can write regardless of task prose.\nOr serialize the batch with concurrency: 1.`;
								const rejection = { code: "parallel-write-set-required" as const,
									tasks: unowned.map(({ index, task }) => ({ index, agent: task.agent, ...(task.name ? { name: task.name } : {}) })),
									diagnostics: snapshotRejectionDiagnostics(rawParams, effectiveConcurrency, classified),
								};
								return { content: [{ type: "text", text: message }], details: failureDetails({ rejection }), isError: true };
							}
						}
					}
					const writeSetError = validateParallelWriteSets(admittedTasks);
					if (writeSetError) return { content: [{ type: "text", text: writeSetError }], details: failureDetails({}), isError: true };
				}
			}
			// The gate above sees ONE call. Interactive delegate is ALWAYS background, so the
			// remedy it prescribes — run the verifier in a later call — lands WHILE the mutation is
			// still running unless the same rule holds across calls; the policy would otherwise be
			// defeated by following its own instructions. Guidance is never the enforcement here
			// (capabilities are runtime-checked), so a verifier waits for the writers to settle.
			if (policy?.requireFreshVerification && policy.verificationAgents && policy.verificationAgents.length > 0) {
				const verifierNames = new Set(policy.verificationAgents);
				const requestedAgents = params.tasks && params.tasks.length > 0 ? params.tasks.map((t) => t.agent) : params.agent ? [params.agent] : [];
				if (requestedAgents.some((agent) => verifierNames.has(agent))) {
					// A declared verifier's own background legs are not the mutation it must approve
					// (same carve-out the in-batch gate makes for a test-running verifier).
					const liveMutations = d.tracker.writers().filter((run) => !verifierNames.has(run.agent));
					if (liveMutations.length > 0) {
						const verifierList = [...new Set(requestedAgents.filter((agent) => verifierNames.has(agent)))].map((agent) => `"${agent}"`).join(", ");
						const visibleMutations = liveMutations.slice(0, 8);
						const omittedMutations = liveMutations.length - visibleMutations.length;
						const inFlight = `${visibleMutations.map((run) => `${run.id} (${sanitizeLabel(run.agent)})`).join(", ")}${omittedMutations > 0 ? `, … +${omittedMutations} more` : ""}`;
						const message =
							`delegate: fresh verification must run after every material mutation; ${verifierList} cannot start while ${inFlight} ${liveMutations.length === 1 ? "is" : "are"} still running and may mutate the workspace. ` +
							(inline
								? "The writer's own call returns its result; start the verifier in a later call against the resulting state."
								: "End your turn; the writer's completion follow-up wakes you, then start the verifier against the resulting state.");
						return { content: [{ type: "text", text: message }], details: failureDetails({}), isError: true };
					}
				}
			}
			// Disjoint ownership has the same cross-call hole: a writer started in a later call runs
			// BESIDE the writers still live, so it is a parallel writer even when its own call has one leg.
			// Checked once for the whole call, before any leg launches, so a batch never meets its own legs.
			if (policy?.requireDisjointWrites) {
				const legs = params.tasks && params.tasks.length > 0
					? params.tasks.slice(0, d.RUN_LIMITS.maxChildren).map((task, index) => ({ owner: task, label: `tasks[${index}] ("${task.agent}")`, mayWrite: assessments[index]!.mayWrite }))
					: params.agent ? [{ owner: params, label: `"${params.agent}"`, mayWrite: mayMutateWorkspace({ ...params, agent: params.agent }) }] : [];
				const newWriters = legs.filter((leg) => leg.mayWrite);
				// An absolute or escaping path names no repository-relative ownership and would look disjoint
				// from every relative one, so it is refused here even when nothing else is running.
				for (const leg of newWriters) {
					const invalid = leg.owner.writeSet?.find((path) => path.trim() && writeSetPathError(path));
					if (invalid) {
						const message = `delegate: ${leg.label} writeSet path "${invalid}" is ${writeSetPathError(invalid)}.`;
						return { content: [{ type: "text", text: message }], details: failureDetails({}), isError: true };
					}
				}
				const live = d.tracker.writers().map((run) => ({ id: run.id, agent: sanitizeLabel(run.agent), ...(run.writeSet ? { writeSet: run.writeSet } : {}) }));
				const conflicts = findLiveWriteConflicts(newWriters.map((leg) => leg.owner), live);
				if (conflicts.length > 0) {
					// A new writer without ownership collides with every live writer; otherwise name only the runs involved.
					const involved = conflicts.some((conflict) => conflict.kind === "unowned-new")
						? live
						: [...new Set(conflicts.flatMap((conflict) => (conflict.kind === "unowned-new" ? [] : [conflict.run])))];
					const visible = involved.slice(0, 8);
					const running = `${visible.map((run) => `${run.id} (${run.agent})`).join(", ")}${involved.length > visible.length ? `, … +${involved.length - visible.length} more` : ""}`;
					const reasons = conflicts.map((conflict) =>
						conflict.kind === "unowned-live"
							? `${conflict.run.id} (${conflict.run.agent}) has no declared writeSet, so no other writer can run beside it until it settles.`
							: conflict.kind === "unowned-new"
								? `${newWriters[conflict.index]!.label}: add writeSet: ["<files or directories only this leg edits>"], disjoint from the running writers.`
								: `${newWriters[conflict.index]!.label} writeSet path "${conflict.newPath}" overlaps ${conflict.run.id} (${conflict.run.agent}) path "${conflict.livePath}".`);
					const message =
						`delegate: this persona requires disjoint ownership for parallel writers, and ${running} ${involved.length === 1 ? "is" : "are"} still running and may write the workspace.\n` +
						`${reasons.join("\n")}\n` +
						(inline
							? "Or wait: each running writer's own call returns its result; start this writer in a later call against the resulting state."
							: "Or wait: end your turn; a writer's completion follow-up wakes you, then start this one against the resulting state.") +
						' Readers (tools: ["read","grep","find","ls","code_outline"], mcp: false) are never blocked.';
					return { content: [{ type: "text", text: message }], details: failureDetails({}), isError: true };
				}
			}
			const modelErr = resolveDelegateModels(params, ctx);
			if (modelErr) return { content: [{ type: "text", text: modelErr }], details: failureDetails({}), isError: true };
			// Pre-spawn agent validation (mirrors the model path): a wrong name returns the
			// installed list instead of spawning into a bare engine failure, and a typo never
			// counts toward the ledger's 2-strike veto.
			const agentErr = unknownAgentError(
				params.tasks && params.tasks.length > 0 ? params.tasks.map((t) => t.agent) : params.agent ? [params.agent] : [],
				d.agents.map((a) => a.name),
			);
			if (agentErr) return { content: [{ type: "text", text: agentErr }], details: failureDetails({}), isError: true };
			// Same pre-spawn rule for output contracts: a prose description or a typo here used to become a
			// runtime engine failure on every leg; now it is one rejection that names the installed contracts.
			const contractErr = unknownContractError(
				params.tasks && params.tasks.length > 0 ? params.tasks.map((t) => t.outputContract) : [params.outputContract],
				d.contractNames(),
			);
			if (contractErr) return { content: [{ type: "text", text: contractErr }], details: failureDetails({}), isError: true };
			// Anti-loop veto (after model canonicalisation, so keys match retries): an
			// identical delegation that already failed twice does not spawn again.
			const requested =
				params.tasks && params.tasks.length > 0
					? params.tasks.map(keyInputOf)
					: params.agent && params.task
						? [keyInputOf({ ...params, agent: params.agent, task: params.task })]
						: [];
			const veto = ledger.vet(requested);
			if (veto) return { content: [{ type: "text", text: veto }], details: failureDetails({}), isError: true };
			if (params.tasks && params.tasks.length > 0) {
				const tasks = params.tasks.slice(0, d.RUN_LIMITS.maxChildren);
				const launch = d.tracker.reserveBatch(tasks.length);
				const dropped = params.tasks.length - tasks.length;
				const effectiveConcurrency = normalizeDelegateConcurrency(params.concurrency, d.RUN_LIMITS.maxConcurrency);
				// Avoid an extra scheduling hop when the requested limit cannot bind (also keeps a
				// one-leg background launch observably immediate, as it was before per-call limits).
				const batchSlots = effectiveConcurrency < tasks.length ? new Semaphore(effectiveConcurrency) : undefined;
				const nameOffset = asyncNameSequence;
				asyncNameSequence += tasks.length;
				// One id per call: the name offset only ever grows, so no two calls share it.
				const batch = `batch-${nameOffset.toString(36)}`;
				const fanOut = { batch, slots: batchSlots, groupId: !joined && tasks.length > 1 ? openBatchRow(batch, tasks.length) : undefined };
				const runs = tasks.map((t, i): DelegateLaunchSnapshot => {
					// Routed through specOf() (not a hand-rolled field list): a per-leg knob such as `timeoutMs`
					// lands here for free instead of needing a second copy.
					const spec = specOf(t, nameOffset + i);
					const thinking = d.launchThinking(spec);
					const label = nameFor(t, nameOffset + i);
					const id = launchAsyncRun(t.agent, t.task, spec, label, inline, fanOut, undefined, t.brief, ctx, flow, launch);
					const model = shortModel(spec.model);
					return { id, label, agent: t.agent, ...(model ? { model } : {}), ...(thinking ? { thinking } : {}), request: snapshotLaunchRequest(spec) };
				});
				const ids = runs.map((run) => run.id);
				const droppedNote = dropped > 0 ? ` ${dropped} task(s) beyond the max-children limit (${d.RUN_LIMITS.maxChildren}) were dropped.` : "";
				if (joined) return settleInline(ids, signal, onUpdate, droppedNote, flow);
				return {
					content: [
						{
							type: "text",
							text: `Launched ${ids.length} background leg${ids.length === 1 ? "" : "s"} as one batch: ${runs.map((run) => `${run.id} (${runDisplayName(run)})`).join(", ")}; you will be woken ONCE when the batch settles (${END_TURN_NOTE}).${droppedNote}`,
						},
					],
					details: { runIds: ids, runs, ...(dropped > 0 ? { dropped } : {}) },
					isError: false,
				};
			}
			if (params.agent && params.task) {
				const agent = params.agent;
				const task = params.task;
				const nameIndex = asyncNameSequence++;
				// Use the canonical mapper here too: explicit `none`/`false` and future fields must
				// survive exactly as they do in a fan-out.
				const single = { ...params, agent, task };
				const runSpec = specOf(single, nameIndex);
				const thinking = d.launchThinking(runSpec);
				const label = nameFor(single, nameIndex);
				const id = launchAsyncRun(agent, task, runSpec, label, inline, undefined, continuation, params.brief, ctx, flow);
				transferred = true;
				if (joined) return settleInline([id], signal, onUpdate, "", flow);
				const model = shortModel(runSpec.model);
				return {
					content: [
						{
							type: "text",
							text: `Launched async run ${id} (${agent}) — runs in the background and wakes you on completion (${END_TURN_NOTE}).`,
						},
					],
					details: { runId: id, runs: [{ id, label, agent, ...(model ? { model } : {}), ...(thinking ? { thinking } : {}), request: snapshotLaunchRequest(runSpec) }] },
					isError: false,
				};
			}
			return {
				content: [{ type: "text", text: "delegate: provide either { agent, task } or { tasks: [{ agent, task }, ...] }" }],
				details: failureDetails({}),
				isError: true,
			};
			} finally { if (!transferred) continuation?.release(); }
		},

		renderCall(args, theme, context) {
			const pending = renderPendingCall("delegate", theme, context);
			if (pending) return pending;
			const title = theme.fg("toolTitle", theme.bold("delegate "));
			const coerced = coerceDelegateParams(args);
			const view = coerced.ok ? coerced.params : undefined;
			if (typeof args.resume === "string" && args.resume.trim()) {
				const label = `resume ${sanitizeLabel(args.resume)}`;
				return new Text(`${title}${theme.fg("accent", theme.bold(compactVisibleLine(label, MAX_COLLAPSED_CARD_COLUMNS - visibleWidth("delegate "))))}`, 0, 0);
			}
			if (view?.tasks && view.tasks.length > 0) {
				// Names live in the tree / final card — keep the call line itself minimal. A UNIFORM
				// declared effort rides along (every leg declares the same level; mixed or undeclared
				// stays silent — no re-parsing of stringified tasks); per-leg rows carry their own.
				const first = view.tasks[0]!;
				const uniform = view.tasks.every((task) => task.thinking === first.thinking) ? first.thinking : undefined;
				const effort = effortText(uniform);
				return new Text(`${title}${theme.fg("accent", `parallel (${view.tasks.length})${effort ? ` · ${effort}` : ""}`)}`, 0, 0);
			}
			const aliasValue = (view?.name?.trim() ? view.name : undefined) ?? view?.agent ?? (typeof args.name === "string" ? args.name : undefined) ?? (typeof args.agent === "string" ? args.agent : "?");
			const alias = compactInlineText(aliasValue || "?", { maxChars: 80 }) || "?";
			const modelValue = view?.model ?? args.model;
			const agent = compactInlineText(view?.agent ?? (typeof args.agent === "string" ? args.agent : ""), { maxChars: 40 });
			const model = typeof modelValue === "string" && modelValue.trim() ? compactInlineText(modelValue, { maxChars: 80 }) : "";
			const titleLine = `${title}${theme.fg("accent", theme.bold(compactVisibleLine(alias, MAX_COLLAPSED_CARD_COLUMNS - visibleWidth("delegate "))))}`;
			// Only the effort THIS call's args declare — never a value inherited from agent config.
			const thinking = view?.thinking ?? (isThinkingLevel(args.thinking) ? args.thinking : undefined);
			const metadata = launchRowMetadata({ agent, model, ...(thinking ? { thinking } : {}) }, MAX_COLLAPSED_CARD_COLUMNS - 2);
			const metadataLine = metadata ? theme.fg("dim", `  ${metadata}`) : "";
			return new Text([titleLine, metadataLine].filter(Boolean).join("\n"), 0, 0);
		},

		renderResult(result, { expanded, isPartial: resultIsPartial }, theme, context) {
			// Safe: the delegate `execute` above stores `{ runId | runIds, runs, dropped }` (interactive launch)
			// or nothing (a headless call's report is its text) in `details`; the double cast just narrows
			// Pi's opaque `details` type to that known shape for rendering.
			const details = result.details as unknown as { runId?: string; runIds?: string[]; runs?: unknown; dropped?: number; settlementPreview?: ReturnType<typeof delegateSettlementPreview> } | undefined;
			// Native Pi supplies only content/details in result; the host owns the error flag.
			const isError = context?.isError ?? result.isError;
			const rejection = renderDelegateRejection(result, { expanded }, theme, context);
			if (isError && rejection) return rejection;
			const first = result.content[0];
			const fallback = details?.runIds?.length
				? `async runs ${details.runIds.join(", ")}`
				: details?.runId
					? `async run ${details.runId}`
					: "(no output)";
			const text = sanitizeTerminalText(first?.type === "text" ? first.text : fallback);
			const allowTracker = context === undefined || context.isPartial === true;
			const rows = details ? launchRows(details, d.tracker, allowTracker) : [];
			if (expanded) {
				if (details?.runId || details?.runIds?.length) return new Text(expandedLaunchDetails(text, rows), 0, 0);
				// A headless report may contain failed legs and have empty details too. Only its
				// runtime settlement envelope distinguishes that report from a host diagnostic.
				const report = /^\[pi-persona\] \d+ async runs? settled — \d+ done, \d+ failed(?:, \d+ stopped)?(?:\n|$)/.test(text);
				if (isError && !report) return new Text(theme.fg("toolOutput", text), 0, 0);
				return createReportBody(text, theme, {}, context?.lastComponent);
			}
			if (details?.runId || details?.runIds?.length) {
				if (rows.length > 0 && !isError) {
					// A one-admitted-leg fan-out is still a fan-out when maxChildren dropped
					// declared tasks; keep its truncation count in the collapsed receipt.
					const hasDroppedTasks = typeof details.dropped === "number"
						&& Number.isFinite(details.dropped)
						&& details.dropped > 0;
					if (rows.length === 1 && !hasDroppedTasks && context
						&& matchesCompleteSingleCall(context.args, context.argsComplete, context.isPartial || resultIsPartial, rows[0]!)) {
						const hint = hiddenLaunchRequestHint(rows[0]!.request, context);
						// The call header only knows explicit args; keep inherited launch intent visible here.
						const row = rows[0]!;
						const effort = row.thinking !== context.args.thinking ? effortText(row.thinking) : "";
						return new Text(`${theme.fg("accent", theme.bold("launched"))}${effort ? theme.fg("dim", ` · ${effort}`) : ""}${hint ? theme.fg("dim", ` · ${hint}`) : ""}`, 0, 0);
					}
					if (rows.length === 1 && !hasDroppedTasks) {
						const lines = singleLaunchReceipt(rows[0]!, context);
						return new Text([
							theme.fg("accent", theme.bold(lines[0] ?? "launched")),
							...lines.slice(1).map((line) => theme.fg("dim", line)),
						].join("\n"), 0, 0);
					}
					const lines = collapsedLaunchRows(rows, details.dropped, context);
					return new Text(lines.map((line, index) => {
						const prefix = index === 0
							? theme.fg("toolTitle", theme.bold(line.prefix))
							: theme.fg("dim", line.prefix);
						const label = line.label ? theme.fg("accent", theme.bold(line.label)) : "";
						const metadata = line.metadata ? theme.fg("dim", ` · ${line.metadata}`) : "";
						const suffix = line.suffix ? theme.fg("dim", line.suffix) : "";
						return `${prefix}${label}${metadata}${suffix}`;
					}).join("\n"), 0, 0);
				}
				if (isError) {
					const preview = compactDiagnosticPreview(text, { maxLines: 4, maxLineChars: 100 });
					return new Text(`${theme.fg("error", theme.bold("failed"))}\n${theme.fg("toolOutput", preview.text)}${preview.truncated ? `\n${theme.fg("dim", expandDetailHint(context))}` : ""}`, 0, 0);
				}
				const ids = details.runIds?.length ? details.runIds.slice(0, 3) : [details.runId as string];
				const omitted = (details.runIds?.length ?? 0) - ids.length;
				const dropped = details.dropped ? ` · ${details.dropped} task${details.dropped === 1 ? "" : "s"} dropped (max children)` : "";
				// The call line above already says "delegate"; the receipt carries only what happened.
				return new Text(`${theme.fg("toolTitle", theme.bold("launched "))}${theme.fg("accent", `${ids.join(", ")}${omitted > 0 ? `, +${omitted} more` : ""}`)}${theme.fg("dim", dropped)}`, 0, 0);
			}
			if (isError) {
				const settled = details?.settlementPreview;
				const savedPreview = typeof settled?.text === "string" ? settled.text : undefined;
				const stopped = savedPreview && settled?.status === "stopped";
				const renderPreview = savedPreview ? compactVisibleText : compactDiagnosticPreview;
				const preview = renderPreview(savedPreview || text, { maxLines: 4, maxLineChars: 100 });
				return new Text(`${theme.fg(stopped ? "warning" : "error", theme.bold(stopped ? "stopped" : "failed"))}\n${theme.fg("toolOutput", preview.text)}${savedPreview || preview.truncated ? `\n${theme.fg("dim", expandDetailHint(context))}` : ""}`, 0, 0);
			}
			return new Text(theme.fg("toolOutput", compactVisibleText(text, { maxLines: 4, maxLineChars: 100 }).text), 0, 0);
		},
	});
}
