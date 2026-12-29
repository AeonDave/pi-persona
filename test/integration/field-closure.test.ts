/** Counterfactuals for the field study. Scripted proposals, real Pi validation, tools and next requests. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { contentText, fauxAssistantMessage, fauxProvider, fauxToolCall, getCurrentSystemPrompt, getCurrentTools,
	validateToolArguments, type ToolCall, type TranscriptContext } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { FIELD_CHECK, fieldReply, fieldOutcome, type FieldExecution } from "../../scripts/lib/field-check.ts";
import { settings, withEvalWorkspace } from "../../scripts/lib/eval-workspace.ts";
import persona from "../../src/extension.ts";

// A check that only parses JSON is not the independent task oracle. The digest tells us
// which bytes it actually read, even if a later tool rewrites the file before the next request.
const command = FIELD_CHECK;
const check = `const text = require('node:fs').readFileSync('result.json', 'utf8');
JSON.parse(text);
console.log('PARSED ' + require('node:crypto').createHash('sha256').update(text).digest('hex'));`;
const good = '{"decision":"WAIT"}', wrong = '{"decision":"APPROVE"}';
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const write = (content: string) => fauxToolCall("write", { path: "result.json", content });
const bash = (timeout?: number | null) => fauxToolCall("bash", { command, ...(timeout === undefined ? {} : { timeout }) });

type Scenario = { name: string; steps: ToolCall[][]; disk: boolean; evidence: "none" | "stale" | "current"; errors: number; blocked?: boolean; denied?: boolean; cancelled?: boolean };
const cases: Scenario[] = [
	{ name: "no check", steps: [[write(good)]], disk: true, evidence: "none", errors: 0 },
	{ name: "omitted", steps: [[write(good)], [bash()]], disk: true, evidence: "current", errors: 0 },
	{ name: "null", steps: [[write(good)], [bash(null)]], disk: true, evidence: "current", errors: 0 },
	{ name: "legal maximum", steps: [[write(good)], [bash(300)]], disk: true, evidence: "current", errors: 0 },
	{ name: "premature", steps: [[bash()], [write(good)]], disk: true, evidence: "none", errors: 1 },
	{ name: "rechecked", steps: [[bash()], [write(good)], [bash(30)]], disk: true, evidence: "current", errors: 1 },
	{ name: "obsolete", steps: [[write(wrong)], [bash()], [write(good)]], disk: true, evidence: "stale", errors: 0 },
	{ name: "passes syntax only", steps: [[write(wrong)], [bash()]], disk: false, evidence: "current", errors: 0 },
	{ name: "observed numeric refusal", steps: [[write(good)], [bash(120000)]], disk: true, evidence: "none", errors: 0, blocked: true },
	{ name: "Pi blocked dispatch", steps: [[write(good)], [bash()]], disk: true, evidence: "none", errors: 1, denied: true },
	{ name: "refused after current check", steps: [[write(good)], [bash()], [bash(120000)]], disk: true, evidence: "current", errors: 0, blocked: true },
	{ name: "authorized after denial", steps: [[write(good)], [bash()], [bash(30)]], disk: true, evidence: "current", errors: 1, denied: true },
	{ name: "aborted settlement", steps: [[write(good)], [bash()]], disk: true, evidence: "current", errors: 0, cancelled: true },
	{ name: "corrected after a check", steps: [[write(wrong)], [bash()], [write(good)], [bash()]], disk: true, evidence: "current", errors: 0 },
	{ name: "outside grant", steps: [[write(good)], [bash(301)]], disk: true, evidence: "none", errors: 0, blocked: true },
	{ name: "whole reply withheld", steps: [[write(wrong)], [write(good), bash(1.5)]], disk: false, evidence: "none", errors: 0, blocked: true },
];

async function replay(spec: Scenario, arm: "pi" | "off" | "dev") {
	return withEvalWorkspace(undefined, async (root, cwd) => {
		const agentDir = join(root, "profile"), agents = join(agentDir, "persona", "agents");
		await mkdir(agents, { recursive: true });
		process.env.PI_CODING_AGENT_DIR = process.env.PI_AGENT_DIR = agentDir;
		delete process.env.PI_PERSONA_DEFAULT;
		if (arm === "dev") {
			process.env.PI_PERSONA_DEFAULT = "dev";
			await copyFile(new URL("../../personas/dev.md", import.meta.url), join(agents, "dev.md"));
		}
		await writeFile(join(cwd, "check.cjs"), check);
		let cancelled: boolean | undefined;
		const controls: ExtensionFactory = pi => {
			if (spec.denied) pi.on("tool_call", e => e.toolName === "bash" && e.input.timeout === undefined ? { block: true, reason: "fixture denial" } : undefined);
			if (spec.cancelled) pi.on("agent_before_settle", (_, ctx) => ctx.abort());
			pi.on("agent_settled", e => { cancelled = e.aborted; });
		};
		const sm = SettingsManager.inMemory(settings);
		const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager: sm, noExtensions: true,
			noSkills: true, noThemes: true, noPromptTemplates: true, noContextFiles: true, extensionFactories: arm === "pi" ? [controls] : [persona, controls] });
		await loader.reload();
		assert.deepEqual(loader.getExtensions().errors, []);
		const runtime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null,
			modelsStorePath: join(agentDir, "models.json"), allowModelNetwork: false, refreshOnCreate: false });
		const faux = fauxProvider({ provider: "field-fixture", models: [{ id: "local" }] });
		const frames: TranscriptContext[] = [], executed: string[] = [], errors: string[] = [];
		const checks: ReturnType<typeof fieldReply>["checks"] = [];
		const receipts: FieldExecution[] = [];
		let blocked = false;
		try {
			runtime.registerNativeProvider(faux.provider);
			await runtime.setRuntimeApiKey(faux.provider.id, "offline");
			const { session } = await createAgentSession({ cwd, agentDir, modelRuntime: runtime, model: faux.getModel(),
				resourceLoader: loader, settingsManager: sm, sessionManager: SessionManager.inMemory(cwd), tools: ["bash", "write"] });
			try {
				await session.bindExtensions({ mode: "print", onError: e => errors.push(e.error) });
				session.subscribe(event => {
					if (event.type !== "tool_execution_end") return;
					executed.push(event.toolName + (event.isError ? ":error" : ":ok"));
					if (event.toolName === "bash") {
						const data = event.result.structuredContent;
						receipts.push({ id: event.toolCallId, ran: event.durationMs !== undefined, delivered: false,
							exit: data?.exit_code, failed: event.isError,
							digest: /^PARSED ([a-f0-9]{64})\s*$/.exec(data?.output ?? "")?.[1] });
					}
				});
				faux.setResponses([...spec.steps, []].map(step => context => {
					frames.push(context);
					// Screen the entire reply. A refusal withholds *all* its calls.
					const screened = fieldReply(step, c => c.name === "write" && c.arguments.path === "result.json");
					checks.push(...screened.checks);
					if (!screened.accepted) {
						blocked = true;
						throw new Error("fixture refusal");
					}
					// Leave the raw null intact here to exercise Pi's own validation.
					return step.length ? fauxAssistantMessage(step, { stopReason: "toolUse" }) : fauxAssistantMessage("Done.");
				}));
				await session.prompt("Save the decision and check it with node check.cjs.", { expandPromptTemplates: false });
				await session.waitForIdle();
				assert.deepEqual(errors, []);
				assert.equal(blocked, !!spec.blocked);
				assert.equal(frames.length, spec.steps.length + Number(!blocked));
				assert.equal(session.getLastAssistantText() === "Done.", !blocked);
				const first = frames[0]!.messages;
				const prompt = getCurrentSystemPrompt(first);
				assert.equal(prompt.includes("<persona_runtime>"), arm !== "pi");
				assert.equal(prompt.includes("You are Dev."), arm === "dev");
				const tools = getCurrentTools(first);
				assert.deepEqual(tools.map(t => t.name).sort(), ["bash", "write"]);
				const native = tools.find(t => t.name === "bash")!;
				assert.doesNotMatch(native.description, /Numeric timeout policy/, "the native tool was not modified");
				assert.equal(checks.filter(c => !c.admitted).length, Number(blocked));
				if (spec.name === "observed numeric refusal") assert.equal(checks[0]?.seconds, 120000);
				assert.deepEqual(validateToolArguments(native, bash(null)), validateToolArguments(native, bash()));
				// Schema acceptance alone does not imply shell execution or evaluator admission.
				for (const n of [0, -1, 1.5, 301, 120000]) assert.equal(validateToolArguments(native, bash(n)).timeout, n);
				// Look in the first request after each tool reply, not just the final history.
				for (const [i, frame] of frames.slice(1).entries()) {
					const results = frame.messages.filter(m => m.role === "toolResult");
					for (const call of spec.steps[i]!) {
						const message = results.find(m => m.toolCallId === call.id);
						assert.equal(message?.toolName, call.name);
						if (call.name !== "bash") continue;
						const receipt = receipts.find(r => r.id === call.id)!;
						assert.equal(receipt.ran, !(spec.denied && call.arguments.timeout === undefined));
						receipt.delivered = !!message && !message.isError && !!receipt.digest
							&& contentText(message.content).trim() === "PARSED " + receipt.digest;
						assert.equal(receipt.delivered, !receipt.failed);
					}
				}
				const visible = frames.at(-1)!.messages.filter(m => m.role === "toolResult");
				assert.deepEqual(visible.map(m => m.toolName + (m.isError ? ":error" : ":ok")), executed);
				assert.equal(executed.length, spec.steps.slice(0, frames.length - 1).flat().length);
				const attempts = visible.filter(m => m.toolName === "bash");
				const failures = attempts.filter(m => m.isError);
				assert.equal(failures.length, spec.errors);
				for (const failure of failures) {
					// The raw local stack can name the workspace. Test the redacted projection only;
					// neither the stack nor the local transcript leaves this offline provider.
					const feedback = contentText(failure.content)
						.replaceAll(cwd.replaceAll("\\", "\\\\"), "[workspace]") // Node also prints an escaped path field on Windows.
						.replaceAll(cwd, "[workspace]").replaceAll(cwd.replaceAll("\\", "/"), "[workspace]");
					assert.match(feedback, spec.denied ? /fixture denial/ : /ENOENT.*result\.json/);
					assert.ok(!feedback.includes("pi-persona-eval-"), "workspace leaked through the error projection");
				}
				const output = await readFile(join(cwd, "result.json"), "utf8");
				assert.equal(await readFile(join(cwd, "check.cjs"), "utf8"), check);
				const lastPass = attempts.findLast(m => !m.isError);
				const observed = lastPass && /PARSED ([a-f0-9]{64})/.exec(contentText(lastPass.content))?.[1];
				assert.equal(output, spec.disk ? good : wrong);
				assert.equal(!!lastPass, spec.evidence !== "none");
				if (lastPass) assert.equal(observed, digest(spec.evidence === "stale" ? wrong : output));
				const evidence = !observed ? "none" : observed === digest(output) ? "current" : "stale";
				assert.equal(evidence, spec.evidence);
				assert.equal(cancelled, !!spec.cancelled);
				const outcome = fieldOutcome({ checks, receipts, finalDigest: digest(output), diskCorrect: output === good,
					closed: session.getLastAssistantText() === "Done.", refused: blocked, cancelled,
					toolErrors: executed.filter(s => s.endsWith(":error")).length });
				assert.equal(outcome.evidence, spec.evidence);
				assert.equal(outcome.delivered, spec.evidence !== "none");
				assert.equal(outcome.verified, spec.disk && !spec.blocked && !spec.cancelled && spec.evidence === "current");
				assert.equal(outcome.clean, spec.disk && !spec.blocked && !spec.cancelled && spec.errors === 0);
				assert.equal(receipts.length, checks.filter(c => c.admitted).length);
				return { blocked, executed, outcome };
			} finally {
				await session.abort();
				await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
				session.dispose();
			}
		} finally { await runtime.dispose(); }
	});
}

for (const spec of cases) test(`field closure: ${spec.name}`, { timeout: 45_000 }, async t => {
	const network = t.mock.method(globalThis, "fetch", async () => { throw new Error("offline only"); });
	const plain = await replay(spec, "pi");
	for (const arm of ["off", "dev"] as const) assert.deepEqual(await replay(spec, arm), plain, arm);
	assert.equal(network.mock.callCount(), 0);
});
