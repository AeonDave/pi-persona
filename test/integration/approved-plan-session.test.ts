import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { contentText, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSessionFromServices, createAgentSessionRuntime, createAgentSessionServices, ModelRuntime, SessionManager, SettingsManager, type AgentSession, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import piPersona from "../../src/extension.ts";
import { listApprovedPlans, saveApprovedPlan } from "../../src/extension/approved-plans.ts";
import { tempDir } from "../setup/temp-dir.ts";

test("/plans opens a named native Pi session and submits only its approved task through the replacement context", async () => {
	const cwd = tempDir("approved-plan-sdk-");
	const agentDir = process.env.PI_CODING_AGENT_DIR!;
	const modelRuntime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null, modelsStorePath: join(agentDir, "models.json"), refreshOnCreate: false, allowModelNetwork: false });
	const faux = fauxProvider({ provider: "plan-session-faux", models: [{ id: "local" }] });
	modelRuntime.registerNativeProvider(faux.provider);
	await modelRuntime.setRuntimeApiKey("plan-session-faux", "offline");
	const received: string[] = [];
	faux.setResponses([() => fauxAssistantMessage("original"), (context) => {
		for (const msg of context.messages) if (msg.role === "user") received.push(contentText(msg.content));
		return fauxAssistantMessage("executed");
	}]);
	const plan = saveApprovedPlan(cwd, "# Repair CSV export\nPreserve empty columns.\nCheck two adjacent commas.", { operatorNote: "Include the CSV fixture." });
	const owner = await createAgentSessionRuntime(async (options) => {
		const services = await createAgentSessionServices({ cwd, agentDir, modelRuntime,
			settingsManager: SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } }),
			resourceLoaderOptions: { noExtensions: true, noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true, extensionFactories: [piPersona] },
		});
		const result = await createAgentSessionFromServices({ ...options, services, model: faux.models[0]!, tools: [] });
		return { ...result, services, diagnostics: [] };
	}, { cwd, agentDir, sessionManager: SessionManager.create(cwd, join(cwd, "sessions")) });
	const unused = async (): Promise<never> => { throw new Error("Unexpected command action"); };
	const bind = (session: AgentSession) => session.bindExtensions({ mode: "rpc", commandContextActions: {
		newSession: (options: Parameters<ExtensionCommandContext["newSession"]>[0]) => owner.newSession(options),
		fork: unused, switchSession: unused, navigateTree: unused, waitForIdle: unused, reload: unused,
	} });
	owner.setRebindSession(bind);
	try {
		await bind(owner.session);
		const previous = owner.session;
		await previous.prompt("Discard the strawberry draft.");
		await previous.prompt("/plans " + plan.id);
		assert.notEqual(owner.session.sessionId, previous.sessionId);
		assert.equal(owner.cwd, cwd);
		assert.deepEqual(owner.session.getActiveToolNames(), previous.getActiveToolNames());
		assert.doesNotMatch(received.join("\n"), /strawberry/);
		const approved = received.filter((message) => message.includes(plan.id));
		assert.equal(approved.length, 1, JSON.stringify(received));
		assert.match(approved[0]!, /Implement/i);
		assert.match(approved[0]!, /> Preserve empty columns\.\n> Check two adjacent commas\./);
		assert.match(approved[0]!, /Operator note:\nInclude the CSV fixture\./);
		assert.equal(approved[0]!.split("Include the CSV fixture.").length, 2);
		assert.equal(SessionManager.open(owner.session.sessionFile!).getSessionName(), "Plan · Repair CSV export");
	} finally { await owner.dispose(); }
});

for (const launch of ["tool", "command"] as const) test(`a native ${launch} flow opens its frozen plan after settlement`, async () => {
	const cwd = tempDir("approved-flow-sdk-");
	const agentDir = process.env.PI_CODING_AGENT_DIR!;
	mkdirSync(join(cwd, ".pi", "agents"), { recursive: true });
	mkdirSync(join(cwd, ".pi", "flows"));
	writeFileSync(join(cwd, ".pi", "agents", "plan-worker.md"), "---\nname: plan-worker\nmodel: approval-worker/local\ntools: []\n---\nPlan only.");
	writeFileSync(join(cwd, ".pi", "teams.yaml"), "planner: [plan-worker]\n");
	const twoCheckpoints = launch === "command";
	writeFileSync(join(cwd, ".pi", "flows", "review.flow.json"), JSON.stringify({ name: "review", phases: [
		...(twoCheckpoints ? [{ id: "outline", strategy: "fanout", roster: "planner", gate: "plan" }] : []),
		{ id: "draft", needs: twoCheckpoints ? ["outline"] : [], strategy: "fanout", roster: "planner", gate: "plan" },
		{ id: "execute", needs: ["draft"], strategy: "fanout", roster: "planner" },
	] }));
	const runtime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null, modelsStorePath: join(agentDir, "models.json"), refreshOnCreate: false, allowModelNetwork: false });
	const worker = fauxProvider({ provider: "approval-worker", models: [{ id: "local" }] });
	const main = fauxProvider({ provider: "approval-main", models: [{ id: "local" }] });
	for (const faux of [worker, main]) { runtime.registerNativeProvider(faux.provider); await runtime.setRuntimeApiKey(faux.models[0]!.provider, "offline"); }
	let answer!: () => void;
	const ready = new Promise<void>(resolve => { answer = resolve; });
	const objective = "Preserve export delimiters";
	const plan = "Verify delimiters with test cases including empty columns.";
	const earlierNote = "Run the Windows tests first.";
	worker.setResponses([...(twoCheckpoints ? [() => fauxAssistantMessage("Audit the parser.")] : []),
		async () => { await ready; return fauxAssistantMessage(plan); }]);
	const received: string[] = [];
	main.setResponses([
		...(launch === "tool" ? [() => fauxAssistantMessage(fauxToolCall("flow", { name: "review", task: objective }), { stopReason: "toolUse" })] : []),
		() => fauxAssistantMessage("original session response"),
		context => {
			for (const msg of context.messages) if (msg.role === "user") received.push(contentText(msg.content));
			return fauxAssistantMessage("implemented");
		},
	]);
	const owner = await createAgentSessionRuntime(async options => {
		const services = await createAgentSessionServices({ cwd, agentDir, modelRuntime: runtime,
			settingsManager: SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } }),
			resourceLoaderOptions: { additionalExtensionPaths: [fileURLToPath(new URL("../../src/extension.ts", import.meta.url))], noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true },
		});
		const result = await createAgentSessionFromServices({ ...options, services, model: main.models[0]!, tools: ["flow"] });
		return { ...result, services, diagnostics: [] };
	}, { cwd, agentDir, sessionManager: SessionManager.create(cwd, join(cwd, "sessions")) });
	const notes: string[] = [];
	const errors: string[] = [];
	const unused = async (): Promise<never> => { throw new Error("Unexpected command"); };
	let signalSwitch!: () => void;
	const switched = new Promise<void>(resolve => { signalSwitch = resolve; });
	const bind = (session: AgentSession) => session.bindExtensions({ mode: "rpc",
		uiContext: { ...session.extensionRunner.getUIContext(), notify: message => { notes.push(message); },
			input: async () => earlierNote,
			select: async (title, options) => {
				notes.push(title);
				if (title.includes('Plan checkpoint "outline" of "review"')) {
					return title.includes(earlierNote) ? "Approve and continue here" : "Add operator note";
				}
				if (twoCheckpoints && options.includes("Next page")) return "Next page";
				return options.find(option => option === "Save and open in a clean session");
			} },
		onError: error => { errors.push(error.error); },
		commandContextActions: {
			newSession: async options => { const result = await owner.newSession(options); signalSwitch(); return result; },
			fork: unused, switchSession: unused, navigateTree: unused, waitForIdle: unused, reload: unused,
		},
	});
	owner.setRebindSession(bind);
	let timer: NodeJS.Timeout | undefined;
	try {
		await bind(owner.session);
		const previous = owner.session;
		const oldFile = previous.sessionFile!;
		await previous.prompt("Strawberry draft belongs only in my old session.");
		answer();
		if (launch === "command") await previous.prompt("/flow review " + objective);
		await Promise.race([switched, new Promise<void>((_, reject) => { timer = setTimeout(() => reject(new Error(JSON.stringify({ notes, errors, received, history: SessionManager.open(oldFile).buildSessionContext().messages.slice(-3) }))), 10_000); })]);
		assert.deepEqual(errors, []);
		assert.equal(worker.state.callCount, twoCheckpoints ? 2 : 1, "no downstream worker executes in the old session");
		const saved = listApprovedPlans(cwd);
		assert.equal(saved.length, 1);
		const approved = received.filter(body => body.includes(saved[0]!.id));
		assert.equal(approved.length, 1);
		assert.ok(approved[0]!.includes(objective) && approved[0]!.includes(plan));
		if (twoCheckpoints) {
			assert.ok(notes.some(page => page.startsWith('Plan checkpoint "draft"') && page.includes(earlierNote)), "the later checkpoint shows the earlier human instruction");
			assert.ok(!saved[0]!.text.includes(earlierNote), "the worker plan remains verbatim");
			assert.match(approved[0]!, /Plan checkpoint "outline"\nOperator note:\nRun the Windows tests first\./);
			assert.equal(approved[0]!.split(earlierNote).length, 2);
		}
		assert.doesNotMatch(received.join("\n"), /Strawberry/);
		const history = SessionManager.open(oldFile).getEntries();
		assert.ok(JSON.stringify(history).includes("Approved plan saved"), "the old history includes the stopped flow and receipt");
	} finally { clearTimeout(timer); answer(); await owner.dispose(); }
});
