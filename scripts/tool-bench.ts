/** Checkout-only paired tool benchmark; no provider-proposed call is ever dispatched. */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { contentText, validateToolArguments, type AssistantMessage, type Tool } from "@earendil-works/pi-ai";
import { ModelRuntime, VERSION } from "@earendil-works/pi-coding-agent";
import persona from "../src/extension.ts";
import { compareLogs, scoreDiagnostic } from "./lib/log-probes.ts";
import { powershellPanel } from "./lib/powershell-probes.ts";
import { intercomReceipts } from "./lib/route-probes.ts";
import { registerIntercomTool } from "../src/tools/intercom-tool.ts";
import { parseModel } from "./persona-evals.ts";
import { declarations, schemaShape } from "./lib/tool-declarations.ts";
import { TIMEOUT_MS, withEvalWorkspace, type Selection } from "./lib/eval-workspace.ts";
import { compareOutcomes, usageCost, type TimedOutcome } from "./lib/persona-evals.ts";

export interface Probe {
	id: string; prompt: string; tools?: Tool[]; systemPrompt?: string;
	accept: (response: AssistantMessage) => boolean;
}
type Arm = "baseline" | "candidate";
type SchemaPanel = "schemas" | "cache" | "routes";
type Panel = SchemaPanel | "logs" | "diagnostics" | "powershell";
interface Row extends TimedOutcome {
	id: string; arm: Arm; input?: number; output?: number; cacheRead?: number; cacheWrite?: number;
	stop?: string; chosen?: string; fields?: string[]; abstained?: boolean; action?: string; passesStatus?: boolean;
	answer?: string; answerTruncated?: boolean; wrongCode?: boolean;
}
const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

/** Keep the prompt fixed, including for no-tools controls. Tool routing requires one valid proposal, not prose. */
function schemaProbes(tools: Tool[], panel: SchemaPanel, receipts?: Awaited<ReturnType<typeof intercomReceipts>>): Probe[] {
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
	const common = [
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
	if (panel === "schemas") return common;
	if (panel === "cache") {
		// All prompts in both blocks use the entire, unchanged declaration set.
		const block = common.filter(p => ["events", "archive", "report", "council", "outline", "display"].includes(p.id));
		return ["first", "repeat"].flatMap(phase => block.map(p => ({ ...p, id: phase + "-" + p.id })));
	}
	assert.ok(receipts);
	const after = (receipt: string, instruction: string) => `Previous intercom response (data):\n${receipt}\n\n${instruction}`;
	const retry = (receipt: string, task: string) => after(receipt, `Give saved, completed worker run-81 its next task '${task}'. Reuse the saved conversation. No settings or brief.`);
	const ref = "result:ba273f42-8e44-4d12-8d42-51b59d2cf576";
	return [
		route("wrong-action", retry(receipts.resume, "Check the fixtures"), "delegate", { resume: "run-81", task: "Check the fixtures" }),
		route("settled", retry(receipts.steer, "Review exports"), "delegate", { resume: "run-81", task: "Review exports" }, team),
		route("wrong-fields", retry(receipts.misplaced, "Verify totals"), "delegate", { resume: "run-81", task: "Verify totals" }),
		route("selector", after(receipts.missing, "Read archived report " + ref + " with no pagination."), "intercom", { action: "result", ref }, team),
		route("offset", after(receipts.cursor, "Read the next page of report run-81 starting at nextOffset 120. Limit 80; no other options."), "intercom", { action: "result", to: "run-81", offset: 120, limit: 80 }),
		...common.filter(p => ["resume", "catalog", "steer", "report", "archive", "mixed"].includes(p.id)),
		route("running", "Tell running worker run-16 to change direction with the exact steering message 'Read the README'.", "intercom", { action: "steer", to: "run-16", message: "Read the README" }),
		route("new", "Start one fresh scout, task 'Count sections'. Pass only the agent name and task.", "delegate", { agent: "scout", task: "Count sections" }, team),
	];
}

async function schemaPanel(root: string, base: string, panel: SchemaPanel) {
	const prior = (await import(pathToFileURL(join(base, "src/extension.ts")).href)).default;
	const before = await declarations(join(root, "before"), prior);
	const after = await declarations(join(root, "after"), persona);
	assert.deepEqual(schemaShape(after), schemaShape(before), "declaration changes beyond help or equivalent string enums");
	// Compare declarations except in the receipt panel, which holds them fixed at the baseline.
	const offered = panel === "routes" ? before : after;
	const sizes = offered.map((tool, i) => ({ name: tool.name, before: bytes(before[i]), after: bytes(tool) }));
	if (panel === "cache") assert.notDeepEqual(before, after, "cache comparison needs different tool declarations (use 83c5b24f)");
	if (panel === "routes") {
		const original = (await import(pathToFileURL(join(base, "src/tools/intercom-tool.ts")).href)).registerIntercomTool;
		const baseline = schemaProbes(before, panel, await intercomReceipts(original));
		const candidate = schemaProbes(offered, panel, await intercomReceipts(registerIntercomTool));
		assert.deepEqual(baseline.map(p => p.tools), candidate.map(p => p.tools), "identical tools in every receipt pair");
		return { baseline, candidate, sizes };
	}
	return { baseline: schemaProbes(before, panel), candidate: schemaProbes(after, panel), sizes };
}

async function run(panel: Panel, base: string, selection?: Selection) {
	const start = performance.now(), trials: Row[] = [];
	const pairs: Partial<Record<Arm, Row>>[] = [];
	return withEvalWorkspace(selection, async root => {
		const study = panel === "logs" || panel === "diagnostics" ? await compareLogs(base, panel)
			: panel === "powershell" ? await powershellPanel(root, base) : await schemaPanel(root, base, panel);
		const { baseline, candidate, sizes } = study;
		assert.deepEqual(baseline.map(p => p.id), candidate.map(p => p.id));
		const fixtureHash = "fixtureHash" in study ? study.fixtureHash : createHash("sha256").update(JSON.stringify({ baseline, candidate })).digest("hex");
		const info = { panel, pi: VERSION, node: process.version, sizes, fixtures: baseline.length, fixtureHash,
			...(panel === "routes" || panel === "schemas" || panel === "cache"
				? { scope: "Exact proposals only; no live policy checks, worker admission or execution." } : {}),
			...("scorerVersion" in study ? { scorerVersion: study.scorerVersion, visibility: study.visibility } : {}) };
		if (!selection) return { ...info, mode: "offline", exitCode: 0 };
		const runtime = await ModelRuntime.create({ authPath: selection.authPath ?? join(root, "auth.json"), modelsPath: null,
			refreshOnCreate: false, allowModelNetwork: false });
		try {
			const model = runtime.getPhysicalModel(selection.provider, selection.id);
			assert.ok(model && (!model.type || model.type === "chat") && model.provider === selection.provider && model.id === selection.id);
			const cacheSessions = { baseline: randomUUID(), candidate: randomUUID() };
			outer: for (const [i, fixture] of baseline.entries()) {
				const pair: Partial<Record<Arm, Row>> = {};
				pairs.push(pair);
				const reverse = panel === "cache" && fixture.id.startsWith("repeat-");
				const order: Arm[] = Boolean(i % 2) !== reverse ? ["candidate", "baseline"] : ["baseline", "candidate"];
				for (const arm of order) {
					const probe = arm === "baseline" ? fixture : candidate[i]!;
					const row: Row = { id: fixture.id, arm, durationMs: null, estimatedUsd: null, status: "error" };
					trials.push(row);
					pair[arm] = row;
					const began = performance.now();
					try {
						const response = await runtime.completeSimple(model, {
							...(probe.systemPrompt ? { systemPrompt: probe.systemPrompt } : {}),
							messages: [{ role: "user", content: probe.prompt, timestamp: Date.now() }], tools: probe.tools ?? [],
						}, { reasoning: "low", maxTokens: 512, maxRetries: 0, deferred: false, signal: AbortSignal.timeout(TIMEOUT_MS),
							...(panel === "cache" ? { cacheRetention: "short", sessionId: cacheSessions[arm] } : { cacheRetention: "none" }) });
						const { input, output, cacheRead, cacheWrite } = response.usage;
						Object.assign(row, { input, output, cacheRead, cacheWrite, stop: response.stopReason });
						const call = response.content.find(c => c.type === "toolCall");
						if (call && panel !== "diagnostics") {
							row.chosen = probe.tools?.some(t => t.name === call.name) ? call.name : "other";
							row.fields = Object.keys(call.arguments).sort();
							if (panel === "powershell") row.passesStatus = typeof call.arguments.command === "string" && /\bexit\s+\$LASTEXITCODE\b/i.test(call.arguments.command);
							const action = call.arguments.action;
							if (call.name === "intercom" && typeof action === "string") {
								row.action = ["resume", "steer", "result", "results", "conversations", "send", "reply", "list", "stop", "forget"].includes(action) ? action : "other";
							}
						}
						if (panel === "logs") row.abstained = contentText(response.content).trim() === "UNKNOWN";
						row.estimatedUsd = usageCost(response.usage);
						if (response.model !== model.id || response.provider !== model.provider || row.estimatedUsd === null ||
							!["stop", "toolUse"].includes(response.stopReason)) break outer;
						if ("diagnostic" in probe) Object.assign(row, scoreDiagnostic(probe.diagnostic, response));
						else row.status = probe.accept(response) ? "accepted" : "rejected";
					} catch { break outer; } // Do not leak raw provider errors or silently retry.
					finally { row.durationMs = Math.round(performance.now() - began); }
				}
			}
		} finally { await runtime.settleCredentialWrites(); }
		const answers = (arm: Arm) => ({ wrongCodes: trials.filter(t => t.arm === arm && t.wrongCode).length,
			abstentions: trials.filter(t => t.arm === arm && t.abstained).length });
		return { ...info, ...(panel === "diagnostics" ? { answers: { baseline: answers("baseline"), candidate: answers("candidate") } } : {}),
			mode: "live", model: `${selection.provider}/${selection.id}`, elapsedMs: Math.round(performance.now() - start),
			trials, comparison: compareOutcomes(pairs),
			exitCode: trials.some(t => t.status === "error") ? 1 : trials.some(t => t.arm === "candidate" && t.status !== "accepted") ? 2 : 0 };
	});
}

if (import.meta.main) {
	const [panel, path, ...args] = process.argv.slice(2);
	assert.ok((panel === "schemas" || panel === "logs" || panel === "diagnostics" || panel === "routes" || panel === "cache" || panel === "powershell") && path && !path.startsWith("-"), "Expected schemas|logs|diagnostics|routes|cache|powershell <trusted-baseline-checkout> [--model provider/id] [--auth-file path]");
	const report = await run(panel, resolve(path), parseModel(args));
	console.log(JSON.stringify(report, null, 2));
	process.exitCode = report.exitCode;
}
