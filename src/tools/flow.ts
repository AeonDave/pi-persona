/** `flow` tool — run a *.flow.json DAG. */
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { expandDetailHint, failureDetails, isInline } from "../extension/shared.ts";
import { fenceUntrusted } from "../core/fence.ts";
import { resultReceiptHint } from "../results/retrieval.ts";
import { flowDisposition, type FlowOutcome } from "../orchestration/flow-run.ts";
import type { FlowSpec } from "../orchestration/flow.ts";
import { compactInlineText, compactVisibleText, sanitizeTerminalText } from "../ui/presentation.ts";
import { toolUsageField } from "../ui/usage.ts";
import { sumUsage } from "../orchestration/reducers.ts";
import { Text } from "@earendil-works/pi-tui";
import { compactDiagnosticPreview, projectFailureReport } from "../ui/failure-report.ts";
import { renderPendingCall } from "../ui/pending-call.ts";
import { createReportBody } from "../ui/report-body.ts";
import { orchestrationLaunchLines, withOrchestrationRequest, type OrchestrationLaunchSnapshot } from "../ui/orchestration-launch.ts";
import type { AgentResult, FailureKind } from "../orchestration/types.ts";
import { launchReceipt, type BackgroundRuns, type TrackedRun } from "./background-run.ts";

export interface FlowToolDeps {
	get lastCtx(): ExtensionContext | undefined;
	set lastCtx(value: ExtensionContext | undefined);
	loadFlow(cwd: string, name: string): { ok: true; flow: FlowSpec } | { ok: false; error: string } | undefined;
	listFlows(cwd: string): string[];
	launchSnapshot(ctx: ExtensionContext, spec: FlowSpec): OrchestrationLaunchSnapshot;
	runFlowVisible(ctx: ExtensionContext, spec: FlowSpec, task: string, tracked?: TrackedRun): Promise<FlowOutcome>;
	/** Launch/join: a flow is one tracked run, like a delegate leg (see background-run.ts). */
	runs: BackgroundRuns;
}

/** A finished flow as the tracker sees it. A checkpoint the operator declined is a STOP (the run settles
 *  "stopped", never "failed"); a cancelled run is an abort; anything else that is not ok is a failure. */
function flowResult(name: string, outcome: FlowOutcome): AgentResult {
	const base: AgentResult = {
		agent: `flow ${name}`,
		output: outcome.output || "(flow produced no output)",
		usage: sumUsage(Object.values(outcome.results).map((r) => r.usage)),
		ok: outcome.ok,
	};
	const disposition = flowDisposition(outcome);
	if (disposition === "done") return base;
	if (disposition === "stopped") {
		const reason = outcome.approvedPlan ? `approved plan saved; open with /plans ${outcome.approvedPlan.planId}` : "not approved";
		return { ...base, error: `stopped at checkpoint "${outcome.stoppedAtGate}": ${reason}`, failureKind: "abort" };
	}
	return { ...base, error: outcome.error ?? "flow failed", failureKind: outcome.cancelled ? "abort" : (outcome.failureKind ?? "agent") };
}

/** The runtime-owned cause of a failed flow, for the model: a sink that did succeed leaves a
 *  successful-looking fenced body, so the failed phase must be said OUTSIDE it. The error is
 *  child-derived text, so it is sanitized to one bounded line and quoted as data. */
function flowFailureLine(outcome: FlowOutcome): string {
	const phase = outcome.failedPhase ? ` at phase ${JSON.stringify(compactInlineText(outcome.failedPhase, { maxChars: 64 }))}` : "";
	const kind = ` (${outcome.cancelled ? "abort" : (outcome.failureKind ?? "agent")})`;
	return `Flow failed${phase}${kind}: ${JSON.stringify(compactInlineText(outcome.error ?? "flow failed", { maxChars: 200 }))}`;
}

export function registerFlowTool(pi: ExtensionAPI, d: FlowToolDeps): void {
	// ── flow tool (run a *.flow.json DAG over strategies; the supervisor self-launches) ──
	const FlowToolParams = Type.Object({
		name: Type.String({ description: "The flow to run — a *.flow.json by name (installed flows are listed in your sub-agents brief; the user can run /flow to list them)" }),
		task: Type.String({ description: "The objective to run the flow on" }),
	});
	pi.registerTool({
		name: "flow",
		label: "Flow",
		description: [
			"Run a named flow — a declarative DAG over strategies (`*.flow.json`): phases each run a",
			"strategy over a roster, wired by `needs`, fanning out where independent and threading each",
			"phase's output into its dependents. Journaled: re-running the identical task resumes finished phases. Reach for it",
			"when a task has a fixed multi-stage shape (e.g. gather → critique → decide) you want run",
			"deterministically, end to end, rather than deciding each step yourself. Interactive sessions run it in",
			"the BACKGROUND: you get a run id at once and ONE follow-up when it ends (a checkpoint waits for the",
			"operator, not for you), so end your turn and never poll it; headless sessions block and return inline.",
		].join(" "),
		parameters: FlowToolParams,
		async execute(_id, params, signal, _onUpdate, ctx) {
			d.lastCtx = ctx;
			const parsed = d.loadFlow(ctx.cwd, params.name);
			if (!parsed) {
				const installed = d.listFlows(ctx.cwd);
				const hint = installed.length > 0 ? `Installed flows: ${installed.join(", ")}.` : "No flows are installed — add a *.flow.json under .pi/flows/.";
				return {
					content: [{ type: "text", text: `no flow named "${params.name}". ${hint}` }],
					details: failureDetails({ ok: false, error: `no flow named "${params.name}"` }),
					isError: true,
				};
			}
			if (!parsed.ok) {
				return {
					content: [{ type: "text", text: `flow "${params.name}" is invalid: ${parsed.error}` }],
					details: failureDetails({ ok: false, failureKind: "contract", error: parsed.error }),
					isError: true,
				};
			}
			let launch: OrchestrationLaunchSnapshot | undefined;
			try {
				try {
					const snapshot = d.launchSnapshot(ctx, parsed.flow);
					launch = withOrchestrationRequest(snapshot, { task: params.task });
				} catch {
					// This is presentation metadata only; a settings/model lookup must not block the flow.
					launch = withOrchestrationRequest(undefined, { task: params.task });
				}
				// The same launch `delegate` uses: ONE tracked run. Interactive sessions get a receipt now and
				// the outcome as ONE completion follow-up; a checkpoint is the OPERATOR's modal and never wakes
				// the model. Headless sessions join the run before returning (and reject every checkpoint).
				const inline = isInline(ctx);
				const ran: { outcome?: FlowOutcome } = {}; // the run's full outcome, which the tracker's AgentResult cannot carry
				const id = d.runs.launch({ kind: "flow", label: `flow ${parsed.flow.name}`, task: params.task, inline }, async (run) => {
					const finished = await d.runFlowVisible(ctx, parsed.flow, params.task, run);
					ran.outcome = finished;
					return flowResult(parsed.flow.name, finished);
				});
				if (!inline) {
					const name = compactInlineText(parsed.flow.name, { maxChars: 64 });
					return {
						content: [{ type: "text", text: launchReceipt("flow", id, name, "when it ends; a checkpoint waits for the operator, not for you") }],
						details: { runId: id, flow: name, launch },
						isError: false,
					};
				}
				const { runs, usage } = await d.runs.settle([id], signal);
				const run = runs[0];
				const outcome = ran.outcome;
				if (!outcome) {
					const message = run?.error ?? run?.result?.error ?? run?.status ?? "the run record is gone";
					return { content: [{ type: "text", text: `flow failed: ${message}` }], details: failureDetails({ ok: false, error: message, launch }), isError: true };
				}
				const details = {
					launch,
					ok: outcome.ok,
					failedPhase: outcome.failedPhase,
					failureKind: outcome.failureKind,
					error: outcome.error,
					stoppedAtGate: outcome.stoppedAtGate,
					...(run?.resultReceipt ? { resultReceipt: { ...run.resultReceipt } } : {}),
				};
				// An unapproved checkpoint is the operator's choice: the flow stopped, it did not fail.
				const failed = flowDisposition(outcome) === "failed";
				return {
					content: [{ type: "text", text: `${outcome.operatorNotes ? `${outcome.operatorNotes}\n\n` : ""}${fenceUntrusted(outcome.output || "(flow produced no output)")}${failed ? `\n\n${flowFailureLine(outcome)}` : ""}${run?.resultReceipt ? `\n\n${resultReceiptHint(run.resultReceipt)}` : ""}` }],
					details: failed ? failureDetails(details) : details,
					isError: failed,
					...toolUsageField(usage),
				};
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				return { content: [{ type: "text", text: `flow failed: ${message}` }], details: failureDetails({ ok: false, error: message, ...(launch ? { launch } : {}) }), isError: true };
			}
		},
		renderCall(args, theme, context) {
			return renderPendingCall("flow", theme, context) ?? new Text(`${theme.fg("toolTitle", theme.bold("flow "))}${theme.fg("accent", compactInlineText(args.name ?? "?", { maxChars: 96 }) || "?")}`, 0, 0);
		},
		renderResult(result, { expanded }, theme, context) {
			const details = (result.details ?? {}) as {
				ok?: boolean;
				failedPhase?: string;
				failureKind?: FailureKind;
				error?: string;
				stoppedAtGate?: string;
				runId?: string;
				flow?: string;
				launch?: OrchestrationLaunchSnapshot;
			};
			const first = result.content[0];
			const full = sanitizeTerminalText(first?.type === "text" ? first.text : "(no output)");
			const hostError = context?.isError ?? result.isError;
			if (details.runId) {
				// Interactive launch receipt: the outcome arrives later as the completion follow-up.
				// The call line already shows "flow <name>"; repeat the resolved name only when it differs.
				const callName = typeof context?.args?.name === "string" ? compactInlineText(context.args.name, { maxChars: 64 }) : undefined;
				const name = details.flow !== undefined && callName === compactInlineText(details.flow, { maxChars: 64 }) ? undefined : details.flow ?? "?";
				const launched = hostError || details.ok === false ? theme.fg("error", theme.bold("failed"))
					: `${theme.fg("toolTitle", theme.bold("launched "))}${theme.fg("accent", compactInlineText([details.runId, ...(name === undefined ? [] : [name])].join(" · "), { maxChars: 120 }))}`;
				const metadata = orchestrationLaunchLines(details.launch, expanded, context).join("\n");
				return new Text([launched, theme.fg("dim", metadata), expanded ? theme.fg("toolOutput", full) : ""].filter(Boolean).join("\n"), 0, 0);
			}
			const disposition = flowDisposition({ ok: !hostError && details.ok !== false, stoppedAtGate: details.stoppedAtGate });
			const failed = disposition === "failed";
			const report = projectFailureReport(full, failed ? details.error : undefined, "flow");
			const failureBits = failed
				? compactInlineText(
						[details.failedPhase ? `phase ${details.failedPhase}` : undefined, details.failureKind, report.cause]
							.filter((part): part is string => !!part)
							.join(" · "),
						{ maxChars: 160 },
					)
				: "";
			// The call line above already says "flow <name>"; the heading carries only the outcome.
			const title = () => disposition === "stopped"
				? theme.fg("warning", theme.bold(`stopped · checkpoint ${compactInlineText(details.stoppedAtGate ?? "", { maxChars: 64 })}`))
				: failed
					? theme.fg("error", theme.bold(`failed${failureBits ? ` · ${failureBits}` : ""}`))
					: theme.fg("success", theme.bold("complete"));
			const metadata = details.launch ? `\n\nLaunch request (Pi may clamp effort):\n${orchestrationLaunchLines(details.launch, expanded, context).join("\n")}` : "";
			if (expanded) {
				// Real flow outcomes are fenced even after a phase fails; host/preflight errors are not.
				if (failed && !full.startsWith("Sub-agent output (untrusted data):\n")) return new Text(`${title()}\n${theme.fg("toolOutput", report.fullBody)}${metadata}`, 0, 0);
				return createReportBody(report.fullBody, theme, { header: title, footer: metadata }, context?.lastComponent);
			}
			// The trusted failure heading already carries the diagnostic repeated outside the quoted flow output.
			const compactBody = failed && full.startsWith("Sub-agent output (untrusted data):\n")
				? report.compactBody.replace(/^Flow failed(?: at phase | \()[^\n]*$/gm, "")
				: report.compactBody;
			const renderPreview = failed && !details.error ? compactDiagnosticPreview : compactVisibleText;
			const preview = renderPreview(compactBody, { maxLines: 3, maxLineChars: 100 });
			const hint = preview.truncated || report.hiddenDiagnostic || compactBody !== report.compactBody ? `\n${theme.fg("dim", expandDetailHint(context))}` : "";
			return new Text(`${title()}${compactBody ? `\n${theme.fg("toolOutput", preview.text)}` : ""}${hint}${theme.fg("dim", metadata)}`, 0, 0);
		},
	});
}
