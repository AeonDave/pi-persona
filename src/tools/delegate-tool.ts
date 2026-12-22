/** `delegate` tool registration. */
import type { AgentToolUpdateCallback, ExtensionAPI, ExtensionContext, KeybindingHints } from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";
import { StringEnum } from "@earendil-works/pi-ai";
import { THINKING_LEVELS, isThinkingLevel, type ThinkingLevel } from "../core/types.ts";
import { planDelegateWorkspace, type WorkspaceSource } from "./delegate-workspace.ts";
import { canCallTool } from "../core/capabilities.ts";
import { VERIFICATION_MAX_COMMAND_CHARS, VERIFICATION_MAX_TIMEOUT_MS, verificationSummary } from "../core/worktree-verification.ts";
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
import { resolveModelRef } from "../core/models.ts";
import { toolUsageField } from "../ui/usage.ts";
import { admitFlowRuns, flowOf, flowRunResult, type FlowResultDetails, type FlowScope } from "../flow/scope.ts";
import { expandDetailHint, failureDetails, isInline, sanitizeLabel } from "../extension/shared.ts";
import {
	DelegationLedger, type DelegateParams as DelegateCall,
	type DelegateTask, type PlannedLeg, keyInputOf, nameFor,
	shortModel, shouldRecordDelegationOutcome, specOf, unknownAgentError, unknownContractError, OUTPUT_CONTRACT_HINT,
	validateDelegationBrief, coerceDelegateParams, prepareDelegateArguments,
} from "./delegate.ts";
import { Semaphore } from "../orchestration/parallel.ts";
import type { AgentRunSpec, SteerFn, StrategyEngine } from "../orchestration/sdk.ts";
import type { AgentResult } from "../orchestration/types.ts";
import type { PersonaController } from "../persona/controller.ts";
import type { AgentTree } from "../ui/agent-tree.ts";
import { buildCompletionReport, observedRunModel, runDisplayName, type AsyncRunTracker, type RunLauncher } from "../engine/async.ts";
import { storageAdvisory, type BackgroundRuns } from "./background-run.ts";
import { emptyUsage, type ProgressSnapshot, type ToolEvent } from "../engine/stream.ts";
import { progressPatch } from "../ui/agent-tree.ts";
import type { ConversationTurn, WorkerConversations } from "../extension/conversations.ts";

function refused(text: string, rejection?: object) {
	return { content: [{ type: "text" as const, text }], details: failureDetails(rejection ? { rejection } : {}), isError: true };
}

interface BatchLaunch {
	batch: string;
	slots?: Semaphore;
	groupId?: string;
	launch: RunLauncher;
}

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

export interface DelegateToolDeps extends WorkspaceSource {
	conversations?: WorkerConversations;
	get lastCtx(): ExtensionContext | undefined;
	set lastCtx(value: ExtensionContext | undefined);
	controller: PersonaController;
	contractNames: () => string[];
	buildEngine: (signal?: AbortSignal, onProgress?: (s: ProgressSnapshot) => void, opts?: { async?: boolean }) => StrategyEngine;
	/** Selected requested effort at launch; Pi may clamp it later for the selected model. */
	launchThinking(spec: AgentRunSpec): ThinkingLevel | undefined;
	agentTree: AgentTree;
	/** Headless: joins the runs a call launched (see background-run.ts). */
	runs: BackgroundRuns;
	/** The launch pool, shared with the background `council` and `flow` runs (absent ⇒ a private one). */
	launchPool?: Semaphore;
	config: { ledgerV2: boolean };
	publishAgentTool(agentId: string, event: ToolEvent): void;
	stopRegistry: Map<string, () => void>;
	steerRegistry: Map<string, SteerFn>;
	drainBusBlock(): string;
	startPeek(): void;
}

export function registerDelegateTool(pi: ExtensionAPI, d: DelegateToolDeps): void {
	// ── delegate tool (opportunistic L0) ────────────────────────────────────────
	// A worker field means the same in `tasks[]` as at the top level, so keep its description there once;
	// the `tasks` description tells the model that entries share those worker-field meanings.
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
		description: `Longest silence between this worker's events, in ms (default ${d.RUN_LIMITS.timeoutMs} ms). Give a quiet tool more than its longest silence; in a batch, set it on each tasks[] entry.`,
	}));
	const ModelSchema = Type.Optional(Type.String({ description: "provider/id, or a loose name ('sonnet') resolved on your provider; an ambiguous one returns candidates. Omit to keep the saved or agent default. Never change provider or billing route unless the user asked." }));
	const DelegateTaskItem = Type.Object({
		agent: Type.String(),
		task: Type.String(),
		retain: Type.Optional(Type.Boolean()),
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
		resume: Type.Optional(Type.String({ description: "Latest run id of a completed worker: continues its saved conversation as a new run, configuration and provider pinned (a change needs a fresh worker; a live, failed or cancelled worker cannot resume). Pass only resume, task and an optional brief. `intercom conversations` lists them." })),
		agent: Type.Optional(Type.String({ description: 'Agent for one worker. No fitting agent: "operator", shaped with `role` and `skills`' })),
		task: Type.Optional(Type.String({ description: "Self-contained packet: objective, scope, success signal, non-goals" })),
		retain: Type.Optional(Type.Boolean({ description: "Set true when the user asks to save this worker (up to 7 days). Otherwise first turns are cached until space is needed. Successful resumes and worktrees are saved automatically. Not for flow." })),
		brief: Type.Optional(Type.Object({
			objective: Type.String({ description: "Verifiable objective and success signal" }),
			scopeRoe: Type.String({ description: "In-scope targets plus hard scope/authorization boundaries" }),
			position: Type.String({ description: "Minimum starting state, foothold, credentials, or assumptions the worker may rely on" }),
			constraints: BriefListSchema, requiredArtifacts: BriefListSchema, stopConditions: BriefListSchema,
		}, {
			description: "This worker's structured brief, required where the active persona has requireBrief (read-only scouts too). In a batch every tasks[] entry carries its own; neither task prose nor this top-level field replaces it.",
		})),
		name: Type.Optional(Type.String({ description: "This worker's name, seen by it from its first turn: `<call-sign>-<purpose>`, the call-sign a fresh short invention (a mood, a place, an object), never reused. A label, not a task. Omitted: the agent's generic name." })),
		skills: Type.Optional(told(SkillsSchema, "Exact installed skill names to preload: the worker gets those instructions instead of the full skill catalog. A missing or model-disabled name fails before the worker starts. Grants no tools. Omit for normal discovery.")),
		role: Type.Optional(Type.String({ description: "Extra system-prompt text appended to the agent's own, to make it a specialist for this run (e.g. 'You are a Rust unsafe-code auditor…')" })),
		thinking: Type.Optional(told(ThinkingSchema, "Reasoning effort for this worker, over the agent's default; Pi clamps it to what the model supports.")),
		model: ModelSchema,
		tools: Type.Optional(told(ToolsSchema, "Tool allowlist override for this sub-agent; [] explicitly grants no tools")),
		isolation: Type.Optional(told(IsolationSchema, "worktree = run the sub-agent in an isolated git worktree (edits never touch the main tree)")),
		mcp: Type.Optional(Type.Boolean({ description: "true gives this worker working MCP tools (it runs as a child process; otherwise they stay 'not initialized'). To share a server's state, pass its session id in the task." })),
		timeoutMs: IdleWindowSchema,
		writeSet: Type.Optional(told(WriteSetSchema, "Repository-relative files/directories this worker alone may modify. Where the persona requires disjoint writes, every parallel writer needs one, also a writer started while earlier ones still run; overlaps are rejected. A worker with a shell, script/monitor, MCP or unknown tools counts as a writer whatever its task says: grant readers read-only `tools` and `mcp: false`, or use `concurrency: 1`. For temp-only shell work, omit it and run without other writers.")),
		verification: Type.Optional(told(VerificationSchema, "Foreground shell check on actual worktree edits, not a patch in the reply (default deadline 120000 ms). Needs isolation worktree, and bash for supervisor and worker. A failed check fails the run and keeps recovery files; no retry. Never start background services.")),
		outputContract: Type.Optional(Type.String({ description: "Installed output contract (built-in: default). " + OUTPUT_CONTRACT_HINT })),
		tasks: Type.Optional(Type.Array(DelegateTaskItem, {
			description: `Independent workers for one batch (at most ${d.RUN_LIMITS.maxChildren}; split larger batches). Each entry supplies its own agent, task and any required brief; no top-level values are inherited. Worker fields use the top-level descriptions and apply only to that entry.`,
		})),
		concurrency: Type.Optional(
			Type.Integer({ minimum: 1, description: `Workers of this batch running at once (at most ${d.RUN_LIMITS.maxConcurrency}, the default)` }),
		),
	});

	// Canonicalise a delegate's requested model names to provider/id; return a clear
	// error (no spawn) when one is ambiguous/unknown so the supervisor retries with a
	// valid id instead of wasting a child on an unauthenticated provider.
	function resolveDelegateModels(params: DelegateCall, ctx: ExtensionContext): string | undefined {
		const models = configuredModels(ctx);
		if (models.length === 0) return undefined;
		const slots = [
			{ task: params, who: "the sub-agent" },
			...(params.tasks ?? []).map((task, i) => ({ task, who: `task ${i + 1} (${task.agent})` })),
		];
		for (const { task, who } of slots) {
			if (!task.model) continue;
			const result = resolveModelRef(task.model, models, ctx.model?.provider);
			if (!result.ok) {
				const list = result.candidates.slice(0, 10).join(", ");
				return `delegate: model "${task.model}" for ${who} is ${result.reason} — use an exact model id. Candidates: ${list}${result.candidates.length > 10 ? ", …" : ""}.`;
			}
			task.model = result.ref;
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

	function retention(task: DelegateTask): "save" | "cache" {
		const isolation = task.isolation ?? d.agents.find((agent) => agent.name === task.agent)?.isolation;
		return task.retain || isolation === "worktree" ? "save" : "cache";
	}

	// Single and batch launches share one classification, identity and receipt.
	// Keep the raw task for the retry ledger; specOf also appends the structured brief.
	function launchAsyncRun(
		leg: PlannedLeg, index: number, ctx: ExtensionContext, inline: boolean,
		flow: FlowScope | undefined, fanOut?: BatchLaunch, continuation?: ConversationTurn,
	): DelegateLaunchSnapshot {
		const { agent, task, brief } = leg.task;
		const runSpec = specOf(leg.task, index);
		const label = runSpec.name;
		const launch: RunLauncher = fanOut?.launch ?? ((meta, run) => d.tracker.launch(meta, run));
		let turn = continuation;
		const model = shortModel(runSpec.model);
		const thinking = d.launchThinking(runSpec);
		// The writer classification travels WITH the run (d.tracker metadata), not in a side Set keyed by
		// the returned id: a thunk that throws synchronously settles the run inside launch(), so a
		// registration after launch() returns would re-insert an already-dead run and leak it.
		const id = launch({
			agent, task, label, queued: true, mutates: leg.assessment.mayWrite,
			...(flow ? { delivery: "flow" } : {}),
			...(model ? { model } : {}),
			...(runSpec.writeSet ? { writeSet: runSpec.writeSet } : {}),
			...(fanOut ? { batch: fanOut.batch } : {}),
		}, (onProgress, runId) => {
			const nodeId = `async:${runId}`;
			// A real, HARD stop for the async run (a steer is only a soft request the child may
			// ignore): aborting this signal makes the engine call the sub-agent's `agent.abort()`.
			const ac = new AbortController();
			d.stopRegistry.set(nodeId, () => ac.abort());
			const execute = () =>
				asyncSlots.with(async () => {
					if (ac.signal.aborted) throw new DOMException("Agent aborted", "AbortError");
					d.tracker.markAdmitted(runId);
					// A script fan-out must not fill the continuation store.
					if (!turn && !flow) turn = d.conversations?.start(ctx, runSpec, brief, retention(leg.task));
					const engine = d.buildEngine(
						undefined,
						(snap) => {
							if (ac.signal.aborted || d.tracker.peek(runId)?.settled) return;
							onProgress(snap);
							flow?.onProgress(runId, snap);
							if (snap.toolEvent) d.publishAgentTool(nodeId, snap.toolEvent);
							d.agentTree.update(nodeId, progressPatch(snap, Date.now()));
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
		return { id, label, agent, ...(model ? { model } : {}), ...(thinking ? { thinking } : {}), request: snapshotLaunchRequest(runSpec) };
	}

	// Headless (`pi -p`): nothing drains a follow-up once the process exits, so the call that launched
	// the runs joins them and returns the very report their completion follow-up would have carried.
	// A flow's script joins the same way and also receives each worker's own text (`forScript`).
	async function settleInline(ids: string[], signal: AbortSignal | undefined, onUpdate: AgentToolUpdateCallback | undefined, advisory: ReturnType<typeof storageAdvisory>, droppedNote = "", flow?: FlowScope) {
		const { runs, usage } = await d.runs.settle(ids, signal, (done, total) => {
			onUpdate?.({ content: [{ type: "text", text: `delegate: ${done}/${total} done` }], details: {} });
		}, flow);
		const ok = runs.every((run) => run.status === "done");
		const dropped = droppedNote && `

[pi-persona]${droppedNote}`;
		const settledRuns = runs.map((run) => {
			const modelUsed = observedRunModel(run);
			return { id: run.id, agent: run.agent, ...(run.label ? { label: run.label } : {}),
				...(run.model ? { requestedModel: run.model } : {}), ...(modelUsed ? { modelUsed } : {}),
				...(run.result?.verification ? { verification: verificationSummary(run.result.verification) } : {}) };
		});
		const scriptResults: FlowResultDetails | undefined = flow ? { flowResults: runs.map(flowRunResult) } : undefined;
		return {
			// A script's call must not take the supervisor's unread notes: its result is not the supervisor's.
			content: [{ type: "text" as const, text: `${buildCompletionReport(runs, fenceUntrusted, { bounded: false })}${dropped}${advisory.note}${flow ? "" : d.drainBusBlock()}` }],
			details: ok ? { settledRuns, ...scriptResults, ...advisory.details } : failureDetails({ settledRuns, settlementPreview: delegateSettlementPreview(runs), ...scriptResults, ...advisory.details }),
			isError: !ok,
			...toolUsageField(usage),
		};
	}

	pi.registerTool({
		name: "delegate",
		label: "Delegate",
		// Project only our own declaration. Keep the active set and nested call gates intact.
		prepareLoadout: () => d.agents.length ? undefined : { hiddenDeclarations: ["delegate"] },
		description: [
			"Hand bounded, independent work to supervised sub-agents; you keep the objective, the decisions and the review. Keep quick or tightly coupled work local.",
			"One agent + task or a tasks[] batch. Missing required fields are named and reject the call before launch.",
			"Interactive: IDs now; one wake for uncollected results when idle. Do independent work, then end your turn; never sleep, poll or arm a `timer` to wait for a worker. Headless: inline.",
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
			if (!coerced.ok) return refused(coerced.error);
			let params = coerced.params;
			let continuation: ConversationTurn | undefined;
			let transferred = false;
			try {
				if (params.resume !== undefined) {
					const resumed = d.conversations?.resume(ctx, params as unknown as Record<string, unknown>);
					if (!resumed?.ok) return refused(resumed?.error ?? "Worker conversation storage is unavailable.");
					params = resumed.value.params;
					continuation = resumed.value.turn;
				}
				const executionGate = d.controller.gate("delegate", params);
				if (executionGate) return refused(executionGate.reason);
				for (const task of params.tasks?.length ? params.tasks : [params]) {
					if (!task.verification) continue;
					const agent = d.agents.find((entry) => entry.name === task.agent);
					const caps = d.controller.capabilities;
					const error = (task.isolation ?? agent?.isolation) !== "worktree"
						? "delegate: verification requires isolation: worktree (or an agent configured for worktree isolation)."
						: !pi.getActiveTools().includes("bash") || (caps && !canCallTool(caps, "bash"))
							? "delegate: verification requires callable supervisor bash permission." : undefined;
					if (error) return refused(error);
				}
				const policy = d.controller.activePersona?.delegation;
				if (policy?.requireBrief) {
					const error = validateDelegationBrief(params);
					if (error) return refused(error);
				}
				const plan = planDelegateWorkspace(params, policy, d, rawParams, inline);
				if ("error" in plan) return refused(plan.error, plan.rejection);
				const { tasks, admitted, concurrency } = plan;

				// Canonicalise before the anti-loop check. Batch-level fields are not inherited.
				const call = plan.batch ? { ...params, tasks } : tasks[0] ?? params;
				const modelError = resolveDelegateModels(call, ctx);
				if (modelError) return refused(modelError);
				const agentError = unknownAgentError(tasks.map(t => t.agent), d.agents.map(a => a.name));
				if (agentError) return refused(agentError);
				const contractError = unknownContractError(tasks.map(t => t.outputContract), d.contractNames());
				if (contractError) return refused(contractError);
				if (!tasks.length) return refused("delegate: provide either { agent, task } or { tasks: [{ agent, task }, ...] }");
				const veto = ledger.vet(tasks.map(keyInputOf));
				if (veto) return refused(veto);
				// A flow's whole request must fit. Refused calls never consume its budget.
				if (flow && tasks.some(task => task.retain)) return refused("delegate: flow workers cannot retain conversations.");
				const overBudget = flow && admitFlowRuns(flow, tasks.length);
				if (overBudget) return refused(overBudget);

				// Check each store once per call, before reserving run IDs or starting the engine.
				// Only requested saves and resumes need transcript quota advice. An ordinary
				// cache miss is not an operator action; terminal report advice is independent.
				const saves = continuation || flow ? 0 : admitted.filter(leg => retention(leg.task) === "save").length;
				const advisory = storageAdvisory(ctx, d.runs, admitted.length, saves || continuation
					? d.conversations?.launchWarnings(ctx, saves, continuation?.previous) : undefined);
				if (plan.batch) {
					const launch = d.tracker.reserveBatch(admitted.length);
					const dropped = tasks.length - admitted.length;
					const nameOffset = asyncNameSequence;
					asyncNameSequence += admitted.length;
					const batch = `batch-${nameOffset.toString(36)}`;
					const fanOut: BatchLaunch = { batch, launch };
					// Avoid an extra scheduling hop when the per-call limit cannot bind.
					if (concurrency < admitted.length) fanOut.slots = new Semaphore(concurrency);
					if (!joined && admitted.length > 1) fanOut.groupId = openBatchRow(batch, admitted.length);
					const runs = admitted.map(leg => launchAsyncRun(leg, nameOffset + leg.index, ctx, inline, flow, fanOut));
					const ids = runs.map((run) => run.id);
					const droppedNote = dropped > 0 ? ` ${dropped} task(s) beyond the max-children limit (${d.RUN_LIMITS.maxChildren}) were dropped.` : "";
					if (joined) return settleInline(ids, signal, onUpdate, advisory, droppedNote, flow);
					return {
						content: [
							{
								type: "text",
								text: `Launched ${ids.length} background leg${ids.length === 1 ? "" : "s"} as one batch: ${runs.map((run) => `${run.id} (${runDisplayName(run)})`).join(", ")}; you will be woken ONCE when the batch settles (${END_TURN_NOTE}).${droppedNote}${advisory.note}`,
							},
						],
						details: { runIds: ids, runs, ...(dropped > 0 ? { dropped } : {}), ...advisory.details },
						isError: false,
					};
				}
				const run = launchAsyncRun(admitted[0]!, asyncNameSequence++, ctx, inline, flow, undefined, continuation);
				transferred = true;
				if (joined) return settleInline([run.id], signal, onUpdate, advisory, "", flow);
				return {
					content: [{ type: "text", text: `Launched async run ${run.id} (${run.agent}) — runs in the background and wakes you on completion (${END_TURN_NOTE}).${advisory.note}` }],
					details: { runId: run.id, runs: [run], ...advisory.details },
					isError: false,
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
