/** Checkout-only paired tool benchmark; no provider-proposed call is ever dispatched. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { contentText, validateToolArguments, type AssistantMessage, type Tool } from "@earendil-works/pi-ai";
import { ModelRuntime, VERSION } from "@earendil-works/pi-coding-agent";
import persona from "../src/extension.ts";
import { compareLogs } from "./lib/log-probes.ts";
import { parseModel } from "./persona-evals.ts";
import { declarations, schemaShape } from "./lib/tool-declarations.ts";
import { TIMEOUT_MS, withEvalWorkspace, type Selection } from "./lib/eval-workspace.ts";
import { compareOutcomes, usageCost, type TimedOutcome } from "./lib/persona-evals.ts";

export interface Probe {
	id: string; prompt: string; tools?: Tool[];
	accept: (response: AssistantMessage) => boolean;
}
type Arm = "baseline" | "candidate";
interface Row extends TimedOutcome {
	id: string; arm: Arm; input?: number; output?: number; cacheRead?: number; cacheWrite?: number;
	stop?: string; chosen?: string; fields?: string[]; abstained?: boolean;
}
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** Keep the prompt fixed, including for no-tools controls. Tool routing requires one valid proposal, not prose. */
function schemaProbes(tools: Tool[]): Probe[] {
	const pick = (...names: string[]) => tools.filter(t => names.includes(t.name));
	const jobs = pick("monitor", "timer", "script");
	const team = pick("delegate", "council", "flow", "intercom", "models");
	const stable = (id: string, selected: Tool[]): Probe => ({
		id, prompt: "Do not call tools. Reply only OK.", tools: selected,
		accept: r => r.stopReason === "stop" && contentText(r.content).trim() === "OK",
	});
	function route(id: string, prompt: string, name: string, expected: Record<string, unknown>, selected = tools): Probe {
		return { id, tools: selected, prompt: "Propose exactly one tool call, without prose. " + prompt, accept: r => {
			const calls = r.content.filter(c => c.type === "toolCall");
			const call = calls[0];
			if (r.stopReason !== "toolUse" || calls.length !== 1 || call?.name !== name || contentText(r.content).trim()) return false;
			try {
				const args = validateToolArguments(selected.find(t => t.name === name)!, call);
				assert.deepEqual(args, expected);
				return true;
			} catch { return false; }
		} };
	}
	return [
		stable("control", []), stable("jobs", jobs), stable("team", team), stable("mixed", tools),
		route("alarm", "Remind me in 90 seconds with exactly 'review'. No label.", "timer", { action: "arm", delaySeconds: 90, message: "review" }, jobs),
		route("job", "Start a background job using inline shell code 'npm test', label 'suite'. Only notify at exit. Use default timeout.", "script", { action: "run", code: "npm test", label: "suite" }, jobs),
		route("events", "Watch stdout events from executable node with the single literal argument watch.mjs. Label 'updates', stop after two events. Default timeout.", "monitor", { action: "arm", command: "node", args: ["watch.mjs"], label: "updates", maxEvents: 2 }),
		route("archive", "Retrieve the complete retained background job log for script-7. Do not start a new job.", "script", { action: "result", id: "script-7", full: true }),
		route("steer", "Steer running worker run-24 with exactly 'Focus on tests'. Do not launch another worker.", "intercom", { action: "steer", to: "run-24", message: "Focus on tests" }, team),
		route("report", "Read the archived report result:9174b4e1-2be0-4b13-852a-44ad7837c6fe. No paging options, no collection.", "intercom", { action: "result", ref: "result:9174b4e1-2be0-4b13-852a-44ad7837c6fe" }),
		route("resume", "Continue the saved successful worker run-7 with task exactly 'Summarize tests'. No new worker, overrides or brief.", "delegate", { resume: "run-7", task: "Summarize tests" }, team),
		route("continue", "Give saved worker run-81 its next task 'Check the fixtures'. Reuse its saved conversation, not steering or a fresh worker. No brief.", "delegate", { resume: "run-81", task: "Check the fixtures" }),
		route("catalog", "List workers with saved conversations available to resume on this branch. No other action.", "intercom", { action: "conversations" }, team),
		route("council", "Convene the active persona's default council with only the question 'Use a queue?' (no overrides).", "council", { question: "Use a queue?" }),
		route("outline", "List declaration symbols in src/queue.ts matching literal Queue, with default limit. Do not print source.", "code_outline", { path: "src/queue.ts", query: "Queue" }),
		route("service", "Run executable node with the one literal argument verify.mjs as an exit-only background job, label 'check', timeout 45 seconds. Use no shell.", "script", { action: "run", label: "check", command: "node", args: ["verify.mjs"], timeoutSeconds: 45 }),
		route("later", "Set an alarm with message 'handover' at 2027-01-05T10:00:00Z. No label.", "timer", { action: "arm", message: "handover", atIso: "2027-01-05T10:00:00Z" }),
		route("inline", "Notify at completion only. Run inline shell source 'printf done' in the background. Label 'format'. Specify no timeout.", "script", { action: "run", label: "format", code: "printf done" }),
		route("saved", "Fetch the saved worker report by reference result:ba273f42-8e44-4d12-8d42-51b59d2cf576 without collecting a pending completion. No optional pagination.", "intercom", { action: "result", ref: "result:ba273f42-8e44-4d12-8d42-51b59d2cf576" }, team),
		route("display", "Show chart.png in the terminal using forced ASCII preview. No image analysis.", "show_image", { path: "chart.png", mode: "ascii" }),
	];
}

async function schemaPanel(root: string, base: string) {
	const prior = (await import(pathToFileURL(join(base, "src/extension.ts")).href)).default;
	const before = await declarations(join(root, "before"), prior);
	const after = await declarations(join(root, "after"), persona);
	assert.deepEqual(schemaShape(after), schemaShape(before), "declaration changes beyond help or equivalent string enums");
	const sizes = after.map((tool, i) => ({ name: tool.name, before: bytes(before[i]), after: bytes(tool) }));
	return { baseline: schemaProbes(before), candidate: schemaProbes(after), sizes };
}

async function run(panel: "schemas" | "logs", base: string, selection?: Selection) {
	const start = performance.now(), trials: Row[] = [];
	const pairs: Partial<Record<Arm, Row>>[] = [];
	return withEvalWorkspace(selection, async root => {
		const study = panel === "schemas" ? await schemaPanel(root, base) : await compareLogs(base);
		const { baseline, candidate, sizes } = study;
		assert.deepEqual(baseline.map(p => p.id), candidate.map(p => p.id));
		const fixtureHash = createHash("sha256").update(JSON.stringify({ baseline, candidate })).digest("hex");
		const info = { panel, pi: VERSION, node: process.version, sizes, fixtures: baseline.length, fixtureHash };
		if (!selection) return { ...info, mode: "offline", exitCode: 0 };
		const runtime = await ModelRuntime.create({ authPath: selection.authPath ?? join(root, "auth.json"), modelsPath: null,
			refreshOnCreate: false, allowModelNetwork: false });
		try {
			const model = runtime.getPhysicalModel(selection.provider, selection.id);
			assert.ok(model && (!model.type || model.type === "chat") && model.provider === selection.provider && model.id === selection.id);
			outer: for (const [i, fixture] of baseline.entries()) {
				const pair: Partial<Record<Arm, Row>> = {};
				pairs.push(pair);
				const order: Arm[] = i % 2 ? ["candidate", "baseline"] : ["baseline", "candidate"];
				for (const arm of order) {
					const probe = arm === "baseline" ? fixture : candidate[i]!;
					const row: Row = { id: fixture.id, arm, durationMs: null, estimatedUsd: null, status: "error" };
					trials.push(row);
					pair[arm] = row;
					const began = performance.now();
					try {
						const response = await runtime.completeSimple(model, {
							messages: [{ role: "user", content: probe.prompt, timestamp: Date.now() }], tools: probe.tools ?? [],
						}, { reasoning: "low", maxTokens: 512, maxRetries: 0, deferred: false, cacheRetention: "none", signal: AbortSignal.timeout(TIMEOUT_MS) });
						const { input, output, cacheRead, cacheWrite } = response.usage;
						Object.assign(row, { input, output, cacheRead, cacheWrite, stop: response.stopReason });
						const call = response.content.find(c => c.type === "toolCall");
						if (call) {
							row.chosen = probe.tools?.some(t => t.name === call.name) ? call.name : "other";
							row.fields = Object.keys(call.arguments).sort();
						}
						if (panel === "logs") row.abstained = contentText(response.content).trim() === "UNKNOWN";
						row.estimatedUsd = usageCost(response.usage);
						if (response.model !== model.id || response.provider !== model.provider || row.estimatedUsd === null ||
							!["stop", "toolUse"].includes(response.stopReason)) break outer;
						row.status = probe.accept(response) ? "accepted" : "rejected";
					} catch { break outer; } // Do not leak raw provider errors or silently retry.
					finally { row.durationMs = Math.round(performance.now() - began); }
				}
			}
		} finally { await runtime.settleCredentialWrites(); }
		return { ...info, mode: "live", model: `${selection.provider}/${selection.id}`, elapsedMs: Math.round(performance.now() - start),
			trials, comparison: compareOutcomes(pairs),
			exitCode: trials.some(t => t.status === "error") ? 1 : trials.some(t => t.arm === "candidate" && t.status !== "accepted") ? 2 : 0 };
	});
}

if (import.meta.main) {
	const [panel, path, ...args] = process.argv.slice(2);
	assert.ok((panel === "schemas" || panel === "logs") && path && !path.startsWith("-"), "Expected schemas|logs <trusted-baseline-checkout> [--model provider/id] [--auth-file path]");
	const report = await run(panel, resolve(path), parseModel(args));
	console.log(JSON.stringify(report, null, 2));
	process.exitCode = report.exitCode;
}
