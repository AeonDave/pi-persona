/** Delegate's call-local workspace plan. No launches, reservations or persistent state. */
import type { ToolInfo } from "@earendil-works/pi-coding-agent";
import type { AgentConfig } from "../agents/agent.ts";
import type { RunLimits } from "../core/capabilities.ts";
import { freshVerificationConflict, type VerificationConflict } from "../core/fresh-verification.ts";
import { findLiveWriteConflicts, validateParallelWriteSets, writeSetPathError } from "../core/ownership.ts";
import type { AsyncRunTracker } from "../engine/async.ts";
import { isWorkspaceReader } from "../extension/native-tools.ts";
import { sanitizeLabel } from "../extension/shared.ts";
import type { DelegationPolicy } from "../persona/persona.ts";
import { snapshotRejectionDiagnostics } from "./delegate-diagnostics.ts";
import { normalizeDelegateConcurrency, type DelegateParams, type DelegateTask, type PlannedLeg, type WorkspaceAssessment } from "./delegate.ts";

export interface WorkspaceSource {
	agents: readonly AgentConfig[];
	/** Current host registry metadata; missing entries are conservatively treated as writers. */
	getAllTools: () => ToolInfo[];
	/** Exact source file registered by this extension, used only to recognize its own AST reader. */
	ownExtensionPath: string;
	tracker: AsyncRunTracker;
	RUN_LIMITS: RunLimits;
}

interface WorkspacePlan {
	batch: boolean;
	tasks: DelegateTask[];
	admitted: PlannedLeg[];
	concurrency: number;
}

interface Refusal {
	error: string;
	rejection?: {
		code: "parallel-write-set-required";
		tasks: { index: number; agent: string; name?: string }[];
		diagnostics: ReturnType<typeof snapshotRejectionDiagnostics>;
	};
}

/** One bounded, sanitized live-run list for both ownership and verification decisions. */
function runningList(runs: readonly { id: string; agent?: string }[]): string {
	const shown = runs.slice(0, 8).map(run => `${run.id} (${sanitizeLabel(run.agent ?? "agent")})`);
	if (runs.length > shown.length) shown.push(`… +${runs.length - shown.length} more`);
	return shown.join(", ");
}

function verificationRefusal(conflict: VerificationConflict, inline: boolean): string {
	if (conflict.kind === "truncated") {
		const names = conflict.agents.map(name => `"${name}"`).join(", ");
		return `delegate: the max-children limit (${conflict.limit}) would truncate declared fresh verifier ${names}. ` +
			"Split the mutations into smaller batches and run every verifier after the final material mutation; no partial batch was started.";
	}
	if (!("live" in conflict)) {
		const names = conflict.tasks.map(({ index, agent }) => `tasks[${index}] ("${agent}")`).join(", ");
		const reason = conflict.kind === "parallel" ? "would overlap a material mutation" : "is ordered before a material mutation";
		return `delegate: fresh verification must run after every material mutation; ${names} ${reason}. ` +
			"Serialize the batch with every writer first and every declared verifier last, or start the verifier in a later call once every writer has settled.";
	}
	const writer = conflict.kind === "live-writer";
	const names = [...new Set(conflict.tasks.map(({ agent }) => `"${agent}"`))].join(", ");
	const role = writer ? "writer" : "verifier";
	const next = writer ? "start the verifier against the resulting state" : "start the mutation and verify any resulting changes";
	return `delegate: fresh verification must run after every material mutation; ${names} cannot start while ` +
		`${runningList(conflict.live)} ${conflict.live.length === 1 ? "is" : "are"} still running${writer ? " and may mutate the workspace" : ""}. ` +
		(inline ? `Start a later call after the ${role}'s own call returns; ${next}.`
			: `End your turn; the ${role}'s completion follow-up wakes you, then ${next}.`);
}

function assessWorkspace(
	task: DelegateTask, agent: AgentConfig | undefined, isReader: (name: string) => boolean,
): WorkspaceAssessment {
	const tools = task.tools ?? agent?.tools;
	const mcp = task.mcp ?? agent?.mcp ?? false;
	const nonReadOnlyTools = mcp || tools === undefined ? null : tools.filter(name => !isReader(name));
	const mayWrite = nonReadOnlyTools === null || nonReadOnlyTools.length > 0;
	return {
		mayWrite, nonReadOnlyTools,
		tools: { source: task.tools !== undefined ? "task" : agent?.tools !== undefined ? "agent" : "session-default", values: tools ?? null },
		mcp: { source: task.mcp !== undefined ? "task" : agent?.mcp !== undefined ? "agent" : "default", value: mcp },
		reason: mcp ? "MCP enabled" : tools === undefined ? "session-default tools (host grant not enumerated)"
			: mayWrite ? "tools may write or are unrecognized" : "only recognized read-only tools (or no tools)",
	};
}

function missingOwnership(writers: PlannedLeg[], admitted: PlannedLeg[], concurrency: number, raw: unknown): Refusal | undefined {
	if (writers.length < 2) return undefined;
	const missing = writers.filter(({ task }) => !task.writeSet?.some(path => path.trim()));
	if (!missing.length) return undefined;
	const labels = missing.map(({ index, task }) => `tasks[${index}] ("${task.agent}")`);
	const remedies = labels.map(label => `${label}: add writeSet: ["<files or directories only this leg edits>"].`);
	return {
		error: `delegate: this persona requires disjoint ownership for parallel writers; missing non-empty writeSet on ${labels.join(", ")}.\n${remedies.join(" ")}\n` +
			'Or make readers with tools: ["read","grep","find","ls","code_outline"] (or pick scout). Set mcp: false for readers. Shells, script/monitor, MCP and unknown tools can write regardless of task prose.\nOr serialize the batch with concurrency: 1.',
		rejection: {
			code: "parallel-write-set-required",
			tasks: missing.map(({ index, task }) => ({ index, agent: task.agent, ...(task.name ? { name: task.name } : {}) })),
			diagnostics: snapshotRejectionDiagnostics(raw, concurrency, admitted),
		},
	};
}

function liveOwnershipError(writers: PlannedLeg[], batch: boolean, source: WorkspaceSource, inline: boolean): string | undefined {
	if (!writers.length) return undefined;
	const labels = writers.map(({ task, index }) => batch ? `tasks[${index}] ("${task.agent}")` : `"${task.agent}"`);
	// Escaping or absolute paths are not ownership, even with no other live writer.
	for (const [i, { task }] of writers.entries()) {
		for (const path of task.writeSet ?? []) {
			if (!path.trim()) continue;
			const error = writeSetPathError(path);
			if (error) return `delegate: ${labels[i]} writeSet path "${path}" is ${error}.`;
		}
	}
	const live = source.tracker.writers().map(({ id, agent, writeSet }) => ({
		id, agent: sanitizeLabel(agent), ...(writeSet ? { writeSet } : {}),
	}));
	const conflicts = findLiveWriteConflicts(writers.map(leg => leg.task), live);
	if (!conflicts.length) return undefined;
	// Only a new unowned writer conflicts with the entire live set.
	const involved = conflicts.some(c => c.kind === "unowned-new")
		? live : [...new Set(conflicts.flatMap(c => c.kind === "unowned-new" ? [] : [c.run]))];
	const reasons = conflicts.map(c => {
		switch (c.kind) {
			case "unowned-live": return `${c.run.id} (${c.run.agent}) has no declared writeSet, so no other writer can run beside it until it settles.`;
			case "unowned-new": return `${labels[c.index]}: add writeSet: ["<files or directories only this leg edits>"], disjoint from the running writers.`;
			case "overlap": return `${labels[c.index]} writeSet path "${c.newPath}" overlaps ${c.run.id} (${c.run.agent}) path "${c.livePath}".`;
		}
	});
	return `delegate: this persona requires disjoint ownership for parallel writers, and ${runningList(involved)} ${involved.length === 1 ? "is" : "are"} still running and may write the workspace.\n` +
		`${reasons.join("\n")}\n` +
		(inline ? "Or wait: each running writer's own call returns its result; start this writer in a later call against the resulting state."
			: "Or wait: end your turn; a writer's completion follow-up wakes you, then start this one against the resulting state.") +
		' Readers (tools: ["read","grep","find","ls","code_outline"], mcp: false) are never blocked.';
}

/** Keep the full request for model, contract, ledger and budget checks. Only admitted
 * legs own paths or launch. A declared verifier must never be silently truncated. */
export function planDelegateWorkspace(
	params: DelegateParams, policy: DelegationPolicy | undefined, source: WorkspaceSource, raw: unknown, inline: boolean,
): WorkspacePlan | Refusal {
	const batch = !!params.tasks?.length;
	const requests = params.tasks?.length ? params.tasks
		: params.agent && params.task ? [{ ...params, agent: params.agent, task: params.task }] : [];
	const { maxChildren, maxConcurrency } = source.RUN_LIMITS;
	const concurrency = normalizeDelegateConcurrency(params.concurrency, maxConcurrency);

	// One host inventory per call, never a cache across calls. Only the original
	// builtin readers and our own AST reader are exempt from write ownership.
	let tools: ToolInfo[] | undefined;
	const isReader = (name: string): boolean => {
		const info = (tools ??= source.getAllTools()).find(tool => tool.name === name);
		return !!info && isWorkspaceReader(info, source.ownExtensionPath);
	};
	const legs = requests.map((requested, index): PlannedLeg => {
		const agent = source.agents.find(entry => entry.name === requested.agent);
		const assessment = assessWorkspace(requested, agent, isReader);
		const task = { ...requested };
		if (policy?.outputContract && !task.outputContract?.trim()) task.outputContract = policy.outputContract;
		if (assessment.mayWrite && agent?.writeSet?.length && !task.writeSet?.some(path => path.trim())) {
			task.writeSet = [...agent.writeSet];
		}
		return { index, requested, task, assessment };
	});
	if (policy?.requireFreshVerification && policy.verificationAgents?.length) {
		const candidates = legs.map(({ task, assessment }) => ({ agent: task.agent, mayWrite: assessment.mayWrite }));
		const conflict = freshVerificationConflict(candidates, source.tracker.running(), policy.verificationAgents, maxChildren, concurrency);
		if (conflict) return { error: verificationRefusal(conflict, inline) };
	}
	const admitted = batch ? legs.slice(0, maxChildren) : legs;
	const writers = admitted.filter(leg => leg.assessment.mayWrite);
	if (batch && concurrency > 1) {
		const refusal = policy?.requireDisjointWrites && missingOwnership(writers, admitted, concurrency, raw);
		if (refusal) return refusal;
		// Even a reader's explicitly declared paths participate in batch overlap.
		const error = validateParallelWriteSets(admitted.map(leg => leg.task));
		if (error) return { error };
	}
	if (policy?.requireDisjointWrites) {
		const error = liveOwnershipError(writers, batch, source, inline);
		if (error) return { error };
	}
	return { batch, tasks: legs.map(leg => leg.task), admitted, concurrency };
}
