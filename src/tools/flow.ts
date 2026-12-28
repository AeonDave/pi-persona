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
import { launchReceipt, storageAdvisory, type BackgroundRuns, type TrackedRun } from "./background-run.ts";

/** Tool calls one script may make. It ends a runaway loop over any tool; the runs a script starts
 *  draw on the flow's own budget (`FlowScope.budget`). */
export const FLOW_MAX_CALLS = 256;

export interface FlowToolDeps {
	get lastCtx(): ExtensionContext | undefined;
	set lastCtx(value: ExtensionContext | undefined);
	/** At least one installed agent is a target the active persona allows (any agent without a persona). */
	hasTargets(): boolean;
	/** Launch/join: a flow is one tracked run (see background-run.ts). */
	runs: BackgroundRuns;
	agentTree: Pick<AgentTree, "update">;
	/** The limits of one tool run. A flow's script draws on one budget of them for every run it starts. */
	RUN_LIMITS: RunLimits;
}

interface FlowParams {
	script: string;
	args?: Record<string, unknown>;
	name?: string;
}

/** Some models write an object parameter as JSON text. Pi checks whatever this returns against the schema. */
function decodeArgs(raw: unknown): unknown {
	const params = raw as { args?: unknown } | null;
	if (typeof params?.args !== "string") return raw;
	try {
		return { ...params, args: JSON.parse(params.args) };
	} catch {
		return raw;
	}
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

const FLOW_EXAMPLE = [
	"Example (find, fix, recheck):",
	"for (let round=1; round<=args.rounds; round++) {",
	"  const {finder,fixer,brief,target}=args;",
	"  const r=await tools.delegate({agent:finder,brief,task:`List the defects left in ${target} as a JSON array of {file, issue}; [] when clean.`});",
	"  if (!r.ok || !Array.isArray(r.data)) return {failed:r.output};",
	"  if (!r.data.length) return {clean:true,round};",
	"  const f=await tools.delegate({concurrency:1,tasks:r.data.map(d=>({agent:fixer,brief,task:`Fix ${d.file}: ${d.issue}`}))});",
	"  if (!f.ok) return {failed:f.output};",
	"}",
	"return {clean:false};",
].join("\n");

function flowDescription(limits: RunLimits, delegate: boolean, council: boolean): string {
	const tokens = limits.budgetTokens > 0 ? `, ${limits.budgetTokens.toLocaleString("en-US")} tokens` : "";
	const workers = [
		delegate && "one result per tools.delegate task",
		council && "one per tools.council ruling",
	].filter(Boolean).join(", ");
	return [
		"One background workflow for dependent branches or loops, or by request.",
		delegate && "delegate handles one worker or a plain batch.",
		council && "council supports map for discovered items and critic-loop for draft revisions.",
		`Async JS body; no files, network, timers or imports; max ${FLOW_MAX_CALLS} tool calls.`,
		"await tools.<name>(input) returns {ok,output,data} (data for JSON); check ok: false on failure or denial.",
		workers && `Worker calls wait for answers (results: ${workers}). All delegation rules including required briefs apply. Shared budget: ${limits.maxChildren} runs${tokens}; return partial work on refusal.`,
		"Use args, log(text), Promise.all and return. Interactive: run id now, one completion; end turn, never poll. Headless: inline.",
		delegate && FLOW_EXAMPLE,
	].filter(Boolean).join("\n");
}

export function registerFlowTool(pi: ExtensionAPI, d: FlowToolDeps): void {
	const full = flowDescription(d.RUN_LIMITS, true, true);
	pi.registerTool({
		name: "flow",
		label: "Flow",
		// Never callable from a script: a flow does not start a flow.
		exposure: "model-only",
		description: full,
		prepareLoadout: ({ callable }) => {
			// Teach only worker calls the script can make. Never change tool grants.
			const targets = d.hasTargets();
			const delegate = targets && callable.some(tool => tool.name === "delegate");
			const council = targets && callable.some(tool => tool.name === "council");
			if (delegate && council) return undefined;
			return { descriptions: { flow: flowDescription(d.RUN_LIMITS, delegate, council) } };
		},
		parameters: Type.Object({
			script: Type.String({ description: "The body of an async JavaScript function" }),
			// Typed: without a type a model may send text, and Pi would pass it on.
			args: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: "A JSON object; the script reads it as `args`" })),
			name: Type.Optional(Type.String({ description: "A few words naming this flow on its status row" })),
		}),
		prepareArguments: (raw) => decodeArgs(raw) as FlowParams,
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
			const advisory = storageAdvisory(ctx, d.runs, 1);
			const id = d.runs.launch({ kind: "flow", label, task: compactInlineText(params.script, { maxChars: 200 }), inline }, (run) => runFlow(pi, ctx, d, label, callId, params, run, joined));
			if (!inline) {
				return { content: [{ type: "text", text: `${launchReceipt("flow", id, name || "script", "when the script ends")}${advisory.note}` }], details: { runId: id, ...advisory.details }, isError: false };
			}
			const run = (await d.runs.settle([id], signal)).runs[0];
			const result = run?.result;
			// This result claims the spend of the runs the script waited for (the script's end stopped the rest).
			const claimed = [...new Set(joined)];
			const spent = await d.runs.settle(claimed, signal);
			const usage = spent.usage;
			// Only the runs billed here: one whose record was already evicted stays uncollected spend.
			const settledRuns = spent.runs.map((joinedRun) => ({ id: joinedRun.id }));
			const receipt = run?.resultReceipt ? `\n\n${resultReceiptHint(run.resultReceipt)}` : "";
			if (!result?.ok) {
				// The cause may quote text a worker wrote: one bounded line, as data.
				const error = compactInlineText(result?.error ?? run?.error ?? run?.status ?? "the run record is gone", { maxChars: 300 });
				// Preserve the single-line error contract for an archived failure.
				// Surface an actual storage refusal even if preflight had no warning.
				const refusal = run?.resultReceipt?.ref ? "" : receipt;
				return { content: [{ type: "text", text: `flow failed: ${JSON.stringify(error)}${refusal}${advisory.note}` }], details: failureDetails({ error, settledRuns, ...(run?.resultReceipt ? { resultReceipt: run.resultReceipt } : {}), ...advisory.details }), isError: true, ...toolUsageField(usage) };
			}
			return { content: [{ type: "text", text: `${fenceUntrusted(result.output)}${receipt}${advisory.note}` }], details: { settledRuns, ...advisory.details }, isError: false, ...toolUsageField(usage) };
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
			// Script and args are the launch request: hidden while collapsed, so the card then says how to read them.
			const script = typeof context?.args?.script === "string" ? sanitizeTerminalText(context.args.script) : undefined;
			const args = context?.args?.args;
			const input = args === undefined ? "" : `\n\nArgs:\n${sanitizeTerminalText(typeof args === "string" ? args : JSON.stringify(args, null, 2))}`;
			const request = theme.fg("dim", script === undefined ? "" : `${input}\n\nScript:\n${script}`);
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
