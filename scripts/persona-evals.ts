import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { parseArgs } from "node:util";
import { contentText, fauxAssistantMessage, fauxProvider, getSystemMessageText, type AssistantMessage } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, VERSION } from "@earendil-works/pi-coding-agent";
import { MAX_TOKENS, PERSONA, settings as evalSettings, TIMEOUT_MS, withEvalWorkspace, type Selection } from "./lib/eval-workspace.ts";
import persona from "../src/extension.ts";
import { CASES, SUITE, compareOutcomes, score, scorerControls, summarize, task, usageCost, type EvalCase, type Outcome } from "./lib/persona-evals.ts";

const ARMS = ["plain", "persona-direct"] as const;
const PERSONA_PROMPT = "Prefer primary evidence. Check revisions before making a claim, and state when the provided evidence is insufficient.";
const OFFLINE = { provider: "persona-eval-fixture", id: "local" };
const USAGE = "node --import tsx scripts/persona-evals.ts [--recovery | [--review | --workflows | --challenges | --feedback | --feedback-recovery <trusted-checkout>] [--model provider/id [--auth-file <absolute path>]]]";

type Arm = typeof ARMS[number];
interface Trial extends Outcome {
	caseId: EvalCase["id"];
	arm: Arm;
	expected: string;
	requests: number;
	personaPrompt: boolean | null;
	durationMs: number;
	answer?: string;
	verdict?: ReturnType<typeof score>;
	stopReason?: AssistantMessage["stopReason"];
	responseModel?: string;
	totalTokens?: number;
	thinking?: string;
	error?: string;
}

export function parseModel(args: string[]): Selection | undefined {
	const { values } = parseArgs({ args, options: { model: { type: "string" }, "auth-file": { type: "string" } } });
	const authPath = values["auth-file"];
	if (authPath !== undefined) {
		assert.ok(values.model !== undefined, "--auth-file requires --model");
		assert.ok(isAbsolute(authPath), "--auth-file requires an absolute path");
	}
	if (values.model === undefined) return undefined;
	const match = /^([^/\s]+)\/([^/\s]+(?:\/[^/\s]+)*)$/.exec(values.model);
	assert.ok(match?.[1] && match[2], "--model requires provider/id");
	return { provider: match[1], id: match[2], ...(authPath !== undefined ? { authPath } : {}) };
}

async function runTrial(cwd: string, agentDir: string, trial: Trial, fixture: EvalCase, selection: Selection, live: boolean) {
	const withPersona = trial.arm === "persona-direct";
	process.env.PI_AGENT_DIR = agentDir;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	await mkdir(agentDir);
	if (withPersona) {
		const agents = join(agentDir, "persona", "agents");
		await mkdir(agents, { recursive: true });
		await writeFile(join(agents, PERSONA + ".md"), `---\nname: ${PERSONA}\npersona: true\ndelegation:\n  preferDirect: true\n---\n${PERSONA_PROMPT}\n`);
	}
	const settings = SettingsManager.inMemory(evalSettings);
	const resourceLoader = new DefaultResourceLoader({
		cwd, agentDir, settingsManager: settings, noExtensions: true, noSkills: true,
		noContextFiles: true, noPromptTemplates: true, noThemes: true,
		extensionFactories: withPersona ? [persona] : [],
	});
	await resourceLoader.reload();
	assert.deepEqual(resourceLoader.getExtensions().errors, []);
	assert.equal(resourceLoader.getExtensions().extensions.length, Number(withPersona));
	const runtime = await ModelRuntime.create({
		authPath: selection.authPath ?? join(agentDir, "auth.json"), modelsPath: null, refreshOnCreate: false, allowModelNetwork: false,
	});
	try {
		if (!live) {
			const faux = fauxProvider({ provider: OFFLINE.provider, models: [{ id: OFFLINE.id }] });
			faux.setResponses([fauxAssistantMessage(fixture.expected)]); // Canned wiring check, not inference.
			runtime.registerNativeProvider(faux.provider);
			await runtime.setRuntimeApiKey(OFFLINE.provider, "local-placeholder");
		}
		const model = runtime.getPhysicalModel(selection.provider, selection.id);
		assert.ok(model?.provider === selection.provider && model.id === selection.id && (!model.type || model.type === "chat"),
			`No bundled physical chat model ${selection.provider}/${selection.id}`);
		const prompt = task(fixture);
		const streamSimple = runtime.streamSimple.bind(runtime);
		let result: Promise<AssistantMessage> | undefined;
		runtime.streamSimple = (selected, context, options) => {
			assert.equal(trial.requests, 0, "Only one SDK model request is allowed per trial");
			assert.equal(selected.provider, selection.provider, "Provider pin changed");
			assert.equal(selected.id, selection.id, "Model pin changed");
			assert.ok(context.messages.some((message) => message.role === "user" && contentText(message.content) === prompt), "Task changed before dispatch");
			assert.ok(!context.tools?.length && context.messages.every((message) => message.role !== "system" || !message.toolsAdded?.length), "Model was offered tools");
			trial.personaPrompt = context.messages.some((message) => message.role === "system" && getSystemMessageText(message).includes(PERSONA_PROMPT));
			assert.equal(trial.personaPrompt, withPersona, "Wrong Persona prompt at model boundary");
			trial.requests++;
			const timeout = AbortSignal.timeout(TIMEOUT_MS);
			const stream = streamSimple(selected, context, { ...options, cacheRetention: "none", deferred: false,
				maxTokens: Math.min(MAX_TOKENS, selected.maxTokens),
				signal: options?.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
			});
			result = stream.result();
			return stream;
		};
		const { session } = await createAgentSession({ cwd, agentDir, model, modelRuntime: runtime, resourceLoader,
			settingsManager: settings, sessionManager: SessionManager.inMemory(cwd), thinkingLevel: "off", noTools: "all" });
		const errors: string[] = [];
		try {
			await session.bindExtensions({ onError: ({ error }) => errors.push(error) });
			assert.deepEqual(errors, [], "Extension startup failed");
			assert.deepEqual(session.getActiveToolNames(), []);
			trial.thinking = session.thinkingLevel;
			await session.prompt(prompt, { expandPromptTemplates: false });
			const response = await result;
			assert.ok(response, "No SDK response");
			trial.stopReason = response.stopReason;
			if (response.responseModel) trial.responseModel = response.responseModel;
			assert.equal(response.provider, selection.provider, "Unexpected response provider");
			assert.equal(response.model, selection.id, "Unexpected response model");
			assert.ok(response.stopReason === "stop", response.errorMessage ?? `Incomplete response: ${response.stopReason}`);
			assert.ok(response.content.every((block) => block.type !== "toolCall"), "Unexpected tool call");
			const last = session.messages.at(-1);
			assert.ok(last?.role === "assistant" && last.stopReason === "stop", "SDK did not settle with an assistant answer");
			trial.answer = contentText(last.content);
			trial.verdict = score(fixture, trial.answer);
		} finally {
			try {
				await session.abort();
			} finally {
				try {
					await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
				} finally {
					session.dispose();
					const response = await result?.catch(() => undefined);
					if (live && trial.requests) {
						trial.estimatedUsd = usageCost(response?.usage);
						if (response) trial.totalTokens = response.usage.totalTokens;
					}
				}
			}
		}
		assert.deepEqual(errors, [], "Extension lifecycle failed");
	} finally {
		await runtime.settleCredentialWrites();
	}
}

export async function evaluate(model?: Selection) {
	const live = model !== undefined;
	const selection = model ?? OFFLINE;
	const trials: Trial[] = [];
	const started = performance.now();
	await withEvalWorkspace(model, async (root, cwd) => {
		for (const fixture of CASES) {
			for (const arm of ARMS) {
				const trial: Trial = { caseId: fixture.id, arm, expected: fixture.expected, requests: 0,
					personaPrompt: null, status: "error", estimatedUsd: live ? 0 : null, durationMs: 0 };
				const start = performance.now();
				try {
					await runTrial(cwd, join(root, `${fixture.id}-${arm}`), trial, fixture, selection, live);
					trial.status = trial.verdict === "accepted" ? "accepted" : "rejected";
				} catch (error) {
					delete trial.verdict; // A lifecycle failure is not a quality result.
					trial.error = (error instanceof Error ? error.message : String(error)).slice(0, 1000);
				}
				trial.durationMs = Math.round(performance.now() - start);
				trials.push(trial);
			}
		}
	});
	return {
		suite: SUITE, mode: live ? "live" : "offline-smoke", model: `${selection.provider}/${selection.id}`,
		host: { pi: VERSION, node: process.version, platform: process.platform },
		elapsedMs: Math.round(performance.now() - started),
		controls: scorerControls(), trials,
		comparison: compareOutcomes(CASES.map(({ id }) => ({
			baseline: trials.find(t => t.caseId === id && t.arm === "plain")!,
			candidate: trials.find(t => t.caseId === id && t.arm === "persona-direct")!,
		}))),
		arms: { plain: summarize(trials.filter((trial) => trial.arm === "plain")),
			"persona-direct": summarize(trials.filter((trial) => trial.arm === "persona-direct")) },
	};
}

export function exitCode(report: Awaited<ReturnType<typeof evaluate>>): number {
	if (report.trials.some((trial) => trial.status === "error") || report.controls.falseAccepts || report.controls.falseRejections) return 1;
	return report.trials.some((trial) => trial.status === "rejected") ? 2 : 0;
}

if (import.meta.main) {
	try {
		const args = process.argv.slice(2);
		if (args.length === 1 && args[0] === "--help") console.log(`${USAGE}\nDefault: local SDK smoke. --recovery: offline claim and citation changes from one checkpoint. --review: solo and paired review, with and without clause IDs. --workflows: matched project tasks with tools and bundled profiles. --challenges: linked files, stale evidence and skill conflicts. --feedback: paired synthetic tool receipts. --feedback-recovery: execute a trusted baseline extension and this checkout on matched file repairs. --model opts into billable provider inference.\nPi may refresh an explicit auth file in place.`);
		else if (args.length === 1 && args[0] === "--recovery") {
			const { recoveryEval } = await import("./lib/recovery-eval.ts");
			console.log(JSON.stringify(await recoveryEval(), null, 2));
		} else if (args[0] === "--workflows" || args[0] === "--challenges") {
			const panel = args[0] === "--challenges" ? "challenges" : "workflows";
			const report = await (await import("./lib/workflow-eval.ts")).workflowEval(parseModel(args.slice(1)), panel);
			console.log(JSON.stringify(report, null, 2));
			process.exitCode = report.exitCode;
		} else if (args[0] === "--feedback-recovery") {
			assert.ok(args[1] && !args[1].startsWith("-"), "Expected a trusted baseline checkout");
			const report = await (await import("./lib/feedback-recovery.ts")).recoveryPairs(args[1], parseModel(args.slice(2)));
			console.log(JSON.stringify(report, null, 2));
			process.exitCode = report.exitCode;
		} else if (args[0] === "--feedback") {
			const report = await (await import("./lib/feedback-eval.ts")).feedbackEval(parseModel(args.slice(1)));
			console.log(JSON.stringify(report, null, 2));
			process.exitCode = report.exitCode;
		} else if (args[0] === "--review") {
			const report = await (await import("./lib/reviewer-eval.ts")).reviewerEval(parseModel(args.slice(1)));
			console.log(JSON.stringify(report, null, 2));
			process.exitCode = report.exitCode;
		} else {
			const report = await evaluate(parseModel(args));
			console.log(JSON.stringify(report, null, 2));
			process.exitCode = exitCode(report);
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
}
