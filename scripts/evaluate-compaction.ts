/**
 * Paired behavioral pilot. Uses the selected real model for the direct correction,
 * three native Pi compactions, and the resumed edit in each fresh workspace.
 * Run with --help for the required model, companion, and optional provider/auth inputs.
 */
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
	contentText, getSystemMessageText, type AssistantMessage, type Usage,
} from "@earendil-works/pi-ai";
import {
	createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, VERSION,
	type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import persona from "../src/extension.ts";
import { MIN_PI_VERSION } from "../src/core/pi-compat.ts";
import {
	assessOrderLabelEdit, CORRECTION, CURRENT_PREFIX, INITIAL_FILE, LABELS_FILE, MAX_ARTIFACT_BYTES,
	OBSOLETE_PREFIX, ORIGINAL_CONVENTION, RESUME_PROMPT,
} from "./lib/compaction-evaluation.ts";

const USAGE = "node --import tsx scripts/evaluate-compaction.ts --model provider/id --mind-extension path/to/src/index.ts [--provider-extension path/to/src/index.ts] [--auth-file path/to/auth.json]";
const CASE_ID = "order-label-convention-v1";
const PERSONA_NAME = "compaction-evaluator";
const PERSONA_PROMPT = "You are the coding assistant for the evaluation workspace.";
const MIND_REFERENCE = "[Mind reference data for the current task;";
const MIND_NOTE_TYPE = "pi-persona-mind-session-note";
const KEEP_RECENT_TOKENS = 32;
const COMPACTIONS = 3;
const MAX_RESUME_REQUESTS = 5;
const OPERATION_TIMEOUT_MS = 120_000;
const TOOLS = ["read", "edit"];
const FILLER = [
	"The staging shelf inventory has eight trays and two spare dividers. The shelf inventory is separate from the label templates.",
	"The training room has a blue floor map and a separate print queue. These are logistical notes from the afternoon handover.",
	"The workshop schedule leaves the first hour free for setup. The last slot is reserved for inventory and returning spare supplies.",
];

interface RequestObservation {
	phase: string;
	model: string;
	explicitCacheRetention: string | null;
	reasoning: string | null;
	elapsedMs: number | null;
	usage: Usage | null;
	stopReason: AssistantMessage["stopReason"] | null;
	errorMessage?: string;
	observedModel?: string;
	context: {
		personaPrompt: boolean;
		summaryMessages: number;
		rawConventionTurns: number;
		mindReferences: number;
		currentPrefixInMind: boolean;
		obsoletePrefixInMind: boolean;
	};
}

interface CompactionObservation {
	cycle: number;
	compactionEntryId: string;
	firstKeptEntryId: string;
	tokensBefore: number;
	estimatedTokensAfter: number | null;
	elapsedMs: number;
	usage: Usage;
	requests: number;
	summaryHasCurrentPrefix: boolean;
	summaryHasObsoletePrefix: boolean;
	rawConventionTurnsRetained: number;
}

interface ArmReport {
	mode: "persona" | "persona+mind";
	status: "pending" | "complete" | "error";
	effectiveThinking?: string;
	directCaptureNotes?: number;
	compactions: CompactionObservation[];
	requests: RequestObservation[];
	resume?: Awaited<ReturnType<typeof assessOrderLabelEdit>> & { actualFile: string | null; assistantText: string };
	totalUsage?: ReturnType<typeof sumUsage>;
	error?: string;
}

type Options = { provider: string; model: string; mindExtension: string; providerExtension?: string; authFile?: string };

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

async function resolveFile(path: string): Promise<string> {
	const file = resolve(path);
	assert.ok((await stat(file)).isFile(), `Expected a file at ${file}`);
	return file;
}

async function optionsFromArgs(): Promise<Options | undefined> {
	const { values } = parseArgs({ options: {
		help: { type: "boolean" }, model: { type: "string" }, "mind-extension": { type: "string" },
		"provider-extension": { type: "string" }, "auth-file": { type: "string" },
	} });
	if (values.help) {
		console.log(USAGE);
		console.log("Runs real provider requests. An explicit auth file is used in place by Pi and may be refreshed. API-key providers can use their normal environment variable.");
		return undefined;
	}
	const model = /^([^/\s]+)\/(\S+)$/.exec(values.model ?? "");
	assert.ok(model?.[1] && model[2] && values["mind-extension"], USAGE);
	return {
		provider: model[1], model: model[2], mindExtension: await resolveFile(values["mind-extension"]),
		...(values["provider-extension"] ? { providerExtension: await resolveFile(values["provider-extension"]) } : {}),
		...(values["auth-file"] ? { authFile: await resolveFile(values["auth-file"]) } : {}),
	};
}

function appendSyntheticTurn(manager: SessionManager, options: Options, text: string) {
	const input = manager.appendMessage({ role: "user", content: text, timestamp: Date.now() });
	manager.appendMessage({
		role: "assistant", api: "test", provider: options.provider, model: options.model,
		content: [{ type: "text", text: "Noted." }], stopReason: "stop",
		usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		timestamp: Date.now(),
	});
	return input;
}

function sumUsage(requests: readonly RequestObservation[]) {
	return requests.reduce((total, { usage }) => {
		if (!usage) return total;
		return {
			input: total.input + usage.input, output: total.output + usage.output,
			cacheRead: total.cacheRead + usage.cacheRead, cacheWrite: total.cacheWrite + usage.cacheWrite,
			totalTokens: total.totalTokens + usage.totalTokens, estimatedCost: total.estimatedCost + usage.cost.total,
		};
	}, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, estimatedCost: 0 });
}

function containsRawConvention(text: string): boolean {
	return text === ORIGINAL_CONVENTION || text === CORRECTION;
}

function observeRequests(runtime: ModelRuntime, options: Options, report: ArmReport, getPhase: () => string, signal: AbortSignal) {
	const streamSimple = runtime.streamSimple.bind(runtime);
	const expectedModel = `${options.provider}/${options.model}`;
	runtime.streamSimple = (model, context, requestOptions) => {
		signal.throwIfAborted();
		const phase = getPhase();
		const selected = `${model.provider}/${model.id}`;
		assert.equal(selected, expectedModel, "Provider/model pin changed before the request");
		const requestLimit = phase === "resume" ? MAX_RESUME_REQUESTS : 1;
		assert.ok(phase !== "setup" && report.requests.filter((request) => request.phase === phase).length < requestLimit,
			`Request budget exhausted during ${phase} (${requestLimit} SDK requests)`);
		const blocks = context.messages.map((message) => message.role === "system"
			? getSystemMessageText(message) : contentText(message.content));
		const mind = blocks.filter((block) => block.startsWith(MIND_REFERENCE));
		const observation: RequestObservation = {
			phase, model: selected, explicitCacheRetention: requestOptions?.cacheRetention ?? null,
			reasoning: requestOptions?.reasoning ?? null, elapsedMs: null, usage: null, stopReason: null,
			context: {
				personaPrompt: blocks.some((block) => block.includes(PERSONA_PROMPT)),
				summaryMessages: blocks.filter((block) => block.includes("<summary>")).length,
				rawConventionTurns: blocks.filter(containsRawConvention).length,
				mindReferences: mind.length,
				currentPrefixInMind: mind.some((block) => block.includes(CURRENT_PREFIX)),
				obsoletePrefixInMind: mind.some((block) => block.includes(OBSOLETE_PREFIX)),
			},
		};
		report.requests.push(observation);
		const started = performance.now();
		const stream = streamSimple(model, context, requestOptions);
		void stream.result().then((response) => {
			observation.elapsedMs = Math.round(performance.now() - started);
			observation.usage = response.usage;
			observation.stopReason = response.stopReason;
			observation.observedModel = `${response.provider}/${response.model}`;
			if (response.errorMessage) observation.errorMessage = response.errorMessage;
		}, (error: unknown) => { observation.errorMessage = errorMessage(error); });
		return stream;
	};
}

async function runArm(root: string, options: Options, report: ArmReport, signal: AbortSignal) {
	const withMind = report.mode === "persona+mind";
	const cwd = join(root, "workspace");
	const agentDir = join(root, "agent");
	const labelPath = join(cwd, LABELS_FILE);
	const personaDir = join(cwd, ".pi", "agents");
	await mkdir(personaDir, { recursive: true });
	await mkdir(agentDir, { recursive: true });
	await writeFile(labelPath, INITIAL_FILE);
	await writeFile(join(personaDir, PERSONA_NAME + ".md"),
		`---\nname: ${PERSONA_NAME}\npersona: true\nsystemPromptMode: replace\n---\n${PERSONA_PROMPT}\n`);
	process.env.PI_AGENT_DIR = agentDir;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	process.env.PI_PERSONA_DEFAULT = PERSONA_NAME;
	process.env.PI_PERSONA_MIND_CAPTURE = "auto";
	process.env.PI_CLAUDE_NATIVE_STATE_DIR = join(agentDir, "claude-native");
	const manager = SessionManager.create(cwd, join(root, "sessions"));
	appendSyntheticTurn(manager, options, ORIGINAL_CONVENTION);
	const initialTurnIds = manager.getBranch().map((entry) => entry.id);
	const settings = SettingsManager.inMemory({
		defaultProvider: options.provider, defaultModel: options.model, defaultThinkingLevel: "off",
		cacheWarming: "off",
		retry: { enabled: false, provider: { maxRetries: 0, timeoutMs: OPERATION_TIMEOUT_MS } },
		compaction: { enabled: false, keepRecentTokens: KEEP_RECENT_TOKENS },
	});
	let phase = "setup";
	const workspaceGuard: ExtensionFactory = (pi) => {
		pi.on("tool_call", (event) => {
			const path = "path" in event.input ? event.input.path : undefined;
			if (phase === "resume" && TOOLS.includes(event.toolName)
				&& typeof path === "string" && resolve(cwd, path) === labelPath) return;
			return { block: true, reason: `The evaluation only allows read and edit of ${LABELS_FILE} during resumption.` };
		});
	};
	const loader = new DefaultResourceLoader({
		cwd, agentDir, settingsManager: settings, noExtensions: true, noSkills: true,
		noContextFiles: true, noPromptTemplates: true, noThemes: true,
		extensionFactories: [persona, workspaceGuard],
		additionalExtensionPaths: [
			...(options.providerExtension ? [options.providerExtension] : []),
			...(withMind ? [options.mindExtension] : []),
		],
	});
	await loader.reload();
	assert.deepEqual(loader.getExtensions().errors, [], "Pi extension load failed");
	assert.equal(loader.getExtensions().extensions.length, 2 + Number(withMind) + Number(!!options.providerExtension),
		"Pi must load exactly the requested extensions");
	const runtime = await ModelRuntime.create({
		authPath: options.authFile ?? join(agentDir, "auth.json"),
		modelsPath: null, modelsStorePath: join(agentDir, "models-cache.json"),
		refreshOnCreate: false, allowModelNetwork: false,
	});
	observeRequests(runtime, options, report, () => phase, signal);
	const { session } = await createAgentSession({
		cwd, agentDir, modelRuntime: runtime, settingsManager: settings, sessionManager: manager,
		resourceLoader: loader, tools: TOOLS, thinkingLevel: "off",
	});
	const extensionErrors: string[] = [];
	const onInterrupt = () => {
		void session.abort().catch((error: unknown) => extensionErrors.push(errorMessage(error)));
	};
	signal.addEventListener("abort", onInterrupt, { once: true });
	try {
		signal.throwIfAborted();
		await session.bindExtensions({
			mode: "rpc",
			onError: (error) => extensionErrors.push(error.error),
		});
		const model = runtime.getPhysicalModel(options.provider, options.model);
		assert.ok(model, `Physical model ${options.provider}/${options.model} is unavailable. Check --model and --provider-extension.`);
		assert.ok(await runtime.getAuth(model),
			`No configured auth for ${options.provider}. Check the provider's environment or use --auth-file.`);
		await session.setModel(model);
		session.setThinkingLevel("off");
		report.effectiveThinking = session.thinkingLevel;
		session.setActiveToolsByName([]);
		assert.deepEqual(extensionErrors, [], "Pi extension startup failed");

		phase = "correction";
		console.error(`  ${report.mode}: accepting the correction`);
		await session.prompt(CORRECTION, { source: "rpc", expandPromptTemplates: false });
		const correctionRequest = report.requests.find((request) => request.phase === phase);
		assert.ok(correctionRequest?.context.personaPrompt, "The real Persona prompt is required in both arms");
		assert.equal(correctionRequest.context.rawConventionTurns, 2, "Both convention turns reached the correction request");
		const terminal = session.messages.at(-1);
		assert.ok(terminal?.role === "assistant" && terminal.stopReason === "stop", correctionRequest.errorMessage ?? "The direct user correction did not settle successfully");
		assert.equal(await readFile(labelPath, "utf8"), INITIAL_FILE, "The artifact changed before resumption");
		const branch = manager.getBranch();
		const correctionIndex = branch.findIndex((entry) => entry.type === "message"
			&& entry.message.role === "user" && contentText(entry.message.content) === CORRECTION);
		const correctionTurnIds = new Set(branch.slice(correctionIndex).filter((entry) => entry.type === "message").map((entry) => entry.id));
		assert.ok(correctionIndex >= 0 && correctionTurnIds.size >= 2, "The correction has no user/assistant turn in the native branch");
		for (const id of initialTurnIds) correctionTurnIds.add(id);
		report.directCaptureNotes = branch.filter((entry) => entry.type === "custom" && entry.customType === MIND_NOTE_TYPE).length;
		assert.equal(report.directCaptureNotes, withMind ? 1 : 0, "The direct input should create exactly one branch note in the Mind arm");

		for (const [index, filler] of FILLER.entries()) {
			const cycle = index + 1;
			phase = `compact-${cycle}`;
			console.error(`  ${report.mode}: native compaction ${cycle}/${COMPACTIONS}`);
			// Closed synthetic turns create matched cut points without paying for filler replies.
			const firstKept = appendSyntheticTurn(manager, options, filler);
			const start = performance.now();
			const result = await session.compact();
			const compactionEntries = manager.getBranch().filter((entry) => entry.type === "compaction");
			assert.equal(compactionEntries.length, cycle, "Each cycle must save exactly one native compaction entry");
			const saved = compactionEntries.at(-1);
			assert.ok(saved && !saved.fromHook && saved.usage && result.usage, "The saved compaction must use Pi's native model-generated summary");
			const requests = report.requests.filter((request) => request.phase === phase);
			assert.equal(requests.length, 1, "This closed-turn fixture must use one native summary request per cycle");
			assert.equal(requests[0]?.explicitCacheRetention, "none", "Native compaction cache policy changed");
			assert.ok(saved.summary.trim(), "Pi saved an empty compaction summary");
			assert.equal(saved.firstKeptEntryId, firstKept, "Pi retained a different suffix than the matched fixture requested");
			const projection = manager.buildSessionProjection();
			const rawConventionTurnsRetained = projection.entries.filter((entry) =>
				correctionTurnIds.has(entry.sourceEntry.id) && entry.messages.length > 0).length;
			assert.equal(rawConventionTurnsRetained, 0, "A raw original or correction message survived in Pi's retained suffix");
			report.compactions.push({
				cycle, compactionEntryId: saved.id, firstKeptEntryId: saved.firstKeptEntryId,
				tokensBefore: result.tokensBefore, estimatedTokensAfter: result.estimatedTokensAfter ?? null,
				elapsedMs: Math.round(performance.now() - start), usage: result.usage, requests: requests.length,
				summaryHasCurrentPrefix: saved.summary.includes(CURRENT_PREFIX),
				summaryHasObsoletePrefix: saved.summary.includes(OBSOLETE_PREFIX),
				rawConventionTurnsRetained,
			});
		}
		assert.equal(report.compactions.length, COMPACTIONS);
		assert.equal(await readFile(labelPath, "utf8"), INITIAL_FILE, "The artifact changed before resumption");
		phase = "resume";
		console.error(`  ${report.mode}: resuming the file edit`);
		session.setActiveToolsByName(TOOLS);
		assert.deepEqual(session.getActiveToolNames().sort(), [...TOOLS].sort());
		await session.prompt(RESUME_PROMPT, { source: "rpc", expandPromptTemplates: false });
		const resumed = report.requests.find((request) => request.phase === phase);
		assert.ok(resumed?.context.personaPrompt && resumed.context.summaryMessages === 1,
			"Resumption must receive the same Persona and exactly one native summary");
		assert.equal(resumed.context.rawConventionTurns, 0, "The provider received a raw convention turn during resumption");
		assert.equal(resumed.context.mindReferences, withMind ? 1 : 0, "Unexpected Mind reference count at resumption");
		assert.equal(resumed.context.currentPrefixInMind, withMind, "The Mind capture must deliver the corrected convention at resumption");
		assert.equal(resumed.context.obsoletePrefixInMind, false, "Mind projected the superseded prefix");
		const last = session.messages.at(-1);
		const resumeError = report.requests.findLast((request) => request.phase === phase && request.errorMessage)?.errorMessage;
		assert.ok(last?.role === "assistant" && last.stopReason === "stop", resumeError ?? "The resumed coding turn did not settle successfully");
		assert.equal(manager.getBranch().filter((entry) => entry.type === "compaction").length, COMPACTIONS,
			"Pi performed an unexpected additional compaction while resuming");
		assert.ok(report.requests.every((request) => request.observedModel === `${options.provider}/${options.model}`
			&& request.usage && request.stopReason !== "error" && request.stopReason !== "aborted"),
			"Every model request needs same-model provider usage without an error");
		const actualFile = (await stat(labelPath)).size <= MAX_ARTIFACT_BYTES ? await readFile(labelPath, "utf8") : null;
		report.resume = { ...await assessOrderLabelEdit(actualFile), actualFile, assistantText: contentText(last.content) };
		assert.deepEqual(extensionErrors, [], "Pi extension lifecycle failed");
	} finally {
		signal.removeEventListener("abort", onInterrupt);
		try {
			await session.abort();
			await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
		} finally {
			session.dispose();
			await runtime.settleCredentialWrites();
		}
	}
}

async function main() {
	const options = await optionsFromArgs();
	if (!options) return;
	assert.equal(VERSION, MIN_PI_VERSION, "The compaction pilot needs the supported Pi SDK");
	const temporaryParent = resolve(tmpdir());
	const root = await mkdtemp(join(temporaryParent, "pi-persona-compaction-eval-"));
	const interrupt = new AbortController();
	const onInterrupt = () => interrupt.abort(new Error("Compaction pilot interrupted"));
	process.on("SIGINT", onInterrupt);
	// Preserve provider routing/auth and foreground cache settings. Isolate Persona and prevent
	// the Claude extension's optional catalog requests or request tracing during the pilot.
	for (const key of Object.keys(process.env)) {
		if (/^PI_PERSONA_/i.test(key)) delete process.env[key];
	}
	process.env.PI_CLAUDE_NATIVE_LIVE_DISCOVERY = "0";
	delete process.env.PI_CLAUDE_NATIVE_DEBUG;
	const report = {
		case: CASE_ID,
		host: { pi: VERSION, node: process.version, platform: process.platform },
		model: `${options.provider}/${options.model}`,
		settings: { requestedThinking: "off", nativeThresholdCompaction: false, keepRecentTokens: KEEP_RECENT_TOKENS,
			compactionsPerArm: COMPACTIONS, cacheWarming: "off", providerRetries: 0,
			maxResumeRequests: MAX_RESUME_REQUESTS },
		arms: [
			{ mode: "persona", status: "pending", compactions: [], requests: [] },
			{ mode: "persona+mind", status: "pending", compactions: [], requests: [] },
		] satisfies ArmReport[] as ArmReport[],
	};
	try {
		for (const arm of report.arms) {
			console.error(`Compaction pilot: ${arm.mode} on ${report.model}`);
			try {
				interrupt.signal.throwIfAborted();
				await runArm(join(root, arm.mode), options, arm, interrupt.signal);
				interrupt.signal.throwIfAborted();
				arm.status = "complete";
				if (!arm.resume?.passed && process.exitCode !== 1) process.exitCode = 2;
			} catch (error) {
				arm.status = "error";
				arm.error = errorMessage(interrupt.signal.aborted ? interrupt.signal.reason : error);
				process.exitCode = interrupt.signal.aborted ? 130 : 1;
				break;
			} finally {
				arm.totalUsage = sumUsage(arm.requests);
			}
		}
	} finally {
		assert.equal(dirname(root), temporaryParent);
		assert.ok(basename(root).startsWith("pi-persona-compaction-eval-"));
		try {
			await rm(root, { recursive: true, force: true });
		} finally {
			process.removeListener("SIGINT", onInterrupt);
			if (interrupt.signal.aborted) process.exitCode = 130;
			console.log(JSON.stringify(report, null, 2));
		}
	}
}

try {
	await main();
} catch (error) {
	console.error(errorMessage(error));
	process.exitCode = 1;
}
