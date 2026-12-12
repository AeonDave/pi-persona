/**
 * `flow` tool: a script the model writes, run as ONE tracked background run. The script calls the
 * session's tools through Pi (`ctx.executeTool`), so a call it makes passes the validation, hooks and
 * permission checks of a call the model makes; nothing is admitted here.
 */
import type { ExtensionAPI, ExtensionContext, ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import type { AgentToolCallOutcome } from "@earendil-works/pi-agent-core";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import type { RunLimits } from "../core/capabilities.ts";
import { extractJsonCandidate } from "../core/contract.ts";
import { fenceUntrusted } from "../core/fence.ts";
import { emptyUsage } from "../engine/stream.ts";
import { expandDetailHint, failureDetails, isInline } from "../extension/shared.ts";
import { pendingFlowTool, waitForFlowTool } from "../flow/pending-tool.ts";
import { HostStop, runScript, type HostFunction } from "../flow/sandbox.ts";
import { runInFlow, type FlowResultDetails } from "../flow/scope.ts";
import { createRunBudget } from "../orchestration/run-budget.ts";
import type { AgentResult } from "../orchestration/types.ts";
import { resultReceiptHint } from "../results/retrieval.ts";
import type { AgentTree } from "../ui/agent-tree.ts";
import { compactDiagnosticPreview } from "../ui/failure-report.ts";
import { renderPendingCall } from "../ui/pending-call.ts";
import { createReportBody } from "../ui/report-body.ts";
import { compactInlineText, compactVisibleText, sanitizeTerminalText } from "../ui/presentation.ts";
import { toolUsageField } from "../ui/usage.ts";
import { launchReceipt, type BackgroundRuns, type TrackedRun } from "./background-run.ts";

/** Tool calls one script may make. It ends a runaway loop over any tool; the runs a script starts
 *  draw on the flow's own budget (`FlowScope.budget`). */
export const FLOW_MAX_CALLS = 256;

export interface FlowToolDeps {
	get lastCtx(): ExtensionContext | undefined;
	set lastCtx(value: ExtensionContext | undefined);
	/** Launch/join: a flow is one tracked run (see background-run.ts). */
	runs: BackgroundRuns;
	agentTree: Pick<AgentTree, "update">;
	/** The limits of one tool run. A flow's script draws on one budget of them for every run it starts. */
	RUN_LIMITS: RunLimits;
}

interface FlowParams {
	script: string;
	args?: unknown;
	name?: string;
}

/** `tools.<name>(args)` for the script; on the script's first line, so its line numbers are the script's. */
const TOOLS = "const tools = new Proxy({}, { get: (_, name) => (typeof name === 'string' && name !== 'then' ? (input) => tool({ name, input }) : undefined) }); ";

/** `data`: what the text says as JSON, when it says anything as JSON. */
function withData<T extends { output: string }>(value: T): T & { data?: unknown } {
	try {
		return { ...value, data: JSON.parse(extractJsonCandidate(value.output)) };
	} catch {
		return value;
	}
}

/** A tool outcome as the script receives it. A joined run answers with the worker's own text, and
 *  `results` has one entry per run at any count (a council is one run): a batch sized at run time keeps its shape at one. */
function scriptValue(outcome: AgentToolCallOutcome): unknown {
	const output = outcome.result.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
	const joined = (outcome.result.details as Partial<FlowResultDetails> | undefined)?.flowResults;
	if (!joined) return withData({ ok: !outcome.isError, output });
	const results = joined.map(withData);
	return results.length === 1 ? { ...results[0], results } : { ok: !outcome.isError, output, results };
}

async function runFlow(pi: ExtensionAPI, ctx: ExtensionToolContext, d: FlowToolDeps, label: string, callId: string, params: FlowParams, run: TrackedRun, joined: string[]): Promise<AgentResult> {
	// The script's own stop: the run's, and the end of the script, which stops what it left running.
	const stop = new AbortController();
	const onStop = (): void => stop.abort();
	if (run.signal.aborted) stop.abort();
	else run.signal.addEventListener("abort", onStop, { once: true });
	let calls = 0;
	let limited = false;
	const show = (text: string): void => d.agentTree.update(run.rootId, { detail: compactInlineText(text, { maxChars: 120 }) });
	const tool: HostFunction = async (request) => {
		const { name, input } = request as { name: string; input: unknown };
		if (++calls > FLOW_MAX_CALLS) {
			limited = true;
			throw new HostStop(`the script made more than ${FLOW_MAX_CALLS} tool calls`);
		}
		show(`${calls} call${calls === 1 ? "" : "s"} · ${name}`);
		run.onProgress("script", { turns: calls });
		try {
			const ready = pendingFlowTool(pi, ctx, name);
			if (ready) {
				const failure = await waitForFlowTool(ready, stop.signal);
				stop.signal.throwIfAborted();
				if (failure !== undefined) return { ok: false, output: compactInlineText(`${name} unavailable: ${failure}`, { maxChars: 300 }) };
			}
			return scriptValue(await ctx.executeTool(name, input, { signal: stop.signal }));
		} catch (error) {
			// Pi returns tool failures as results; it throws only when this session was reloaded or replaced.
			throw new HostStop(error instanceof Error ? error.message : String(error));
		}
	};
	const log: HostFunction = async (text) => {
		show(typeof text === "string" ? text : JSON.stringify(text));
		return null;
	};
	try {
		const scope = { callId, rootId: run.rootId, onProgress: run.onProgress, joined, budget: createRunBudget(d.RUN_LIMITS) };
		const ran = await runInFlow(scope, () => runScript(TOOLS + params.script, { host: { tool, log }, args: params.args, signal: stop.signal }));
		// A stop wins over a script that returned while it arrived.
		if (ran.ok && !run.signal.aborted) return { agent: label, output: typeof ran.value === "string" ? ran.value : JSON.stringify(ran.value, null, 2), usage: emptyUsage(), ok: true };
		return { agent: label, output: "", usage: emptyUsage(), ok: false, error: ran.ok ? "stopped" : ran.error, failureKind: run.signal.aborted ? "abort" : limited ? "limit" : "agent" };
	} finally {
		run.signal.removeEventListener("abort", onStop);
		stop.abort();
	}
}

export function registerFlowTool(pi: ExtensionAPI, d: FlowToolDeps): void {
	const tokens = d.RUN_LIMITS.budgetTokens > 0 ? `, ${d.RUN_LIMITS.budgetTokens.toLocaleString("en-US")} tokens` : "";
	pi.registerTool({
		name: "flow",
		label: "Flow",
		// Never callable from a script: a flow does not start a flow.
		exposure: "model-only",
		description: [
			"Run a multi-step procedure as ONE background script. Use it only where it gives a real advantage:",
			"later steps branch or loop on earlier results in a shape no `council` strategy names (items found,",
			"then each verified, is `map`; one draft revised under critique is `critic-loop`), or the user asks",
			"for a flow. It does not replace `delegate`: one worker or one plain parallel batch stays a `delegate` call.",
			`\`script\` is the body of an async JavaScript function in a sandbox (no files, network, timers or imports; at most ${FLOW_MAX_CALLS} tool calls):`,
			"- `await tools.<name>(args)` calls any tool you can call, with your usual arguments. It resolves to",
			"  `{ ok, output, data }` and never throws: a refused or failed call is `ok: false`, so check it.",
			"  `data` is the parsed value when `output` is JSON.",
			"- `tools.delegate` and `tools.council` wait for their workers and resolve with the worker's own answer;",
			"  `results` has one entry per `delegate` task, one for a whole `council`. Every delegation rule still applies, a required `brief` included.",
			`  A flow's runs share one budget (${d.RUN_LIMITS.maxChildren} runs${tokens}); past it a launch is \`ok: false\`, so return what you have.`,
			"- `log(text)` shows progress; `args` is this call's `args`. Use `Promise.all` for parallel calls and",
			"  `return` the result.",
			"Interactive sessions get a run id at once and ONE completion when the script ends, so end your turn and",
			"never poll it; headless sessions block and return inline. Example (find, fix, repeat until clean):",
			"for (let round = 1; round <= args.rounds; round++) {",
			"  const found = await tools.delegate({ agent: args.finder, brief: args.brief, task: `List the defects left in ${args.target} as a JSON array of {file, issue}; [] when clean.` });",
			"  if (!found.ok) return { failed: found.output };",
			"  if (found.data.length === 0) return { clean: true, round };",
			"  const fixed = await tools.delegate({ tasks: found.data.map((d) => ({ agent: args.fixer, brief: args.brief, task: `Fix ${d.file}: ${d.issue}` })) });",
			"  if (!fixed.ok) return { failed: fixed.output };",
			"}",
			"return { clean: false };",
		].join("\n"),
		parameters: Type.Object({
			script: Type.String({ description: "The body of an async JavaScript function" }),
			args: Type.Optional(Type.Unknown({ description: "Any JSON value; the script reads it as `args`" })),
			name: Type.Optional(Type.String({ description: "A few words naming this flow on its status row" })),
		}),
		// Resolve pending namespaces at the actual call, including names computed by the script.
		reachesTools: () => [],
		async execute(callId, params: FlowParams, signal, _onUpdate, ctx) {
			d.lastCtx = ctx;
			const name = params.name ? compactInlineText(params.name, { maxChars: 48 }) : "";
			const label = name ? `flow ${name}` : "flow";
			// The same launch `delegate` uses: ONE tracked run. Interactive sessions get a receipt now and the
			// result as ONE completion follow-up; headless sessions join the run before returning.
			const inline = isInline(ctx);
			const joined: string[] = [];
			const id = d.runs.launch({ kind: "flow", label, task: compactInlineText(params.script, { maxChars: 200 }), inline }, (run) => runFlow(pi, ctx, d, label, callId, params, run, joined));
			if (!inline) {
				return { content: [{ type: "text", text: launchReceipt("flow", id, name || "script", "when the script ends") }], details: { runId: id }, isError: false };
			}
			const run = (await d.runs.settle([id], signal)).runs[0];
			const result = run?.result;
			// This result claims the spend of the runs the script waited for (the script's end stopped the rest).
			const claimed = [...new Set(joined)];
			const spent = await d.runs.settle(claimed, signal);
			const usage = spent.usage;
			// Only the runs billed here: one whose record was already evicted stays uncollected spend.
			const settledRuns = spent.runs.map((joinedRun) => ({ id: joinedRun.id }));
			if (!result?.ok) {
				// The cause may quote text a worker wrote: one bounded line, as data.
				const error = compactInlineText(result?.error ?? run?.error ?? run?.status ?? "the run record is gone", { maxChars: 300 });
				return { content: [{ type: "text", text: `flow failed: ${JSON.stringify(error)}` }], details: failureDetails({ error, settledRuns }), isError: true, ...toolUsageField(usage) };
			}
			const receipt = run?.resultReceipt ? `\n\n${resultReceiptHint(run.resultReceipt)}` : "";
			return { content: [{ type: "text", text: `${fenceUntrusted(result.output)}${receipt}` }], details: { settledRuns }, isError: false, ...toolUsageField(usage) };
		},
		renderCall(args, theme, context) {
			const pending = renderPendingCall("flow", theme, context);
			if (pending) return pending;
			const lines = typeof args.script === "string" ? args.script.split("\n").length : 0;
			const subject = compactInlineText([args.name, `${lines} line${lines === 1 ? "" : "s"}`].filter(Boolean).join(" · "), { maxChars: 96 });
			return new Text(`${theme.fg("toolTitle", theme.bold("flow "))}${theme.fg("accent", subject)}`, 0, 0);
		},
		renderResult(result, { expanded }, theme, context) {
			const details = (result.details ?? {}) as { runId?: string; error?: string };
			const first = result.content[0];
			const full = sanitizeTerminalText(first?.type === "text" ? first.text : "(no output)");
			// The script is the launch request: hidden while collapsed, so the card then says how to read it.
			const script = typeof context?.args?.script === "string" ? sanitizeTerminalText(context.args.script) : undefined;
			const request = theme.fg("dim", script === undefined ? "" : `\n\nScript:\n${script}`);
			const hint = (needed: boolean): string => (needed ? `\n${theme.fg("dim", expandDetailHint(context))}` : "");
			if (context?.isError ?? result.isError) {
				// The call line above already says "flow"; the heading carries the outcome and its cause.
				const title = theme.fg("error", theme.bold(`failed${details.error ? ` · ${compactInlineText(details.error, { maxChars: 160 })}` : ""}`));
				if (expanded) return new Text(`${title}\n${theme.fg("toolOutput", full)}${request}`, 0, 0);
				// A flow's own failure text only repeats the cause; a host error has no cause field, so its text is the preview.
				const preview = details.error ? undefined : compactDiagnosticPreview(full, { maxLines: 3, maxLineChars: 100 });
				return new Text(`${title}${preview ? `\n${theme.fg("toolOutput", preview.text)}` : ""}${hint(script !== undefined || !!preview?.truncated)}`, 0, 0);
			}
			if (details.runId) {
				// Interactive launch receipt: the result arrives later as the completion follow-up.
				const launched = `${theme.fg("toolTitle", theme.bold("launched "))}${theme.fg("accent", details.runId)}`;
				return new Text(expanded ? `${launched}\n${theme.fg("toolOutput", full)}${request}` : `${launched}${hint(script !== undefined)}`, 0, 0);
			}
			const title = (): string => theme.fg("success", theme.bold("complete"));
			if (expanded) return createReportBody(full, theme, { header: title, footer: request }, context?.lastComponent);
			const preview = compactVisibleText(full, { maxLines: 3, maxLineChars: 100 });
			return new Text(`${title()}\n${theme.fg("toolOutput", preview.text)}${hint(script !== undefined || preview.truncated)}`, 0, 0);
		},
	});
}
