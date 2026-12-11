/**
 * What pi-persona says in the supervisor's prompt sections, assembled from the live session. The pure
 * half, core/supervisor-prompt.ts, orders the sections and writes them into Pi's prompt options.
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { buildExocomBrief, PERSONA_SKILL_ORIENTATION, RUNTIME_CONTEXT_GUIDANCE } from "../core/brief.ts";
import { canCallTool, type EffectiveCapabilities } from "../core/capabilities.ts";
import { EVIDENCE_GUIDANCE } from "../core/evidence.ts";
import { personaPrompt, type SupervisorPrompt } from "../core/supervisor-prompt.ts";
import { buildSessionAnchor } from "../core/time.ts";
import type { ExocomInstall } from "../exocom/install.ts";
import type { DisplayPeer } from "../exocom/plane.ts";
import type { Persona } from "../persona/persona.ts";

export type DelegationPromptSections = Pick<SupervisorPrompt["sections"], "persona_delegation" | "persona_model_candidates">;

export interface SupervisorPromptSource {
	persona: Persona | undefined;
	capabilities: EffectiveCapabilities | undefined;
	/** A tool the model can call right now: active in the host and allowed by the persona. */
	toolAllowed(name: string): boolean;
	hasDelegateTarget(): boolean;
	delegationSections(ctx: ExtensionContext): DelegationPromptSections;
	exocom: Pick<ExocomInstall, "plane" | "ledgerFile" | "pendingAskPrompt" | "scope" | "namedByModel">;
}

/** pi-persona's share of a run's system prompt. Each part changes only when its source does (persona,
 *  grants, roster, peers, the coarse session clock), so an idle rerun repeats it and Pi sends no patch. */
export function buildSupervisorPrompt(source: SupervisorPromptSource, ctx: ExtensionContext, now: number): SupervisorPrompt {
	const { opening, persona } = personaPrompt(source.persona);
	// Stable system-level interpretation of runtime metadata. Never append an acknowledgement
	// request to the conversation: that would recreate the old identity pseudo-turn loop.
	const runtime = [RUNTIME_CONTEXT_GUIDANCE, EVIDENCE_GUIDANCE];
	// Standing rather than per turn type: toggled between user and custom runs, it would patch the
	// prompt on every background completion. Its text already scopes itself to user requests.
	if (source.persona) runtime.push(PERSONA_SKILL_ORIENTATION);
	const wakes = wakeGuidance(source, ctx);
	if (wakes) runtime.push(wakes);
	return {
		opening,
		sections: {
			persona,
			persona_runtime: runtime.join("\n\n"),
			// The session time anchor (core/time.ts), unconditional: a supervisor that has worked for
			// hours needs it whether or not agents or peers exist. A prompt section survives compaction,
			// where the same fact in the conversation would be summarized away. Its start comes from the
			// session HEADER, so after /resume it is still the ORIGINAL start. The elapsed reading stays
			// coarse so the section rarely changes; the precise clock is the per-run hidden message, and
			// `timer now` refreshes it within a long tool loop.
			persona_clock: buildSessionAnchor(ctx.sessionManager.getHeader(), now),
			...(source.toolAllowed("delegate") ? source.delegationSections(ctx) : {}),
			...exocomSections(source, ctx),
		},
	};
}

function wakeGuidance(source: SupervisorPromptSource, ctx: ExtensionContext): string | undefined {
	const allowed = source.toolAllowed;
	const wakes: string[] = [];
	if (allowed("timer")) wakes.push("timer now reads the current clock; timer arm schedules a fixed-time wake (absolute times require a timezone).");
	if (allowed("script") && allowed("bash")) wakes.push("script runs a job in the background and wakes you when it exits.");
	if (allowed("monitor") && allowed("bash")) wakes.push("monitor watches an event-producing program and reports file/log/system changes as stdout lines; a job's completion is `script`. Filter changes in the producer; set a useful deadline and event count, and cancel the watch when its purpose ends.");
	if (!wakes.length) return undefined;
	// Headless `pi -p` exits when the turn settles, so "end your turn" would drop the wake.
	const tail = ctx.hasUI
		? "Continue independent work while waiting; end your turn when only the event remains. These wakes require this Pi session to stay open."
		: "Headless: a wake is delivered only if it fires before your turn settles; do not end the turn to wait for one.";
	return `[Session wakes] ${wakes.join(" ")} ${tail} Avoid duplicate watches.`;
}

/** Exocom peer awareness, regenerated from the live registry every run so it cannot desync. Empty
 *  unless exocom is on AND the bus is allowed (`exocom.plane` is set only then). */
function exocomSections(
	source: SupervisorPromptSource,
	ctx: ExtensionContext,
): Pick<SupervisorPrompt["sections"], "persona_exocom" | "persona_exocom_pending"> {
	const { exocom, capabilities } = source;
	if (!exocom.plane) return {};
	let peers: DisplayPeer[] = [];
	let pending: string | undefined;
	try {
		peers = exocom.plane.listPeers();
	} catch {
		// Peer awareness is opportunistic. A transient registry I/O failure must not abort
		// Pi's turn or prevent the rest of the system prompt from reaching the model.
	}
	if (exocom.ledgerFile) {
		try {
			pending = exocom.pendingAskPrompt(ctx);
		} catch (error) {
			pending = `[pi-persona] Exocom ledger unavailable. Treat work ownership and pending asks as unresolved; do not mutate or delegate until storage recovers. (${error instanceof Error ? error.message : String(error)})`;
		}
	}
	const callable = (tool: string): boolean => !capabilities || canCallTool(capabilities, tool);
	const scope = exocom.scope;
	const brief = buildExocomBrief(peers.map((p) => {
		const workspaceId = p.workspace_id ?? scope?.scopeWorkspaceId;
		const workspaceCode = p.workspace_code ?? (scope && workspaceId === scope.scopeWorkspaceId ? scope.scopeCode : undefined);
		const workspaceLabel = p.workspace_label
			?? (scope && workspaceId === scope.homeWorkspaceId ? scope.homeWorkspaceLabel : undefined);
		return {
			name: p.displayName,
			persona: p.persona,
			...(workspaceCode && workspaceLabel ? {
				workspaceCode,
				workspaceLabel,
				sameWorkspace: workspaceId === scope?.homeWorkspaceId,
			} : {}),
		};
	}), {
		canDelegate: source.hasDelegateTarget(),
		...(source.persona?.delegation?.preferDirect ? { preferDirect: true } : {}),
		tools: {
			name: callable("exocom_name"),
			list: callable("exocom_list"),
			send: callable("exocom_send"),
			claim: scope?.joined !== true && callable("exocom_claim"),
			ask: callable("exocom_ask"),
			answer: callable("exocom_answer"),
			wait: callable("exocom_wait"),
			release: callable("exocom_release"),
			progress: callable("exocom_progress"),
			status: callable("exocom_status"),
			task: callable("exocom_task"),
			publish: callable("exocom_publish"),
			profile: callable("exocom_profile"),
		},
		// Exocom has no UI gate, so a headless (`pi -p`) run has live peers and no way to ask
		// anyone anything. `hasUI` is pi's dialog capability, not a headcount (see the field's
		// doc) — but the clause it gates is an ask, and an ask needs a channel, not a person.
		canAskHuman: ctx.hasUI === true,
		namedByModel: exocom.namedByModel,
		// Naming changes display metadata only. Pending work still gates every work action.
		canNameNow: source.toolAllowed("exocom_name"),
		...(scope ? {
			joined: scope.joined,
			scopeCode: scope.scopeCode,
			homeWorkspaceLabel: scope.homeWorkspaceLabel,
			homeWorkspaceCode: scope.homeWorkspaceCode,
		} : {}),
	});
	return { persona_exocom: brief, persona_exocom_pending: pending };
}
