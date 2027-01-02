/** `council` tool — deliberate, vote, ruling. */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { fenceUntrusted } from "../core/fence.ts";
import { resultObservations, resultReceiptHint } from "../results/retrieval.ts";
import { failureDetails, isInline } from "./shared.ts";
import { knownParams, minimumPanelSize, strategyCatalog, usedSeats, validateRequiredParams } from "../orchestration/strategy.ts";
import { isValidDefectRoundCount } from "../orchestration/strategies/critic-loop.ts";
import { parseAuxActor } from "../orchestration/params.ts";
import { memberBaseLabel, parseRuntimeRosterMember, rosterSpec, type RosterMember } from "../orchestration/roster.ts";
import { formatCouncilResult, humanizeAggregateResult } from "../orchestration/render.ts";
import type { FailureKind } from "../orchestration/types.ts";
import type { AgentResult } from "../orchestration/types.ts";
import { resolveCouncilInvocation } from "../persona/persona.ts";
import type { OrchestrationGrammar, Persona } from "../persona/persona.ts";
import type { PersonaController } from "../persona/controller.ts";
import { Text } from "@earendil-works/pi-tui";
import { compactDiagnosticPreview, projectFailureReport } from "../ui/failure-report.ts";
import { renderPendingCall } from "../ui/pending-call.ts";
import { createReportBody } from "../ui/report-body.ts";
import { orchestrationLaunchLines, withOrchestrationRequest, type OrchestrationLaunchSnapshot } from "../ui/orchestration-launch.ts";
import { compactInlineText, compactVisibleText, sanitizeTerminalText, expandDetailHint, toastCause } from "../ui/presentation.ts";
import { toolUsageField } from "../ui/usage.ts";
import { emptyUsage } from "../engine/stream.ts";
import { launchReceipt, storageAdvisory, type BackgroundRuns, type TrackedRun } from "./background-run.ts";
import { admitFlowRuns, flowOf, flowRunResult } from "../flow/scope.ts";


export interface CouncilToolDeps {
	get lastCtx(): ExtensionContext | undefined;
	set lastCtx(value: ExtensionContext | undefined);
	controller: PersonaController;
	personas: Persona[];
	hasTargets(): boolean;
	councilRoster(): {
		agents: ReadonlySet<string>;
		teams: Record<string, string[]>;
		definitions: Record<string, RosterMember[]>;
		contracts: readonly string[];
	};
	launchSnapshot(ctx: ExtensionContext, orch: OrchestrationGrammar): OrchestrationLaunchSnapshot;
	runStrategyVisible(
		ctx: ExtensionContext,
		orch: OrchestrationGrammar,
		task: string,
		label: string,
		tracked?: TrackedRun,
	): Promise<AgentResult | undefined>;
	/** Launch/join: a council is one tracked run, like a delegate leg (see background-run.ts). */
	runs: BackgroundRuns;
	drainBusBlock(): string;
}

/** What the card names as the panel: the team, or the ad-hoc members themselves — an
 *  ephemeral call has no team name, so the resolver leaves `roster` empty for it. */
function panelLabel(value: { roster: string; members?: RosterMember[] | undefined }): string {
	if (!value.members || value.members.length === 0) return value.roster;
	return value.members.map((m) => memberBaseLabel(m)).join(", ");
}

/** The strategy and roster the call line shows: args only, neutral about omitted defaults. */
function councilCallParts(args: { strategy?: string; roster?: string; persona?: string; members?: unknown }): { strategy: string; roster: string } {
	const members = Array.isArray(args.members) ? args.members.flatMap((raw: unknown) => {
		const parsed = parseRuntimeRosterMember(raw);
		return parsed.ok ? [parsed.member] : [];
	}) : [];
	const strategy = args.strategy ?? "profile defaults";
	const roster = members.length ? panelLabel({ roster: "", members }) : args.roster ?? args.persona ?? "profile roster";
	return { strategy, roster };
}

// Discovery only. A selectable specialist is not proof that the implicit panel
// (including its auxiliary actors) is available. Never pick a replacement panel.
const DEFAULT_PANEL = "`question` alone runs the active persona's council.";
const INVALID_PROFILE = "Invalid council profile. Have it corrected or use another configured council persona.";
const NEED_OVERRIDE = "Default council settings unavailable. Override strategy or params for this call, or correct the profile.";
const NEED_PANEL = "Specify an eligible roster or members; the default panel is unavailable.";

function defaultPanelHint(d: CouncilToolDeps, roster: ReturnType<CouncilToolDeps["councilRoster"]>): string {
	const resolved = resolveCouncilInvocation(d.personas, d.controller.activePersona, {});
	// A malformed members block fails before roster overrides are applied.
	if (!resolved.ok) return INVALID_PROFILE;
	const { strategy, params, members, roster: name } = resolved.value;
	const schema = knownParams(strategy);
	let override = !schema || !!validateRequiredParams(strategy, params)
		|| (strategy === "critic-loop" && ((params.defects !== undefined && typeof params.defects !== "boolean")
			|| (params.defects === true && params.rounds !== undefined && !isValidDefectRoundCount(params.rounds))))
		|| (!!schema.contract && typeof params.contract === "string" && !!params.contract.trim()
			&& !roster.contracts.includes(params.contract.trim()));
	const panel = members ?? (Object.hasOwn(roster.definitions, name) ? roster.definitions[name] : undefined);
	let replacePanel = !panel || panel.length < minimumPanelSize(strategy)
		|| usedSeats(strategy, panel, params).some(member => !roster.agents.has(rosterSpec(member).agent));
	for (const [key, spec] of Object.entries(schema ?? {})) {
		if (spec.type !== "agent") continue;
		const actor = parseAuxActor(params[key], key);
		if (actor && (!actor.ok || !roster.agents.has(actor.spec.agent))) override = true;
		if (!actor && spec.rosterIndex !== undefined && !panel?.[spec.rosterIndex]
			&& typeof spec.default === "string" && spec.default && !roster.agents.has(spec.default)) replacePanel = true;
	}
	return [override && NEED_OVERRIDE, replacePanel && NEED_PANEL].filter(Boolean).join(" ") || DEFAULT_PANEL;
}

export function registerCouncilTool(pi: ExtensionAPI, d: CouncilToolDeps): void {
	// ── council tool (deliberate → vote → ruling; the executor then applies it) ───
	const CouncilParams = Type.Object({
		question: Type.String({ description: "Specific, self-contained decision or problem." }),
		persona: Type.Optional(
			Type.String({
				description:
					"Borrow only this installed persona's council settings; default: active persona.",
			}),
		),
		strategy: Type.Optional(
			Type.String({ description: 'Strategy override; defaults to profile or "magi".' }),
		),
		roster: Type.Optional(Type.String({ description: 'Team override. Switching methods defaults to that team; otherwise profile, orchestration, then "magi".' })),
		members: Type.Optional(
			Type.Array(Type.Unknown(), {
				description:
					'Overrides roster/profile for this call. Agent name or {agent, role?, model?, thinking?, skills?, tools?, isolation?, mcp?, timeoutMs?}. Repeated agents need distinct roles. Pi clamps effort; timeoutMs limits idle time.',
			}),
		),
		params: Type.Optional(
			Type.Record(Type.String(), Type.Unknown(), {
				description:
					'Override profile params, e.g. { "reflect": false } or { "rounds": 3 }.',
			}),
		),
	});
	// Keep the method catalog registry-driven in both loadouts. Only compare
	// routes when Pi actually offers both tools.
	const describe = (delegate: boolean, hint: string, teams?: Record<string, string[]>) => [
		"Coordinate specialists; results include votes and dissent where applicable.",
		"Use the method the user asks for, even on a small task.",
		delegate && "`delegate` tasks[] takes known items; `map` discovers them first.",
		"Evaluate the ruling; act only as authorized by the user. Reconvene for new decisions. Interactive background: id now, ONE follow-up with the ruling.",
		"End turn, never poll; headless sessions return the ruling inline.",
		hint,
		"Strategies (`*` = required; default teams apply only when switching methods, not when restating the profile method):",
	].filter(Boolean).join(" ") + "\n" + strategyCatalog(teams);
	pi.registerTool({
		name: "council",
		label: "Council",
		description: describe(true, DEFAULT_PANEL),
		prepareLoadout: ({ callable }) => {
			if (!d.hasTargets()) return { hiddenDeclarations: ["council"] };
			const delegate = callable.some(tool => tool.name === "delegate");
			const roster = d.councilRoster();
			const hint = defaultPanelHint(d, roster);
			return { descriptions: { council: describe(delegate, hint, roster.teams) } };
		},
		parameters: CouncilParams,
		async execute(id, params, signal, _onUpdate, ctx) {
			d.lastCtx = ctx;
			const resolved = resolveCouncilInvocation(d.personas, d.controller.activePersona, {
				persona: params.persona,
				strategy: params.strategy,
				roster: params.roster,
				members: params.members,
				params: params.params as Record<string, unknown> | undefined,
			});
			// A call that cannot run (no such persona, a missing or malformed required param) is refused HERE, as an
			// immediate tool error — before a run, a tree row or the model picker exists.
			const error = resolved.ok ? validateRequiredParams(resolved.value.strategy, resolved.value.params) : resolved.error;
			if (!resolved.ok || error) {
				return {
					content: [{ type: "text", text: `council failed: ${error}` }],
					details: failureDetails({ error: error ?? "", persona: params.persona }),
					isError: true,
				};
			}
			const { strategy, roster, members, params: mergedParams, persona } = resolved.value;
			const panel = panelLabel({ roster, members });
			let launch: OrchestrationLaunchSnapshot | undefined;
			try {
				// Fully persona-driven: a persona's `council:` block picks the strategy, roster,
				// and params — a new ensemble (more members, supermajority, multi-round) needs no
				// code, just a team + (optional) strategy file + a council block. Params override.
				// Per-call params override the selected council profile (e.g. reflect:false this once).
				// Lenient by design (I2: strategies are trusted project code) — an unknown param key
				// only warns, it never blocks or alters the run. A correct call is untouched.
				let paramNote = "";
				const schema = knownParams(strategy);
				if (schema) {
					const unknown = Object.keys(mergedParams).filter((k) => !(k in schema));
					if (unknown.length > 0) {
						const note = `council: ignoring unknown param(s) [${unknown.join(", ")}] for "${strategy}" — known: ${Object.keys(schema).join(", ") || "(none)"}`;
						if (process.env.PI_PERSONA_DEBUG) process.stderr.write(`[pi-persona] ${note}\n`);
						// The toast is bounded/sanitized for the operator; the model-facing paramNote below
						// keeps the raw note byte-identical (payloads are not presentation).
						ctx.ui.notify(toastCause(note), "warning");
						paramNote = `\n\n(${note})`;
					}
				}
				const orch: OrchestrationGrammar = { mode: "strategy", strategy, roster, params: mergedParams };
				// Ephemeral members ride the SAME grammar path as a named team (see
				// `resolveOrchestrationMembers`) — nothing about the profile is inherited.
				if (members) orch.members = members;
				try {
					const snapshot = d.launchSnapshot(ctx, orch);
					launch = withOrchestrationRequest(snapshot, { task: params.question });
				} catch {
					// A display lookup must not change launch admission; its failure is visible, not
					// replaced with guessed models or an apparently successful empty panel.
					launch = withOrchestrationRequest(undefined, { task: params.question });
				}
				// The same launch `delegate` uses: ONE tracked run. Interactive sessions get a receipt now and
				// the ruling as ONE completion follow-up (the idle-gated wake, fenced and bounded); headless
				// sessions join the run before returning, since nothing would deliver a follow-up there.
				const inline = isInline(ctx);
				const flow = flowOf(id); // a flow's script waits for the ruling
				// One run of the flow's budget; the council's own budget bounds its members, and its spend is charged when it settles.
				const overBudget = flow && admitFlowRuns(flow, 1);
				if (overBudget) return { content: [{ type: "text", text: overBudget }], details: failureDetails({ error: overBudget, strategy, roster: panel }), isError: true };
				// At least the root is archived. The number of SDK leg reports is strategy-dependent.
				const advisory = storageAdvisory(ctx, d.runs, 1);
				const runId = d.runs.launch({ kind: "council", label: `council ${strategy}`, task: params.question, inline, flow }, async (run) =>
					(await d.runStrategyVisible(ctx, orch, params.question, "council", run)) ??
					{ agent: strategy, output: "(the council returned no ruling)", usage: emptyUsage(), ok: false, error: "no ruling" });
				if (!inline && !flow) {
					const names = compactInlineText(`${strategy} · ${panel}`, { maxChars: 120 });
					return {
						content: [{ type: "text", text: `${launchReceipt("council", runId, names, "with the ruling")}${paramNote}${advisory.note}` }],
						details: { runId, strategy, roster: panel, persona, launch, ...advisory.details },
						isError: false,
					};
				}
				const { runs, usage } = await d.runs.settle([runId], signal, undefined, flow);
				const run = runs[0];
				const result = run?.result;
				if (!result) {
					const message = run?.error ?? run?.status ?? "the run record is gone";
					const receipt = run?.resultReceipt ? `\n\n${resultReceiptHint(run.resultReceipt)}` : "";
					return { content: [{ type: "text", text: `council failed: ${message}${receipt}${advisory.note}` }], details: failureDetails({ error: message, strategy, roster: panel, ...(launch ? { launch } : {}), ...advisory.details }), isError: true };
				}
				const s = (result.structured ?? {}) as {
					headline?: string;
					status?: string;
					tally?: Record<string, number>;
					usedFallback?: boolean;
					count?: number;
					items?: unknown;
				};
				// Status is metadata, not the ruling. Let the renderer use the first body line.
				const headline = s.headline ?? (typeof s.count === "number" ? `${s.count} member results` : "");
				const defects = result.criticReview?.checks ? resultObservations(result).join("\n") : "";
				const reason = defects && result.output && result.error ? `\n${fenceUntrusted(result.error)}` : "";
				const details = {
					launch,
					ok: result.ok,
					...(defects ? { criticReview: result.criticReview } : {}),
					headline,
					status: s.status,
					tally: s.tally,
					usedFallback: s.usedFallback,
					items: s.items,
					body: defects ? `${result.output}\n\n${defects}` : humanizeAggregateResult(result) ?? result.output,
					strategy,
					roster: panel,
					persona,
					...(result.error ? { error: result.error } : {}),
					...(result.failureKind ? { failureKind: result.failureKind } : {}),
					...(run?.resultReceipt ? { resultReceipt: { ...run.resultReceipt } } : {}),
					...(flow && run ? { flowResults: [flowRunResult(run)] } : {}),
					...advisory.details,
				};
				return {
					// The ruling is sub-agent (council member) text — fence it like every other
					// path that hands sub-agent output to the supervisor.
					// A run stopped before it convened has no ruling, only its cause: show that, not an empty fence.
					content: [{ type: "text", text: `${fenceUntrusted(result.output || result.error || "")}${defects ? `\n\n${defects}${reason}` : ""}${run?.resultReceipt ? `\n\n${resultReceiptHint(run.resultReceipt)}` : ""}${paramNote}${advisory.note}${flow ? "" : d.drainBusBlock()}` }],
					details: result.ok ? details : failureDetails(details),
					isError: !result.ok,
					...toolUsageField(usage),
				};
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				return { content: [{ type: "text", text: `council failed: ${message}` }], details: failureDetails({ error: message, strategy, roster: panel, ...(launch ? { launch } : {}) }), isError: true };
			}
		},
		renderCall(args, theme, context) {
			const pending = renderPendingCall("council", theme, context);
			if (pending) return pending;
			// Native Pi draws the call before its saved result. Keep this title args-only and
			// neutral about omitted defaults; the receipt below carries the resolved snapshot.
			const { strategy, roster } = councilCallParts(args);
			return new Text(theme.fg("toolTitle", theme.bold(formatCouncilCallLabel(strategy, roster))), 0, 0);
		},
		renderResult(result, { expanded }, theme, context) {
			const d = (result.details ?? {}) as {
				ok?: boolean;
				headline?: string;
				status?: string;
				tally?: Record<string, number>;
				usedFallback?: boolean;
				body?: string;
				strategy?: string;
				roster?: string;
				error?: string;
				failureKind?: FailureKind;
				runId?: string;
				launch?: OrchestrationLaunchSnapshot;
			};
			const first = result.content[0];
			const failed = (context?.isError ?? result.isError) || d.ok === false || !!d.error;
			if (d.runId) {
				// Interactive launch receipt: the ruling arrives later as the completion follow-up. The
				// call line already names the tool and whatever strategy/roster the args gave; repeat
				// only the resolved parts it could not show (omitted defaults, or no saved args at all).
				const call = context?.args ? councilCallParts(context.args) : undefined;
				const same = (resolved: string | undefined, shown: readonly string[]) =>
					resolved !== undefined && shown.some((value) => compactInlineText(value, { maxChars: 80 }) === compactInlineText(resolved, { maxChars: 80 }));
				const strategy = call && same(d.strategy, [call.strategy]) ? undefined : d.strategy ?? "?";
				const roster = call && same(d.roster, [call.roster]) ? undefined : d.roster ?? "?";
				// Like the call label, a roster named after its strategy is said once.
				const facts = [strategy, roster === strategy ? undefined : roster].filter((part): part is string => part !== undefined);
				const launched = failed ? theme.fg("error", theme.bold("failed"))
					: `${theme.fg("toolTitle", theme.bold("launched "))}${theme.fg("accent", compactInlineText([d.runId, ...facts].join(" · "), { maxChars: 120 }))}`;
				const metadata = orchestrationLaunchLines(d.launch, expanded, context).join("\n");
				return new Text([launched, theme.fg("dim", metadata), expanded && first?.type === "text" ? theme.fg("toolOutput", sanitizeTerminalText(first.text)) : ""].filter(Boolean).join("\n"), 0, 0);
			}
			const body = sanitizeTerminalText(d.body || (first && first.type === "text" ? first.text : ""));
			const metadata = d.launch ? `\n\nLaunch request (Pi may clamp effort):\n${orchestrationLaunchLines(d.launch, expanded, context).join("\n")}` : "";
			if (failed) {
				const report = projectFailureReport(body, d.error, "council");
				const cause = compactInlineText([d.failureKind, report.cause].filter((part): part is string => !!part).join(" · "), { maxChars: 160 });
				// The call line above already says "council"; the heading carries only the outcome.
				const title = () => theme.fg("error", theme.bold(`failed${cause ? ` · ${cause}` : ""}`));
				if (expanded) {
					// Only a completed council retains a ruling body; preflight/host errors are literal.
					if (typeof d.body === "string") return createReportBody(report.fullBody || "(no ruling)", theme, { header: title, footer: metadata }, context?.lastComponent);
					return new Text(`${title()}\n${theme.fg("toolOutput", report.fullBody || "(no ruling)")}${theme.fg("dim", metadata)}`, 0, 0);
				}
				const renderPreview = d.error || typeof d.body === "string" ? compactVisibleText : compactDiagnosticPreview;
				const preview = renderPreview(report.compactBody, { maxLines: 3, maxLineChars: 100 });
				const hint = preview.truncated || report.hiddenDiagnostic ? `\n${theme.fg("dim", expandDetailHint(context))}` : "";
				return new Text(`${title()}${report.compactBody ? `\n${theme.fg("toolOutput", preview.text)}` : ""}${hint}${theme.fg("dim", metadata)}`, 0, 0);
			}
			const text = formatCouncilResult(
				{ headline: d.headline, status: d.status, tally: d.tally, usedFallback: d.usedFallback, body },
				expanded,
				expandDetailHint(context),
			);
			return expanded ? createReportBody(text, theme, { footer: metadata }, context?.lastComponent) : new Text(`${theme.fg("accent", text)}${theme.fg("dim", metadata)}`, 0, 0);
		},
	});
}

export function formatCouncilCallLabel(strategy: string, roster: string): string {
	const safeStrategy = compactInlineText(strategy, { maxChars: 80 }) || "?";
	const safeRoster = compactInlineText(roster, { maxChars: 80 }) || "?";
	return `council ${safeStrategy}${strategy === roster ? "" : ` · ${safeRoster}`}`;
}
