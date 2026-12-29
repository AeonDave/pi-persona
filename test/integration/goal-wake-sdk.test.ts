import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type TranscriptContext } from "@earendil-works/pi-ai";
import {
	createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager,
	type AgentSession, type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import piPersona from "../../src/extension.ts";
import { rpcUI } from "../setup/target-rpc-ui.ts";

const OBJECTIVE = "Resolve the fixture";
const REPORT = "GOAL_FIXTURE_WORKER_REPORT";

function text(content: string | readonly object[]): string {
	return typeof content === "string" ? content
		: content.flatMap(block => "text" in block && typeof block.text === "string" ? [block.text] : []).join("\n");
}

for (const mode of ["answer", "request", "collect", "stale", "recheck"]) test(`RPC /target worker delivery: ${mode}`, { timeout: 25_000 }, async () => {
	const request = mode === "request";
	const checked = mode === "stale" || mode === "recheck";
	const command = "node verify.cjs";
	const check = () => fauxAssistantMessage(fauxToolCall("bash", { command }), { stopReason: "toolUse" });
	const root = await mkdtemp(join(tmpdir(), "pi-persona-goal-wake-"));
	const cwd = join(root, "workspace");
	const agentDir = join(root, "agent");
	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	let session: AgentSession | undefined;
	let runtime: ModelRuntime | undefined;
	let releaseWorker!: () => void;
	const workerMayFinish = new Promise<void>(resolve => { releaseWorker = resolve; });
	const events = new EventEmitter();
	const deadline = new AbortController();
	const requests: string[] = [];
	const settledAfter: number[] = [];
	const launches: { kind: "user" | "custom"; body: string }[] = [];
	const archived: { status: string; body: string; settledTurns: number }[] = [];
	const errors: unknown[] = [], notices: string[] = [];
	let firstUserMessage = "";
	// Failure bound only: all progress is driven by the provider, archive, or SDK settlement.
	const timeout = setTimeout(() => deadline.abort(new Error(
		`RPC /target stalled: ${requests.length} requests, ${archived.length} archived reports, settled after [${settledAfter}]`,
	)), 15_000);
	try {
		const agents = join(cwd, ".pi", "agents");
		await mkdir(agents, { recursive: true });
		await mkdir(agentDir);
		await writeFile(join(agents, "goal-probe.md"), "---\nname: goal-probe\npersona: true\n---\nGoal wake probe.\n");
		await writeFile(join(agents, "scout.md"), "---\nname: scout\nmodel: goal-child/offline\n---\nComplete your task.\n");

		if (checked) {
			await writeFile(join(cwd, "result.txt"), "partial");
			await writeFile(join(cwd, "verify.cjs"), "const fs=require('node:fs');fs.appendFileSync('observations',fs.readFileSync('result.txt','utf8')+';');");
		}

		const observedPersona: ExtensionFactory = (pi) => piPersona({
			...pi,
			appendEntry(type, data) {
				pi.appendEntry(type, data);
				if (type !== "pi-persona-terminal-result") return;
				const record = data as { originRunId?: string; status: string; body: string };
				if (!record.originRunId) return;
				archived.push({ status: record.status, body: record.body, settledTurns: settledAfter.length });
				events.emit("archived");
			},
			sendUserMessage(content, options) {
				launches.push({ kind: "user", body: text(content) });
				pi.sendUserMessage(content, options);
			},
			sendMessage(message, options) {
				if (options?.triggerTurn) launches.push({ kind: "custom", body: text(message.content) });
				pi.sendMessage(message, options);
			},
		});
		const observeSettlement: ExtensionFactory = (pi) => {
			pi.on("agent_settled", () => {
				settledAfter.push(requests.length);
				events.emit(`settled:${settledAfter.length}`);
			});
		};
		const settings = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } });
		const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager: settings,
			extensionFactories: [observedPersona, observeSettlement], noContextFiles: true, noSkills: true,
			noPromptTemplates: true, noThemes: true });
		await loader.reload();
		runtime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null,
			modelsStorePath: join(agentDir, "models-store.json"), refreshOnCreate: false, allowModelNetwork: false });
		const main = fauxProvider({ provider: "goal-main", models: [{ id: "offline" }] });
		const child = fauxProvider({ provider: "goal-child", models: [{ id: "offline" }] });
		for (const [provider, faux] of [["goal-main", main], ["goal-child", child]] as const) {
			runtime.registerNativeProvider(faux.provider);
			await runtime.setRuntimeApiKey(provider, "synthetic-offline-key");
		}
		child.setResponses([async () => {
			await workerMayFinish;
			return checked ? fauxAssistantMessage(fauxToolCall("write", { path: "result.txt", content: "final" }), { stopReason: "toolUse" })
				: fauxAssistantMessage(REPORT);
		}, fauxAssistantMessage(REPORT)]);

		const model = runtime.getModel("goal-main", "offline");
		assert.ok(model);
		({ session } = await createAgentSession({ cwd, agentDir, model, modelRuntime: runtime,
			resourceLoader: loader, settingsManager: settings, sessionManager: SessionManager.create(cwd, join(root, "sessions")),
			tools: ["delegate", "target_continue", "intercom", ...(checked ? ["bash", "write"] : [])] }));
		await session.bindExtensions({ mode: "rpc", uiContext: { ...rpcUI(), notify: s => notices.push(s) }, onError: error => errors.push(error) });
		await session.prompt("/persona goal-probe");
		assert.ok(session.isIdle, "the operator starts /target from idle");
		assert.ok(session.extensionRunner?.getCommand("target"), "Persona must register /target as an RPC slash command");

		const step = (reply: (context: TranscriptContext) => ReturnType<typeof fauxAssistantMessage> | Promise<ReturnType<typeof fauxAssistantMessage>>) =>
			(context: TranscriptContext) => {
				requests.push(context.messages.map(message => text(message.content)).join("\n"));
				return reply(context);
			};
		main.setResponses([
			step(context => {
				firstUserMessage = text(context.messages.find(message => message.role === "user" && text(message.content) === OBJECTIVE)?.content ?? "");
				return fauxAssistantMessage(fauxToolCall("delegate", { agent: "scout", task: "Check the fixture." }), { stopReason: "toolUse" });
			}),
			// A check can finish while the worker is still writing. Release the worker
			// only when the supervisor has received the successful old check.
			...(checked ? [step(check)] : []),
			step(async () => {
				if (checked) assert.equal(await readFile(join(cwd, "observations"), "utf8"), "partial;");
				if (mode === "collect") return fauxAssistantMessage("Waiting.");
				// This request can start only once delegate returns its background receipt. Keep the
				// supervisor busy until the real tracker has archived the worker's terminal report.
				const saved = once(events, "archived", { signal: deadline.signal });
				releaseWorker();
				await saved;
				return fauxAssistantMessage("Waiting for the worker.");
			}),
			step(async () => {
				if (mode === "collect") {
					const saved = once(events, "archived", { signal: deadline.signal });
					releaseWorker();
					await saved;
					return fauxAssistantMessage(fauxToolCall("intercom", { action: "result", to: "run-1" }), { stopReason: "toolUse" });
				}
				if (mode === "recheck") return check();
				return request ? fauxAssistantMessage(fauxToolCall("target_continue", {}), { stopReason: "toolUse" })
					: fauxAssistantMessage("The worker resolved the fixture.");
			}),
			step(() => fauxAssistantMessage("Reviewed the new evidence.")),
			step(() => fauxAssistantMessage("Unexpected extra request.")),
		]);
		await Promise.all([
			once(events, mode === "collect" ? "settled:1" : "settled:2", { signal: deadline.signal }),
			session.prompt(`/target ${checked ? `--check "${command}" ` : ""}${OBJECTIVE}`),
		]);
		// agent_settled fires before Pi dispatches actions queued by its hooks. Let those
		// actions start before checking idle; this is not a timed grace period.
		await setImmediate();
		await session.waitForIdle();

		if (mode === "collect") {
			await session.sendCustomMessage({
				customType: "pi-persona", display: true, content: "Unrelated notice",
				details: { settlement: { runs: [{ id: "run-1", status: "done" }], done: 1, failed: 0, stopped: 0 } },
			}, { triggerTurn: true });
			await session.waitForIdle();
			await session.prompt("/target status");
			assert.deepEqual(errors, []);
			assert.doesNotMatch(requests[2]!, /Target mode/, "display metadata cannot claim a worker wake");
			assert.ok(requests[3]?.includes(REPORT), "intercom delivered the report");
			assert.match(notices.at(-1) ?? "", /paused.*collected/);
			assert.deepEqual(settledAfter, [2, 4], "no duplicate automatic delivery");
			return;
		}
		assert.deepEqual(errors, [], "no extension hook failures");
		assert.equal(firstUserMessage, OBJECTIVE);
		assert.equal(child.state.callCount, checked ? 2 : 1);
		assert.equal(archived.length, 1);
		assert.equal(archived[0]!.status, "done");
		assert.equal(archived[0]!.settledTurns, 0, "the report was archived before the initial turn settled");
		assert.ok(archived[0]!.body.includes(REPORT));
		assert.ok(!requests[1]!.includes(REPORT), "the archived report was not returned inline");
		const wake = checked ? 3 : 2;
		assert.equal(requests[wake]!.split(REPORT).length, 2, "the very next request must receive the report exactly once");
		assert.match(requests[wake]!, /Target mode/, "the supervisor receives guidance again, not a new task");
		const total = wake + (request || mode === "recheck" ? 2 : 1);
		assert.deepEqual(settledAfter, [wake, total], "one initial run and one completion wake");
		assert.equal(main.state.callCount, total);
		if (request) assert.match(requests[3]!, /Target mode/);
		await session.prompt("/target status");
		if (checked) {
			const reran = mode === "recheck";
			assert.equal(await readFile(join(cwd, "result.txt"), "utf8"), "final");
			assert.equal(await readFile(join(cwd, "observations"), "utf8"), reran ? "partial;final;" : "partial;");
			assert.match(notices.at(-1) ?? "", reran ? /passed.*exit.*0/i : /paused.*no current/i);
		} else assert.match(notices.at(-1) ?? "", request ? /reported.*1\/1 extra/i : /reported.*0\/1 extra/i);
		assert.deepEqual(launches.map(({ kind }) => kind), ["user", "custom"], "only the objective and normal completion may request a turn");
		assert.equal(launches[0]!.body, OBJECTIVE);
		assert.ok(launches[1]!.body.includes(REPORT), "the only follow-up trigger was the worker completion");
	} finally {
		clearTimeout(timeout);
		deadline.abort();
		releaseWorker();
		try {
			await session?.abort();
			await session?.extensionRunner?.emit({ type: "session_shutdown", reason: "quit" });
		} finally {
			session?.dispose();
			await runtime?.dispose();
			if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
			await rm(root, { recursive: true, force: true });
		}
	}
});
