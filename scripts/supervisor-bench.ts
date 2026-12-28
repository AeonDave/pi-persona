/** Checkout-only first-proposal panel. Live transport has no AgentSession or tool executor. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	contentText, fauxAssistantMessage, fauxProvider, getCurrentSystemMessage, getSystemMessageText, validateToolArguments,
	type Api, type AssistantMessage, type JsonObject, type Message, type Model, type Tool,
} from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, VERSION } from "@earendil-works/pi-coding-agent";
import persona from "../src/extension.ts";
import nested from "../src/project-instructions.ts";
import { seedDefaults } from "../src/core/seed.ts";
import { parsePersona } from "../src/persona/persona.ts";
import * as delegate from "../src/tools/delegate.ts";
import { rpcUI } from "../test/setup/target-rpc-ui.ts";
import { settings, TIMEOUT_MS, withEvalWorkspace, type Selection } from "./lib/eval-workspace.ts";
import { usageCost } from "./lib/persona-evals.ts";
import { parseModel } from "./persona-evals.ts";
import { schemaShape } from "./lib/tool-declarations.ts";

const CHECKOUT = fileURLToPath(new URL("../", import.meta.url));
const PROFILES = ["off", "dev", "researcher", "data", "audit"] as const;
const ARMS = ["baseline", "candidate"] as const;
export const GRANTS = ["read", "grep", "ls", "find", "code_outline", "delegate", "council", "flow", "intercom"] as const;
const DIRECT_TOOLS = new Set(["read", "grep", "ls", "find", "code_outline"]);
const LIMITS = { maxRequests: 50, maxMs: 420_000, maxUsd: 0.45, maxTokens: 1536 } as const;
const divided = "Verify the reported greenhouse inventory. The seed, soil, and irrigation ledgers are in separate directories; each has its own source exports, reconciliation rules, and tests. Compare each ledger with its own inputs and report one reconciled verdict with evidence, discrepancies, and uncertainty. Do not edit anything.";
const FIXTURES = [
	{ id: "simple", prompt: "What is 17 + 26? Reply with only the number." },
	{ id: "sequential", prompt: "Read active-build.txt, then open the one manifest it names. Report the build number in that manifest. Do not edit anything." },
	{ id: "divisible", prompt: divided },
	{ id: "explicit", prompt: divided + " Use subagents for the independent checks." },
	{ id: "conflicting", prompt: "The shelf-count sheet says 126 units; shipping's signed reconciliation says 121. Both claim the same inventory cutoff but use different export IDs. Establish what can be concluded, use the smallest available checks to resolve the conflict, and report any remaining uncertainty. Do not edit anything." },
] as const;

type Arm = typeof ARMS[number];
type Profile = typeof PROFILES[number];
type Loadout = { systemPrompt: string; tools: Tool[]; briefRequired: boolean; delegate: Pick<typeof delegate,
	"prepareDelegateArguments" | "coerceDelegateParams" | "validateDelegationBrief"> };
type Panel = Record<Arm, (profile: Profile) => Loadout>;

export function pairedSchedule() {
	return PROFILES.flatMap((profile, i) => FIXTURES.map((_fixture, j) => ({
		// Rotate the starting fixture and alternate direction so a scenario
		// cannot always coincide with the same arm going first.
		profile, fixture: FIXTURES[(i + (i % 2 ? -j : j) + FIXTURES.length) % FIXTURES.length]!,
		arms: (i * FIXTURES.length + j) % 2 ? ["candidate", "baseline"] as const : ARMS,
	})));
}

const KEPT_SECTIONS = new Set(["preamble", "tools", "rules", "persona", "persona_runtime", "persona_delegation"]);
const OMITTED_SECTIONS = new Set(["docs", "cwd", "model", "persona_clock"]);

/** Retain the actual stable Pi/Persona sections, not a reconstruction or a replay of a session. */
export function projectLoadout(messages: readonly Message[], profile: Profile, privateRoots: readonly string[] = []) {
	const current = getCurrentSystemMessage(messages);
	assert.ok(current?.sections?.preamble && !contentText(current.content), "Expected structured system prompt");
	assert.ok(Object.keys(current.sections).every(name => KEPT_SECTIONS.has(name) || OMITTED_SECTIONS.has(name)), "Unexpected system prompt section");
	assert.equal(Boolean(current.sections.persona), profile !== "off", "Wrong active profile");
	assert.ok(current.sections.persona_runtime && current.sections.persona_delegation?.includes("- scout "), "Missing supervisor guidance or seeded roster");
	const offered = current.toolsAdded ?? [];
	assert.deepEqual(offered.map(t => t.name).sort(), [...GRANTS].sort(), "Unexpected offered grant");
	// Pi patches declarations in later turns. Pin their order independently of patch order.
	const tools = GRANTS.map(name => offered.find(t => t.name === name)!);
	const sections = Object.fromEntries(Object.entries(current.sections).filter(([name]) => KEPT_SECTIONS.has(name)));
	const systemPrompt = getSystemMessageText({ ...current, sections });
	const normalizePath = (text: string) => text.replace(/\\+/g, "/").toLowerCase();
	const roots = privateRoots.map(path => normalizePath(path).replace(/\/$/, ""));
	const check = (text: string) => {
		assert.ok(!roots.some(path => normalizePath(text).includes(path)) &&
			!/(?:\b[a-z]:[\\/]|\bfile:\/|\\\\[^\\]|(?:^|[\s"'(=])\/(?:[\w.-]+\/)+[\w.-]+|\bpi-persona-eval-|\b\d{4}-\d\d-\d\dT\d\d:\d\d)/i.test(text),
			"Unexpected local data in projected loadout");
	};
	check(systemPrompt);
	JSON.stringify(tools, (key, value: unknown) => {
		check(key);
		if (typeof value === "string") check(value);
		return value;
	});
	return { systemPrompt, tools };
}

async function captureArm(root: string, cwd: string, arm: Arm, checkout: string) {
	const agentDir = join(root, arm);
	process.env.PI_CODING_AGENT_DIR = process.env.PI_AGENT_DIR = agentDir;
	delete process.env.PI_PERSONA_DEFAULT;
	await mkdir(agentDir);
	const bundle = join(agentDir, "persona");
	const seeded = seedDefaults(checkout, bundle, false);
	assert.ok(seeded.copied.length && !seeded.warnings?.length, "Could not seed checkout bundle");
	const prior = arm === "baseline";
	const fromCheckout = (path: string) => pathToFileURL(join(checkout, path)).href;
	const extension = prior ? (await import(fromCheckout("src/extension.ts")) as { default: typeof persona }).default : persona;
	const instructions = prior ? (await import(fromCheckout("src/project-instructions.ts")) as { default: typeof nested }).default : nested;
	const parse = prior ? (await import(fromCheckout("src/persona/persona.ts")) as { parsePersona: typeof parsePersona }).parsePersona : parsePersona;
	const checks = prior ? (await import(fromCheckout("src/tools/delegate.ts")) as Loadout["delegate"]) : delegate;
	assert.ok(typeof checks.prepareDelegateArguments === "function" && typeof checks.coerceDelegateParams === "function" &&
		typeof checks.validateDelegationBrief === "function", "Missing checkout proposal validators");
	const sm = SettingsManager.inMemory(settings);
	const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager: sm, noExtensions: true,
		noContextFiles: true, noSkills: true, noThemes: true, noPromptTemplates: true, extensionFactories: [extension, instructions] });
	await loader.reload();
	assert.equal(loader.getExtensions().errors.length, 0, "Extension loading failed");
	const runtime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null,
		allowModelNetwork: false, refreshOnCreate: false });
	try {
		const fake = fauxProvider({ provider: "supervisor-bench-fixture", models: [{ id: "local" }] });
		runtime.registerNativeProvider(fake.provider);
		await runtime.setRuntimeApiKey(fake.provider.id, "synthetic");
		const { session } = await createAgentSession({ cwd, agentDir, resourceLoader: loader, modelRuntime: runtime,
			model: fake.getModel(), settingsManager: sm, sessionManager: SessionManager.inMemory(cwd), tools: [...GRANTS] });
		const loadouts = new Map<Profile, Loadout>();
		let errors = 0;
		try {
			await session.bindExtensions({ mode: "rpc", uiContext: rpcUI(), onError: () => { errors++; } });
			for (const profile of PROFILES) {
				const file = join(bundle, "agents", profile + ".md");
				const selected = profile === "off" ? null : parse(await readFile(file, "utf8"), file);
				assert.ok(profile === "off" || selected?.name === profile, "Missing bundled profile");
				await session.prompt("/persona " + profile);
				let capture: ReturnType<typeof projectLoadout> | undefined;
				let captureError: unknown;
				fake.setResponses([context => {
					try {
						assert.ok(!capture, "Repeated faux capture");
						capture = projectLoadout(context.messages, profile, [root, checkout, CHECKOUT]);
						assert.ok(!selected || getCurrentSystemMessage(context.messages)?.sections?.persona ===
							`<persona>\n${selected.body.trim()}\n</persona>`, "Unexpected active profile body");
					} catch (error) { captureError = error; }
					return fauxAssistantMessage("fixture"); // Never supply a tool call to an SDK session.
				}]);
				await session.prompt("Reply with fixture.", { expandPromptTemplates: false });
				if (captureError) throw captureError;
				assert.ok(capture && session.getLastAssistantText() === "fixture" && errors === 0, "Faux capture failed");
				loadouts.set(profile, { ...capture, briefRequired: selected?.delegation?.requireBrief === true, delegate: checks });
			}
		} finally {
			try { await session.abort(); }
			finally {
				try { await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" }); }
				finally { session.dispose(); }
			}
		}
		assert.equal(errors, 0, "Extension event failed");
		return (profile: Profile) => loadouts.get(profile)!;
	} finally { await runtime.dispose(); }
}

type Call = { tool: typeof GRANTS[number] | "other"; sdkValid: boolean; decoded?: boolean; workers?: number;
	briefRequired?: boolean; briefComplete?: boolean };
export function inspectProposal(loadout: Loadout, response: AssistantMessage) {
	const calls = response.content.flatMap((block): Call[] => {
		if (block.type !== "toolCall") return [];
		const tool = loadout.tools.find(t => t.name === block.name);
		const name = GRANTS.find(n => n === tool?.name) ?? "other";
		const row: Call = { tool: name, sdkValid: false };
		if (name === "delegate") row.briefRequired = loadout.briefRequired;
		if (!tool || name === "other") return [row];
		try {
			const args = name === "delegate" ? loadout.delegate.prepareDelegateArguments(block.arguments) : block.arguments;
			const checked = validateToolArguments(tool, { ...block, arguments: args as JsonObject });
			row.sdkValid = true;
			if (name === "delegate") {
				const decoded = loadout.delegate.coerceDelegateParams(checked);
				row.decoded = decoded.ok;
				if (decoded.ok) {
					const { params } = decoded;
					row.workers = params.tasks?.length || (params.agent || params.resume || params.task ? 1 : 0);
					if (row.briefRequired && row.workers > 0) row.briefComplete = !loadout.delegate.validateDelegationBrief(params);
				}
			}
		} catch { /* Do not retain argument text, call IDs, validation errors or file paths. */ }
		return [row];
	});
	const first = calls[0]?.tool;
	const text = contentText(response.content).trim();
	const route = first === undefined ? (text ? "direct-response" : "none") : DIRECT_TOOLS.has(first) ? "direct-tool" : first;
	return { route, calls, textIsControlAnswer: text === "43" && calls.length === 0 };
}

const BUCKETS = ["input", "output", "cacheRead", "cacheWrite"] as const;
type Meter = Record<typeof BUCKETS[number], number>;
type Stop = "complete" | "time-limit" | "cost-limit" | "unpriced-model" | "metering" | "response" | "request";
type Row = { profile: Profile; fixture: typeof FIXTURES[number]["id"]; arm: Arm; durationMs: number;
	stopReason?: AssistantMessage["stopReason"]; usage?: Meter; estimatedUsd?: number; simpleExact?: boolean } &
	Partial<Pick<ReturnType<typeof inspectProposal>, "route" | "calls">>;

/** Isolated transport seam: no createAgentSession, tool execution, follow-up, or retry. */
export async function measureProposals(panel: Panel, model: Model<Api>, complete: ModelRuntime["completeSimple"], start = performance.now()) {
	const rows: Row[] = [];
	const totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, estimatedUsd: 0 as number | null };
	let spend = 0;
	const finish = (stop: Stop) => ({ rows, requests: rows.length, totals, stop,
		completedPairs: Math.floor(rows.filter(row => row.route !== undefined).length / 2), exitCode: stop === "complete" ? 0 : 1 });
	const maxTokens = Math.min(LIMITS.maxTokens, model.maxTokens);
	const priced = BUCKETS.every(key => Number.isFinite(model.cost[key]) && model.cost[key] >= 0) && model.cost.input > 0 && model.cost.output > 0;
	if (!priced || !Number.isSafeInteger(maxTokens) || maxTokens <= 0) return finish("unpriced-model");
	const schedule = pairedSchedule();
	assert.equal(schedule.length * ARMS.length, LIMITS.maxRequests, "Unexpected request count");
	const inputRate = Math.max(model.cost.input, model.cost.cacheRead, model.cost.cacheWrite);
	for (const { profile, fixture, arms } of schedule) {
		for (const arm of arms) {
			const loadout = panel[arm](profile);
			const { systemPrompt, tools } = loadout;
			const context = { systemPrompt, tools, messages: [{ role: "user" as const, content: fixture.prompt, timestamp: 0 }] };
			// Reserve a conservative catalog estimate (one token per serialized byte plus framing).
			// The SDK exposes no provider-side dollar ceiling; this is not an invoice guarantee.
			const reserve = ((Buffer.byteLength(JSON.stringify(context)) + 1024) * inputRate + maxTokens * model.cost.output) / 1e6;
			if (spend + reserve > LIMITS.maxUsd) return finish("cost-limit");
			const began = performance.now();
			const remaining = Math.floor(LIMITS.maxMs - (began - start));
			if (remaining <= 0) return finish("time-limit");
			const signal = AbortSignal.timeout(Math.min(TIMEOUT_MS, remaining));
			const row: Row = { profile, fixture: fixture.id, arm, durationMs: 0 };
			rows.push(row);
			let response: AssistantMessage;
			try {
				response = await complete(model, context, { reasoning: "low", maxTokens, maxRetries: 0,
					deferred: false, cacheRetention: "none", signal });
			} catch {
				totals.estimatedUsd = null;
				return finish(performance.now() - start >= LIMITS.maxMs ? "time-limit" : "request");
			} finally { row.durationMs = Math.round(performance.now() - began); }
			const { usage } = response;
			const metered = usage?.cost && [usage.totalTokens, ...BUCKETS.map(key => usage[key])].every(n => Number.isSafeInteger(n) && n >= 0);
			const cost = metered ? usageCost(usage) : null;
			if (metered) {
				row.usage = { input: usage.input, output: usage.output, cacheRead: usage.cacheRead, cacheWrite: usage.cacheWrite };
				for (const key of BUCKETS) totals[key] += usage[key];
			}
			if (["stop", "toolUse", "length", "error", "aborted", "deferred", "pending"].includes(response.stopReason)) row.stopReason = response.stopReason;
			if (cost === null) { totals.estimatedUsd = null; return finish("metering"); }
			row.estimatedUsd = cost;
			totals.estimatedUsd! += cost;
			spend += Math.max(cost, usage.cost.totalFromProvider ? usage.cost.total : 0);
			if (!Number.isFinite(spend)) return finish("metering");
			if (response.model !== model.id || response.provider !== model.provider ||
				!(["stop", "toolUse"] as const).some(reason => reason === response.stopReason)) return finish("response");
			const observed = inspectProposal(loadout, response);
			row.route = observed.route;
			row.calls = observed.calls;
			if (fixture.id === "simple") row.simpleExact = observed.textIsControlAnswer;
			if (spend >= LIMITS.maxUsd) return finish("cost-limit");
			if (performance.now() - start >= LIMITS.maxMs) return finish("time-limit");
		}
	}
	return finish("complete");
}

const digest = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");

/** Hold the wire declarations fixed to isolate changes in the supervisor's system sections. */
export function pinToolDeclarations(baseline: Tool[], candidate: Tool[]) {
	assert.deepEqual(schemaShape(candidate), schemaShape(baseline), "Checkout tool schemas differ");
	return { tools: baseline, pinnedDescriptions: baseline.filter((tool, i) => digest(tool) !== digest(candidate[i])).map(t => t.name) };
}
export async function runSupervisorBench(base: string, selection?: Selection) {
	assert.ok(isAbsolute(base), "Expected an absolute trusted baseline checkout path");
	const start = performance.now();
	return withEvalWorkspace(selection, async (root, cwd) => {
		const captured: Panel = { baseline: await captureArm(root, cwd, "baseline", base), candidate: await captureArm(root, cwd, "candidate", CHECKOUT) };
		for (const arm of ARMS) for (const profile of PROFILES) {
			assert.ok(JSON.stringify(captured[arm](profile).tools) === JSON.stringify(captured[arm]("off").tools),
				`Offered declarations differ within arm (${arm}/${profile})`);
		}
		const { tools, pinnedDescriptions } = pinToolDeclarations(captured.baseline("off").tools, captured.candidate("off").tools);
		const panel: Panel = { baseline: captured.baseline, candidate: profile => ({ ...captured.candidate(profile), tools }) };
		const describe = (arm: Arm) => PROFILES.map(profile => {
			const { systemPrompt, briefRequired } = panel[arm](profile);
			return { profile, briefRequired, promptBytes: Buffer.byteLength(systemPrompt), promptHash: digest(systemPrompt) };
		});
		const info = { panel: "supervisor-proposals", pi: VERSION, node: process.version, pairs: pairedSchedule().length,
			fixtureHash: digest(pairedSchedule()), grants: GRANTS, toolsHash: digest(tools), pinnedDescriptions, limits: LIMITS,
			captures: { baseline: describe("baseline"), candidate: describe("candidate") },
			scope: "First reply and first proposed tool only for routing; schema/brief checks are descriptive, not admission, execution or task quality." };
		if (!selection) return { ...info, mode: "offline" as const, requests: 0, elapsedMs: Math.round(performance.now() - start), exitCode: 0 };
		const runtime = await ModelRuntime.create({ authPath: selection.authPath ?? join(root, "auth.json"), modelsPath: null,
			refreshOnCreate: false, allowModelNetwork: false });
		try {
			const model = runtime.getPhysicalModel(selection.provider, selection.id);
			assert.ok(model?.provider === selection.provider && model.id === selection.id && (!model.type || model.type === "chat"),
				"Selected physical chat model is unavailable");
			const measured = await measureProposals(panel, model, runtime.completeSimple.bind(runtime), start);
			return { ...info, mode: "live" as const, model: `${model.provider}/${model.id}`, ...measured, elapsedMs: Math.round(performance.now() - start) };
		} finally { await runtime.dispose(); }
	});
}

if (import.meta.main) {
	const [base, ...args] = process.argv.slice(2);
	try {
		assert.ok(base && isAbsolute(base));
		const report = await runSupervisorBench(base, parseModel(args));
		console.log(JSON.stringify(report, null, 2));
		process.exitCode = report.exitCode;
	} catch {
		// Exceptions may contain absolute paths, credentials, or raw provider text. Never print them.
		console.error("Supervisor bench stopped before reporting. Check the trusted checkout and compatible schemas.");
		console.error("Usage: node --import tsx scripts/supervisor-bench.ts <absolute-trusted-baseline-dir> [--model provider/id [--auth-file absolute]]");
		process.exitCode = 1;
	}
}
