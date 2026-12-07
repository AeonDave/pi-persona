/**
 * Engine adapter — bridges the Strategy SDK's `StrategyEngine` seam to the real
 * ChildProcessEngine. Resolves an agent name to its config (model/tools/prompt),
 * runs the child, and (when a contract is requested) validates the structured
 * output, attaching it or failing the result.
 */

import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { validateWorkerSession } from "./worker-session.ts";
import { SESSION_CONTRACT_ENV, SESSION_CONTRACT_ERROR_MARKER, SESSION_CONTRACT_START_REJECTION_MARKER } from "./session-contract.ts";

import type { AgentConfig } from "../agents/agent.ts";
import { type ContractDef, contractInstructions, parseAndValidate, pinContract, type PinnedContract } from "../core/contract.ts";
import { sanitizeDisplayLabel } from "../core/display-label.ts";
import { EVIDENCE_GUIDANCE, shouldAppendEvidenceGuidance } from "../core/evidence.ts";
import { resolveLegThinking } from "../core/leg-thinking.ts";
import type { ThinkingLevel } from "../core/types.ts";
import { assignedIdentityPrompt } from "../core/naming.ts";
import { MEMORY_PERSONA_ENV } from "../core/companion.ts";
import { encodeSelectedSkills, SELECTED_SKILLS_ENV, SELECTED_SKILLS_ERROR_MARKER } from "./skills.ts";
import { roleHint } from "../orchestration/roster.ts";
import { isPositiveFiniteMs } from "../core/config.ts";
import type { AgentProgress, AgentRunSpec, SteerFn, StrategyEngine } from "../orchestration/sdk.ts";
import type { AgentResult } from "../orchestration/types.ts";
import { type ChildEngineOptions, type ChildRunSpec, runChildAgent } from "./child.ts";
import { looksLikeProviderError } from "./errors.ts";
import { piHostModuleHint } from "./host-module.ts";
import { nextChildHandle } from "./handles.ts";
import { admitResultReadTool, referenceHandoffFailure } from "./result-grant.ts";
import { makeScopedResultReader, type ResultArchiveView } from "../results/retrieval.ts";
import type { PreparedResultReader, ScopedReader } from "../bus/result-reader.ts";
import { combineSignals } from "./signals.ts";
import { emptyUsage } from "./stream.ts";
import { toolModifierFailure, unknownAgentFailure, unknownContractFailure } from "./spec-preflight.ts";
import { mergeSessionToolAllowlist } from "./session-tools.ts";

/** The engine-side face of the cross-process broker (spec B3/B4/B7) — a child-engine
 *  spawn's connection to the supervisor-hosted relay. The concrete implementation
 *  (wrapping `bus/broker/host.ts`) is built in the extension wiring; this adapter only
 *  consumes the seam. */
export interface EngineAdapterBroker {
	/** The session-scoped endpoint (`PI_PERSONA_BUS`) passed to the child's env. */
	endpoint: string;
	/** Pre-registers the about-to-be-spawned child's handle, display label and peer-roster data
	 *  with the host, before the child process is spawned. Returns the child's one-shot
	 *  registration token (`PI_PERSONA_BUS_TOKEN`); the host trusts this record, not the child. */
	register(info: { handle: string; label?: string; group?: string; peers?: boolean }): string;
	/** Unregisters the handle once the run has settled (success, failure, or abort). */
	unregister(handle: string): void;
	/** Pushes a `steer` frame to the connected (or not-yet-connected) child.
	 *  Returns false when the handle is unknown (not pre-registered / already forgotten). */
	steerFrame(handle: string, text: string): boolean;
	/** Whether `handle` currently has a live ask (`decision`/`interview`) awaiting a reply — the
	 *  parent-side idle/startup watchdogs consult this before killing a silent leg (R9): a leg
	 *  blocked on the supervisor is re-armed, not killed. */
	hasPendingAskFrom(handle: string): boolean;
	/** Strict, AWAITED result-reader preflight for a reference-handoff leg (the broker host binds
	 *  a single-use token to this handle). Must complete BEFORE `register` and the spawn — a
	 *  missing broker/binding fails the leg closed with zero usage instead of degrading bus-less. */
	prepareResultReader(handle: string, reader: ScopedReader, signal?: AbortSignal): Promise<PreparedResultReader>;
}

export interface EngineAdapterDeps {
	/** Immutable owning supervisor persona; null explicitly means no persona. */
	memoryPersona?: string | null;
	resolveAgent: (name: string) => AgentConfig | undefined;
	contracts?: (name: string) => ContractDef | undefined;
	signal?: AbortSignal;
	/** Known agent names, for self-correcting unknown-agent errors (mirrors the model path). */
	listAgents?: () => string[];
	/** Installed output-contract names (built-in `default` + files) for the self-correcting hint. */
	listContracts?: () => string[];
	/** Per-agent model override (e.g. a persona's configured ensemble models).
	 *  Precedence: explicit spec.model > modelFor(agent, role) > the agent's own default. `role` is
	 *  the on-the-fly role this run carries, when it has one, so a member's own assignment key
	 *  (`agent#hash`) resolves ahead of the bare agent's. */
	modelFor?: (agent: string, role?: string) => string | undefined;
	/** Configured/inherited child effort, below explicit leg and agent selections. */
	childThinking?: string;
	/** The shared behavioral layer (docs/SPINE.md), prepended to every leg's prompt. This is the
	 *  WORKER variant (`prompts/spine.worker.md`), not the supervisor text — a leg runs headless
	 *  with no user to confirm anything with. Absent/empty (the default) ⇒ the composed prompt is
	 *  byte-identical to the pre-spine one. */
	spine?: string;
	/** Forwarded to the child engine (e.g. a test invocation resolver). */
	childOptions?: ChildEngineOptions;
	cwd?: string;
	/** Cross-process comm plane (spec B1-B7). Absent ⇒ the child spawns with no
	 *  `PI_PERSONA_BUS`/`PI_PERSONA_HANDLE` env, no host, no steer frames. Present ⇒ every
	 *  spawn is registered with the host and gets a live handle for `onSteerable`. */
	broker?: EngineAdapterBroker;
	/** Persona-level bus capability (`EffectiveCapabilities.canUseBus`). Default true.
	 *  When false, a spec's `peers` request is dropped (no peer registration, no
	 *  `PI_PERSONA_PEERS` env) — mirrors `inproc.ts`'s `wantsPeers` gate so the same
	 *  persona-capability restriction holds on both engines (spec B7). */
	canUseBus?: boolean;
	/** Allow the broker-connected child's `contact_supervisor` `decision`/`interview` to
	 *  BLOCK for a reply — async runs only. Sync runs hold the supervisor's turn, so
	 *  blocking would deadlock: default false, mirroring `inproc.ts`'s `allowBlocking`
	 *  default. Forwarded to the child as `PI_PERSONA_ALLOW_BLOCKING` (bridge.ts). */
	allowBlocking?: boolean;
	/** The owning session's terminal archive (a GETTER — the owner can change across sessions).
	 *  Required by any leg carrying `resultRefs` (flow reference handoff): the scoped reader
	 *  handed to the broker pages THIS archive, after a zero-usage preflight verified every
	 *  granted ref is durably stored. Absent ⇒ such legs fail closed before any spawn. */
	resultArchive?: () => ResultArchiveView | undefined;
}

export function makeEngine(deps: EngineAdapterDeps): StrategyEngine {
	const memoryPersona = deps.memoryPersona;
	// Per-run contract pinning (I3): an engine instance is created per run, so the first
	// time a contract is used we pin `name@hash` and reuse that frozen snapshot for the
	// rest of the run — hot-reloading a contract file can't change an in-flight run.
	const pinned = new Map<string, PinnedContract>();
	const pinnedDef = (name: string): ContractDef | undefined => {
		const cached = pinned.get(name);
		if (cached) return cached.def;
		const def = deps.contracts?.(name);
		if (!def) return undefined;
		const fresh = pinContract(def);
		pinned.set(name, fresh);
		return fresh.def;
	};

	// Peer-scoping group (B7): ONE id per engine instance, mirroring `inproc.ts`'s
	// per-instance `peerLabels` map — `buildEngine` makes a fresh engine per
	// delegate/council/flow-phase/async-launch, so this naturally scopes the host's
	// `list` roster to the members of ONE run.
	const peerGroup = randomUUID();

	return {
		async run(
			spec: AgentRunSpec,
			onProgress?: (p: AgentProgress) => void,
			callSignal?: AbortSignal,
			/** Called once with a steer handle when the broker is on (in-process parity). */
			onSteerable?: (steer: SteerFn) => void,
		): Promise<AgentResult> {
			const beforeStart = (result: AgentResult): AgentResult => ({ ...result, sessionQuiescent: true, ...(spec.session ? { sessionSaved: false } : {}) });
			const cfg = deps.resolveAgent(spec.agent);
			if (!cfg) return beforeStart(unknownAgentFailure(spec.agent, deps.listAgents?.() ?? []));
			if (spec.session) {
				try { await validateWorkerSession(spec.session, deps.cwd ?? process.cwd()); }
				catch (error) { return { agent: spec.agent, output: "", usage: emptyUsage(), ok: false, failureKind: "agent", error: `[${spec.agent}] Worker session: ${error instanceof Error ? error.message : String(error)}`, sessionSaved: false, sessionQuiescent: true }; }
			}
			let thinkingRequested: ThinkingLevel | undefined;
			try {
				thinkingRequested = resolveLegThinking(spec, cfg, deps.childThinking);
			} catch (error) {
				return beforeStart({ agent: spec.agent, output: "", usage: emptyUsage(), ok: false, failureKind: "contract", error: `[${spec.agent}] ${error instanceof Error ? error.message : String(error)}` });
			}
			const tools = spec.tools ?? cfg.tools;
			const invalidTools = toolModifierFailure(spec.agent, tools);
			if (invalidTools) return beforeStart(invalidTools);

			// ── reference handoff preflight (contract 3/4) — BEFORE any broker work or spawn ──
			// Admission uses the SAME shared rule as the in-process engine; storage is verified
			// durable (session-entry); the broker binding is AWAITED before registration/spawn.
			// Any miss is a zero-usage contract failure and the child is never invoked.
			let admittedTools = tools;
			let resultReader: ScopedReader | undefined;
			if (spec.resultRefs !== undefined && spec.resultRefs.length > 0) {
				const grant = admitResultReadTool({
					specTools: spec.tools, cfgTools: cfg.tools, excludeTools: cfg.excludeTools,
					canUseBus: deps.canUseBus ?? true,
				});
				if (!grant.ok) return beforeStart(referenceHandoffFailure(spec.agent, grant.error));
				const archive = deps.resultArchive?.();
				if (archive === undefined) return beforeStart(referenceHandoffFailure(spec.agent, "terminal result archive unavailable for reference handoff"));
				const scoped = makeScopedResultReader(archive, spec.resultRefs);
				const { missing } = scoped.preflight();
				if (missing.length > 0) return beforeStart(referenceHandoffFailure(spec.agent, `archived results unavailable: ${missing.join(", ")}`));
				if (deps.broker === undefined) return beforeStart(referenceHandoffFailure(spec.agent, "cross-process broker reader unavailable for reference handoff"));
				resultReader = scoped;
				admittedTools = grant.tools;
			}

			// Resolved (and pinned) up front: the SAME def both instructs the member and
			// validates its output — an instruction/validation drift is impossible. A named
			// contract that cannot be resolved is a hard configuration error: running the leg
			// without its requested guard would silently turn a constrained call into prose.
			const requestedContract = spec.outputContract?.trim();
			let contractDef: ContractDef | undefined;
			try { contractDef = requestedContract ? pinnedDef(requestedContract) : undefined; }
			catch (error) { return beforeStart({ agent: spec.agent, output: "", usage: emptyUsage(), ok: false, failureKind: "contract", error: `[${spec.agent}] ${error instanceof Error ? error.message : String(error)}` }); }
			if (requestedContract && !contractDef) return beforeStart(unknownContractFailure(spec.agent, requestedContract, deps.listContracts?.() ?? []));
			let encodedSkills: string | undefined;
			try { if (spec.skills && spec.skills.length > 0) encodedSkills = encodeSelectedSkills(spec.skills); }
			catch (error) { return beforeStart({ agent: spec.agent, output: "", usage: emptyUsage(), ok: false, failureKind: "contract", error: `[${spec.agent}] ${error instanceof Error ? error.message : String(error)}` }); }
			const task = contractDef ? `${spec.task}\n\n${contractInstructions(contractDef)}` : spec.task;
			const childSpec: ChildRunSpec = { task };
			if (spec.session) childSpec.session = spec.session;
			if (spec.session) childSpec.sessionExtensionPath = fileURLToPath(new URL("./session-contract.ts", import.meta.url));
			if (encodedSkills) childSpec.extensionPath = fileURLToPath(new URL("./skills-extension.ts", import.meta.url));
			const model = spec.model ?? deps.modelFor?.(spec.agent, spec.role) ?? cfg.model;
			if (model) childSpec.model = model;
			if (thinkingRequested !== undefined) childSpec.thinking = thinkingRequested;
			if (admittedTools !== undefined) childSpec.tools = admittedTools;
			if (cfg.excludeTools && cfg.excludeTools.length > 0) childSpec.excludeTools = cfg.excludeTools;
			// The optional worker spine leads; the agent prompt, assigned identity and on-the-fly
			// role follow; stable evidence guidance is last so saved agent prose cannot override it.
			// These all go out as `--append-system-prompt`, so the leg keeps Pi's full base prompt.
			const layer = cfg.spine === false ? undefined : deps.spine?.trim();
			const evidence = shouldAppendEvidenceGuidance(cfg) ? EVIDENCE_GUIDANCE : undefined;
			const personaPrompt = [layer, cfg.systemPrompt?.trim(), assignedIdentityPrompt(spec.name), spec.role?.trim(), evidence].filter(Boolean).join("\n\n");
			if (personaPrompt) childSpec.systemPrompt = personaPrompt;
			if (deps.cwd) childSpec.cwd = deps.cwd;

			const childOptions: ChildEngineOptions = { ...deps.childOptions };
			const childEnv = { ...childOptions.env };
			delete childEnv.PI_PERSONA_CODE_OUTLINE;
			delete childEnv[SELECTED_SKILLS_ENV];
			delete childEnv[SESSION_CONTRACT_ENV];
			if (spec.session) childEnv[SESSION_CONTRACT_ENV] = spec.session.resume ? "resume" : "fresh";
			if (encodedSkills) childEnv[SELECTED_SKILLS_ENV] = encodedSkills;
			childOptions.env = childEnv;
			const outlineExcluded = cfg.excludeTools?.some((pattern) => pattern === "code_outline" || (pattern.endsWith("*") && "code_outline".startsWith(pattern.slice(0, -1))));
			if (admittedTools?.includes("code_outline") && !outlineExcluded) {
				childOptions.env = { ...childOptions.env, PI_PERSONA_CODE_OUTLINE: "1" };
			}
			if (memoryPersona !== undefined || childOptions.env?.[MEMORY_PERSONA_ENV] !== undefined) {
				const env = { ...childOptions.env };
				delete env[MEMORY_PERSONA_ENV];
				if (memoryPersona !== undefined) env[MEMORY_PERSONA_ENV] = JSON.stringify({ version: 1, persona: memoryPersona });
				childOptions.env = env;
			}
			// NP2: a per-leg timeoutMs override raises (or shortens) just THIS leg's idle-timeout
			// ceiling without touching the shared default other legs of the same run still see.
			// Junk (non-finite/≤0) is ignored — the engine's existing childOptions.timeoutMs stands.
			if (isPositiveFiniteMs(spec.timeoutMs)) childOptions.timeoutMs = spec.timeoutMs;
			if (onProgress) {
				childOptions.onProgress = (snap) =>
					onProgress({ output: snap.output, tokens: snap.tokens, ...(snap.usage ? { usage: snap.usage } : {}), ...(snap.activity ? { activity: snap.activity } : {}), ...(snap.toolEvent ? { toolEvent: snap.toolEvent } : {}), ...(snap.chat ? { chat: snap.chat } : {}) });
			}
			// The run aborts if EITHER the whole-run signal or this agent's own (UI stop) fires.
			const signal = combineSignals(deps.signal, callSignal);

			// Cross-process comm plane (spec B1-B7): absent broker ⇒ none of this runs, so
			// the spawn env + behaviour stay byte-identical to pre-broker pi-persona.
			// Present ⇒ mint a handle, (for a reference-handoff leg) AWAIT the strict reader
			// binding BEFORE registration, register the handle with the host BEFORE spawn, wire
			// the child's env, and give the caller a steer function.
			let handle: string | undefined;
			let preparedReader: PreparedResultReader | undefined;
			let child: Awaited<ReturnType<typeof runChildAgent>>;
			try {
				if (deps.broker) {
					const broker = deps.broker;
					handle = nextChildHandle(spec.agent);
					const wantsPeers = spec.peers === true && (deps.canUseBus ?? true);
					const busTools = (deps.canUseBus ?? true) ? ["contact_supervisor", ...(wantsPeers ? ["contact_peer"] : [])] : [];
					const mergedTools = mergeSessionToolAllowlist(admittedTools, busTools);
					if (mergedTools !== undefined) childSpec.tools = mergedTools;
					const label = spec.name?.trim()
						? sanitizeDisplayLabel(spec.name, handle)
						: spec.role ? `${handle} (${roleHint(spec.role)})` : handle;
					if (resultReader !== undefined) {
						try {
							preparedReader = await broker.prepareResultReader(handle, resultReader, signal);
						} catch (error) {
							return beforeStart(referenceHandoffFailure(spec.agent, `broker result reader preparation failed: ${error instanceof Error ? error.message : String(error)}`));
						}
						childOptions.env = {
							...childOptions.env,
							// Private spawn credential for the child's bridge (bridge.ts installs read_result
							// only when this is set); scrubbed from the inherited env inside child.ts.
							PI_PERSONA_RESULT_READER_TOKEN: preparedReader.token,
						};
					}
					const busToken = broker.register({ handle, label, group: peerGroup, ...(wantsPeers ? { peers: true } : {}) });
					childOptions.env = {
						...childOptions.env,
						PI_PERSONA_BUS: broker.endpoint,
						PI_PERSONA_HANDLE: handle,
						PI_PERSONA_BUS_TOKEN: busToken,
						PI_PERSONA_BUS_TOOLS: (deps.canUseBus ?? true) ? "on" : "off",
						...(wantsPeers ? { PI_PERSONA_PEERS: "1" } : {}),
						...(deps.allowBlocking ? { PI_PERSONA_ALLOW_BLOCKING: "1" } : {}),
					};
					// The parent-side watchdogs must not kill a leg that is genuinely waiting on the
					// supervisor's answer (R9, inproc parity) — ask the bus, don't guess from a static flag.
					childOptions.isBlocked = () => broker.hasPendingAskFrom(handle!);
					const h = handle;
					const steer: SteerFn = Object.assign((text: string) => broker.steerFrame(h, text), {
						isWaitingForSupervisor: () => broker.hasPendingAskFrom(h),
					});
					onSteerable?.(steer);
				}

				child = await runChildAgent(childSpec, signal, childOptions);
			} finally {
				// Revoke the reader grant and unregister on EVERY settle path (success, failure, or
				// an unexpected throw) — a leaked grant would outlive its leg; a leaked handle would
				// otherwise linger in the host's registries forever.
				try { preparedReader?.revoke(); }
				finally { if (deps.broker && handle) deps.broker.unregister(handle); }
			}

			const result: AgentResult = { agent: spec.agent, output: child.output, usage: child.usage, ok: child.ok };
			if (thinkingRequested !== undefined) result.thinkingRequested = thinkingRequested;
			if (child.thinkingEffective !== undefined) result.thinkingEffective = child.thinkingEffective;
			// The opaque provider/id the child ran on — for the UI and
			// as the seed of the provider-fallback chain on a provider failure. The child's
			// STREAM-REPORTED model wins over the requested spec: a resolved alias or a
			// provider-side redirect must seed the fallback chain with what actually ran. Pi's native
			// assistant message reports a bare model id: retain the pinned provider ONLY when that
			// id exactly matches, never attach it to a different observed model or qualified route.
			const requestedModel = childSpec.model ?? spec.model ?? cfg.model;
			const observedModel = child.model?.trim() || undefined;
			const modelUsed = observedModel && !observedModel.includes("/") && requestedModel?.includes("/")
				&& requestedModel.slice(requestedModel.indexOf("/") + 1) === observedModel
				? requestedModel : observedModel ?? requestedModel;
			if (modelUsed) result.modelUsed = modelUsed;
			// Diagnostic tag: agent · model ref · dynamic overrides. Same shape as inproc engine,
			// so failed follow-ups always say WHICH agent+model died and WHY.
			const overrides: string[] = [];
			if (spec.model) overrides.push("model");
			if (spec.skills && spec.skills.length > 0) overrides.push("skills");
			if (spec.tools !== undefined) overrides.push("tools");
			const dyn = overrides.length > 0 ? ` +dyn(${overrides.join(",")})` : "";
			const modelRef = childSpec.model ?? "(no model)";
			const tag = `[${spec.agent} · ${modelRef}${dyn}]`;
			const selectedFailure = encodedSkills && !child.ok
				? child.stderr.split(/\r?\n/).find((line) => line.startsWith(SELECTED_SKILLS_ERROR_MARKER))?.slice(SELECTED_SKILLS_ERROR_MARKER.length)
				: undefined;
			const sessionContractLines = spec.session && !child.ok ? child.stderr.split(/\r?\n/) : [];
			const rejectedAtStart = spec.session?.resume
				? sessionContractLines.find((line) => line.startsWith(SESSION_CONTRACT_START_REJECTION_MARKER))?.slice(SESSION_CONTRACT_START_REJECTION_MARKER.length)
				: undefined;
			const sessionContractFailure = rejectedAtStart ?? sessionContractLines.find((line) => line.startsWith(SESSION_CONTRACT_ERROR_MARKER))?.slice(SESSION_CONTRACT_ERROR_MARKER.length);
			if ((selectedFailure || sessionContractFailure) && !child.timedOut && !child.aborted) result.error = `${tag} ${selectedFailure ?? sessionContractFailure}`;
			else if (child.errorMessage) result.error = `${tag} ${child.errorMessage}`;
			else if (!child.ok) result.error = `${tag} ${child.stderr.trim() || `agent failed (exit ${child.exitCode})`}`;
			const hostModuleHint = !child.ok ? piHostModuleHint(`${child.errorMessage ?? ""}\n${child.stderr}`) : undefined;
			if (hostModuleHint && result.error) result.error += ` — ${hostModuleHint}`;
			// MCP-leg diagnosis: an `mcp: true` leg is routed here (the child engine) precisely so
			// `pi-mcp-adapter` initializes in a fresh headless `pi -p`. When such a leg fails without
			// completing a single turn, the near-certain cause is the MCP adapter hanging in init —
			// most often a server that needs INTERACTIVE OAuth, which a headless child can't perform.
			// Keyed on turns===0 (never really started), not empty output, so an early tool/log line
			// can't mask it. Name the cause + the fix so the operator never has to guess (a real prod
			// report: a dead `mcp: true` async delegation with an opaque timeout).
			if (!child.ok && !selectedFailure && !sessionContractFailure && !hostModuleHint && !child.modelConfigUnavailable && !child.aborted && spec.mcp === true && child.usage.turns === 0) {
				result.error =
					`${result.error ?? `${tag} agent failed`} — mcp:true leg never completed a turn: the MCP adapter likely hung initializing in the headless child ` +
					`(a server needing interactive OAuth can't authenticate without a UI). Fix: authenticate the MCP server once in a normal \`pi\` session (\`/mcp auth\`) so its token is cached — the headless child reuses it; ` +
					`or drop mcp:true if this leg doesn't need MCP tools. Tune the wait with PI_PERSONA_AGENT_STARTUP_MS (0 disables).`;
			}

			// Classify the failure so the fallback decorator reroutes ONLY provider errors
			// (a stream `error`), never an abort/timeout/spawn-miss/agent failure. A child that
			// dies BEFORE the stream starts (the provider rejected the request and `pi` exited
			// non-zero) has no stop reason at all — the evidence sits in stderr/error text, so
			// classify it by content or the fallback silently never reroutes pre-stream deaths.
			if (!child.ok)
				result.failureKind = child.timedOut
					? "timeout"
					: child.aborted
						? "abort"
						: selectedFailure || sessionContractFailure
							? "contract"
						: hostModuleHint
							? "agent"
							: child.stopReason === "error" || looksLikeProviderError(`${child.errorMessage ?? ""}\n${child.stderr}`)
								? "provider"
								: "agent";

			if (contractDef) {
				// Shared parse+validate (unwraps ```json fences / prose first) — a member's
				// fenced output must not void its structured result.
				const v = parseAndValidate(child.output, contractDef);
				if (v.value) result.structured = v.value;
				if (!v.ok) {
					result.ok = false;
					// Only NAME the contract miss when nothing else already killed the run: a
					// timeout/abort/provider error is the cause of death, and "not valid JSON"
					// over an empty output would send the operator after the wrong problem.
					if (v.error && result.error === undefined) result.error = v.error;
					if (result.failureKind === undefined) result.failureKind = "contract";
				}
			}

			result.sessionQuiescent = child.quiescent;
			if (spec.session) {
				result.sessionSaved = false;
				if (rejectedAtStart && result.failureKind === "contract") result.resumeRejectedAtStart = true;
				if (result.ok && child.quiescent) {
					try { await validateWorkerSession({ ...spec.session, resume: true }, deps.cwd ?? process.cwd()); result.sessionSaved = true; }
					catch { /* The result remains valid, but the transcript is not resumable. */ }
				}
			}
			return result;
		},
	};
}
