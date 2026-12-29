import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	contentText, fauxAssistantMessage, fauxProvider, fauxToolCall,
	getCurrentSystemPrompt, getCurrentTools, type TranscriptContext,
} from "@earendil-works/pi-ai";
import {
	createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager,
} from "@earendil-works/pi-coding-agent";
import piPersona from "../../src/extension.ts";
import { tempDir } from "../setup/temp-dir.ts";

// Measure the provider-facing declarations, not just registration or the active tool set.
test("empty catalog saves the worker schemas without losing Flow, history or first-call delegation after seed", { timeout: 30_000 }, async () => {
	const root = tempDir("persona-loadout-");
	const cwd = join(root, "workspace"), agentDir = join(root, "profile");
	await mkdir(join(cwd, ".git"), { recursive: true });
	await mkdir(agentDir);
	await writeFile(join(cwd, "note.txt"), "cold read");
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	try {
		const settingsManager = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } });
		const loader = new DefaultResourceLoader({
			cwd, agentDir, settingsManager, extensionFactories: [piPersona],
			noExtensions: true, noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true,
		});
		await loader.reload();
		assert.deepEqual(loader.getExtensions().errors, []);
		const runtime = await ModelRuntime.create({
			authPath: join(agentDir, "auth.json"), modelsPath: null, modelsStorePath: join(agentDir, "models.json"),
			refreshOnCreate: false, allowModelNetwork: false,
		});
		const main = fauxProvider({ provider: "loadout", models: [{ id: "local" }] });
		runtime.registerNativeProvider(main.provider);
		await runtime.setRuntimeApiKey("loadout", "offline-only");
		const { session } = await createAgentSession({
			cwd, agentDir, settingsManager, sessionManager: SessionManager.inMemory(cwd),
			modelRuntime: runtime, model: main.models[0], resourceLoader: loader,
			tools: ["read", "flow", "intercom", "delegate", "council"],
		});
		const requests: TranscriptContext[] = [];
		const reply = (answer: ReturnType<typeof fauxAssistantMessage>) => (ctx: TranscriptContext) => {
			requests.push(ctx);
			return answer;
		};
		const done = reply(fauxAssistantMessage("done"));
		const names = (index: number) => getCurrentTools(requests[index]!.messages).map(t => t.name).sort();
		const flow = (index: number) => getCurrentTools(requests[index]!.messages).find(t => t.name === "flow")!.description;
		const result = (index: number) => {
			const message = requests[index]!.messages.findLast(m => m.role === "toolResult");
			assert.ok(message && !message.isError);
			return contentText(message.content);
		};
		try {
			await session.bindExtensions({});
			const active = session.getActiveToolNames().sort();
			const cold = ["flow", "intercom", "read"];
			assert.deepEqual(active, ["council", "delegate", ...cold]);
			main.setResponses([
				reply(fauxAssistantMessage(fauxToolCall("flow", { script: "return (await tools.read({path: 'note.txt'})).output" }), { stopReason: "toolUse" })),
				reply(fauxAssistantMessage(fauxToolCall("intercom", { action: "results" }), { stopReason: "toolUse" })),
				done,
			]);
			await session.prompt("Read a note in Flow, then list the result.");
			assert.deepEqual(names(0), cold);
			assert.deepEqual(names(2), cold);
			assert.doesNotMatch(flow(0), /tools\.(?:delegate|council)/, "do not teach a call that cannot start");
			assert.match(flow(0), /ok: false/);
			assert.match(result(1), /cold read/);
			assert.match(result(2), /flow · done/);
			assert.deepEqual(session.getActiveToolNames().sort(), active, "projection must not revoke the host grant");

			await session.prompt("/persona seed");
			main.setResponses([
				reply(fauxAssistantMessage(fauxToolCall("delegate", { agent: "scout", task: "Return SCOUT-OK", tools: [] }), { stopReason: "toolUse" })),
				fauxAssistantMessage("SCOUT-OK"), done,
			]);
			await session.prompt("Ask scout now.");
			assert.deepEqual(names(3), active);
			assert.match(flow(3), /tools\.delegate/);
			assert.match(flow(3), /tools\.council/);
			assert.match(getCurrentSystemPrompt(requests[3]!.messages), /- scout /);
			assert.match(result(4), /SCOUT-OK/);
			assert.equal(main.state.callCount, 6, "no extra discovery request");

			const agents = join(agentDir, "persona", "agents"), parked = join(agentDir, "parked");
			await rename(agents, parked);
			await session.prompt("/persona reload");
			main.setResponses([done]);
			await session.prompt("No workers remain.");
			assert.deepEqual(names(5), cold);
			assert.equal(flow(5), flow(0));
			session.setActiveToolsByName(active.filter(name => name !== "council"));
			await rename(parked, agents);
			await session.prompt("/persona reload");
			main.setResponses([done]);
			await session.prompt("Workers returned, but council is off.");
			assert.deepEqual(names(6), ["delegate", ...cold], "reload cannot undo the operator's deselection");
			assert.match(flow(6), /tools\.delegate/);
			assert.doesNotMatch(flow(6), /tools\.council/);

			session.setActiveToolsByName(active.filter(name => name !== "delegate"));
			main.setResponses([done]);
			await session.prompt("Only the council can coordinate workers.");
			assert.deepEqual(names(7), ["council", ...cold]);
			assert.match(flow(7), /tools\.council/);
			assert.doesNotMatch(flow(7), /tools\.delegate|Example/);
			const panelPrompt = getCurrentSystemPrompt(requests[7]!.messages);
			assert.match(panelPrompt, /- scout /);
			assert.match(panelPrompt, /design\[architect, reviewer\]/);
			assert.doesNotMatch(panelPrompt, /delegate\(\{|Hand-off shape|Worker call:|Active delegation call policy/);
			assert.doesNotMatch(getCurrentTools(requests[7]!.messages).find(t => t.name === "council")!.description, /\bdelegate\b/);

			session.setActiveToolsByName(cold);
			main.setResponses([done]);
			await session.prompt("Only local history remains.");
			assert.doesNotMatch(getCurrentSystemPrompt(requests[8]!.messages), /Sub-agents:|Teams \(rosters/);
			session.setActiveToolsByName(active);
			main.setResponses([done]);
			await session.prompt("All tools are available again.");
			assert.match(getCurrentSystemPrompt(requests[9]!.messages), /Worker call: delegate\(/);
			assert.match(getCurrentTools(requests[9]!.messages).find(t => t.name === "council")!.description, /`delegate` tasks/);

			await writeFile(join(agents, "narrow.md"), "---\nname: narrow\npersona: true\ndelegate: { allow: [reviewer] }\n---\nCheck the panel.");
			await session.prompt("/persona reload");
			await session.prompt("/persona narrow");
			session.setActiveToolsByName(active.filter(name => name !== "delegate"));
			main.setResponses([done]);
			await session.prompt("Only one specialist is eligible.");
			const narrow = getCurrentSystemPrompt(requests[10]!.messages);
			assert.deepEqual(names(10), ["council", ...cold]);
			assert.match(narrow, /- reviewer /);
			assert.match(narrow, /review\[reviewer×4\]/);
			const methods = getCurrentTools(requests[10]!.messages).find(t => t.name === "council")!.description;
			assert.match(methods, /default team review/);
			assert.doesNotMatch(methods, /default team (swarm|build|repair)/);
			assert.doesNotMatch(methods, /`question` alone/);
			assert.match(methods, /roster or members/);
			assert.doesNotMatch(narrow, /- scout |design\[|Hand-off shape|delegate\(\{/);

			// Restoring delegate does not grant the MAGI roster to the persona.
			session.setActiveToolsByName(active);
			main.setResponses([done]);
			await session.prompt("Inspect the available teams.");
			const councilAt = (index: number) => getCurrentTools(requests[index]!.messages).find(t => t.name === "council")!.description;
			assert.doesNotMatch(councilAt(11), /`question` alone/);
			assert.match(councilAt(11), /roster or members/);

			// A real inline default does not require the MAGI team.
			await writeFile(join(agents, "inline.md"), "---\nname: inline\npersona: true\ndelegate: { allow: [reviewer] }\ncouncil: { strategy: fanout, members: [reviewer] }\n---\nCheck the panel.");
			await session.prompt("/persona reload");
			await session.prompt("/persona inline");
			session.setActiveToolsByName(active.filter(name => name !== "delegate"));
			main.setResponses([done]);
			await session.prompt("Inspect the inline team.");
			assert.match(councilAt(12), /`question` alone/);
			session.setActiveToolsByName(active);
			main.setResponses([done]);
			await session.prompt("Inspect eligible methods with both tools.");
			assert.match(councilAt(13), /`question` alone/);
			assert.doesNotMatch(councilAt(13), /default team (swarm|build|repair)/);

			// Hand-edited profiles can skip draft preview. Check discovery for
			// each fault, then exercise representative repairs through the SDK.
			for (const [spec, hint] of [
				["strategy: pair, members: [reviewer]", /roster or members/],
				["strategy: judge, members: [reviewer], params: { judge: reviewer }", /roster or members/],
				["strategy: critic-loop, members: [reviewer], params: { defects: true, rounds: 9 }", /override.*params.*roster or members/i],
				["strategy: critic-loop, members: [reviewer], params: { defects: yes }", /override.*params.*roster or members/i],
				["strategy: unknown, members: [reviewer]", /override.*strategy/i],
				["strategy: unknown", /override.*strategy.*roster or members/i],
				["strategy: judge, members: [reviewer, reviewer]", /override.*params/i],
				["strategy: judge, members: [reviewer, reviewer], params: { judge: unknown }", /override.*params/i],
				["strategy: judge, members: [reviewer, reviewer], params: { judge: reviewer, contract: absent }", /override.*params/i],
				["strategy: judge, members: [reviewer, reviewer], params: { judge: scout }", /override.*params/i],
				["strategy: critic-loop, members: [reviewer]", /roster or members/],
				["strategy: critic-loop, params: { generator: reviewer, critic: reviewer }", /`question` alone/],
				["strategy: fanout, members: []", /profile.*correct/i],
				["strategy: fanout, members: [reviewer]", /`question` alone/],
			] as const) {
				await writeFile(join(agents, "inline.md"), `---\nname: inline\npersona: true\ndelegate: { allow: [reviewer] }\ncouncil: { ${spec} }\n---\nCheck the panel.`);
				await session.prompt("/persona reload");
				main.setResponses([done]);
				await session.prompt("Inspect the default.");
				const help = councilAt(requests.length - 1).split("Strategies (")[0]!;
				assert.match(help, hint, spec);
				if (spec.startsWith("strategy: critic-loop")) {
					// The catalog describes a switch, not the current group, even when
					// explicit actors make a normally unavailable method usable.
					const catalog = councilAt(requests.length - 1);
					assert.match(catalog, /default teams apply only when switching methods/i);
					assert.match(catalog, /^- critic-loop.*default team unavailable/m);
				}
				if (spec === "strategy: unknown, members: [reviewer]") assert.doesNotMatch(help, /roster or members/);
				if (spec.includes("members: []")) assert.doesNotMatch(help, /roster or members/);
				if (spec.includes("rounds: 9")) {
					main.setResponses([
						reply(fauxAssistantMessage(fauxToolCall("council", { question: "Check", params: { rounds: 1, defects: false },
							members: [{ agent: "reviewer", role: "writer" }, { agent: "reviewer", role: "critic" }] }), { stopReason: "toolUse" })),
						fauxAssistantMessage("DRAFT-OK"), fauxAssistantMessage('{"stance":"approve","result":"Accepted"}'), done,
					]);
					await session.prompt("Repair both defaults.");
					assert.match(result(requests.length - 1), /DRAFT-OK/);
				}
				if (spec.startsWith("strategy: unknown")) {
					main.setResponses([
						reply(fauxAssistantMessage(fauxToolCall("council", { question: "Check", strategy: "fanout", members: ["reviewer"] }), { stopReason: "toolUse" })),
						fauxAssistantMessage("OVERRIDE-OK"), done,
					]);
					await session.prompt("Use a supported strategy.");
					assert.match(result(requests.length - 1), /OVERRIDE-OK/);
				}
			}
		} finally {
			try {
				await session.abort();
				await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
			} finally {
				session.dispose();
				await runtime.settleCredentialWrites();
			}
		}
	} finally {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
	}
});

// A populated catalog the persona may not use is as impossible as an empty one. A blocked call must still explain itself.
test("a persona that allows no installed worker hides the worker schemas, across a reopened session, without revoking anything", { timeout: 60_000 }, async (t) => {
	const root = tempDir("persona-no-targets-");
	const cwd = join(root, "workspace"), agentDir = join(root, "profile"), agents = join(agentDir, "persona", "agents");
	await mkdir(join(cwd, ".git"), { recursive: true });
	await mkdir(agents, { recursive: true });
	await writeFile(join(agents, "scout.md"), "---\nname: scout\ntools: []\n---\nAnswer the task.\n");
	const persona = (name: string, policy: string) => writeFile(join(agents, `${name}.md`), `---\nname: ${name}\npersona: true\n${policy}---\n${name} body.\n`);
	const panel = "council:\n  strategy: fanout\n";
	await persona("lead", panel);
	await persona("solo", 'delegate:\n  deny: ["*"]\n');
	await persona("ghost", "delegate:\n  allow: [nobody]\n");
	await persona("panel", "tools:\n  deny: [delegate]\n");
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	const main = fauxProvider({ provider: "loadout", models: [{ id: "local" }] });
	const requests: TranscriptContext[] = [];
	const reply = (answer: ReturnType<typeof fauxAssistantMessage>) => (ctx: TranscriptContext) => {
		requests.push(ctx);
		return answer;
	};
	const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) => reply(fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" }));
	const done = reply(fauxAssistantMessage("done"));
	const tools = () => getCurrentTools(requests.at(-1)!.messages);
	const names = () => tools().map(tool => tool.name).sort();
	const flow = () => tools().find(tool => tool.name === "flow")!.description;
	const prompt = () => getCurrentSystemPrompt(requests.at(-1)!.messages);
	const result = () => {
		const message = requests.at(-1)!.messages.findLast(m => m.role === "toolResult");
		assert.ok(message);
		return { text: contentText(message.content), isError: message.isError };
	};
	const open = async (sessionManager: SessionManager, granted = ["read", "flow", "intercom", "delegate", "council"]) => {
		const settingsManager = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } });
		const loader = new DefaultResourceLoader({
			cwd, agentDir, settingsManager, extensionFactories: [piPersona],
			noExtensions: true, noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true,
		});
		await loader.reload();
		const runtime = await ModelRuntime.create({
			authPath: join(agentDir, "auth.json"), modelsPath: null, modelsStorePath: join(agentDir, "models.json"),
			refreshOnCreate: false, allowModelNetwork: false,
		});
		runtime.registerNativeProvider(main.provider);
		await runtime.setRuntimeApiKey("loadout", "offline-only");
		const { session } = await createAgentSession({
			cwd, agentDir, settingsManager, sessionManager, modelRuntime: runtime, model: main.models[0], resourceLoader: loader,
			tools: granted,
		});
		const errors: unknown[] = [];
		await session.bindExtensions({ onError: error => errors.push(error) });
		return { session, close: async () => {
			try {
				await session.abort();
				await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
			} finally {
				session.dispose();
				await runtime.settleCredentialWrites();
			}
			assert.deepEqual(errors, []);
		} };
	};
	const cold = ["flow", "intercom", "read"], all = ["council", "delegate", ...cold];
	const manager = SessionManager.create(cwd, join(root, "sessions"));
	let current = await open(manager);
	try {
		const ask = async (...responses: Parameters<typeof main.setResponses>[0]) => {
			main.setResponses(responses);
			await current.session.prompt("Continue.");
			assert.equal(main.getPendingResponseCount(), 0, "every scripted turn ran, and nothing else did");
		};
		await current.session.prompt("/persona lead");
		await ask(call("delegate", { agent: "scout", task: "Remember 7", retain: true }), fauxAssistantMessage("SCOUT-ONE"), done);
		assert.deepEqual(names(), all);
		const runId = /\brun-[a-z0-9]+\b/.exec(result().text)?.[0];
		assert.ok(runId, result().text);
		const offered = Buffer.byteLength(JSON.stringify(tools()));

		// Each worker route is refused before any worker request; the direct calls also cover a model that recalls a hidden tool.
		const workers = [
			["delegate", { agent: "scout", task: "x" }, /may not delegate to: scout\. This persona has no delegate targets/],
			["delegate", { resume: runId, task: "x" }, /belongs to a different workspace or persona/],
			["council", { question: "x", strategy: "fanout", members: ["scout"] }, /persona may not spawn "scout"/],
			["council", { question: "x", persona: "lead", strategy: "fanout", members: ["scout"] }, /persona may not spawn "scout"/],
		] as const;
		for (const name of ["solo", "ghost"]) {
			await current.session.prompt(`/persona ${name}`);
			for (const [tool, args, reason] of workers) {
				await ask(call(tool, args), done);
				assert.equal(result().isError, true);
				assert.match(result().text, reason);
			}
			await ask(call("flow", { script: `return [await tools.delegate({agent:"scout",task:"x"}), await tools.council({question:"x",strategy:"fanout",members:["scout"]})].map(r => r.ok + r.output)` }), done);
			assert.match(result().text, /false.*no delegate targets/);
			assert.match(result().text, /false.*may not spawn/);
			assert.match(prompt(), /allows none of the 1 installed sub-agent.*Widen the persona's `delegate` allowlist/s, "the cause and the remedy stay in view");
			assert.deepEqual(current.session.getActiveToolNames().sort(), all, "projection must not revoke the host grant");
			assert.deepEqual(names(), cold);
			assert.doesNotMatch(flow(), /tools\.(?:delegate|council)/);
		}
		t.diagnostic(`declarations: ${offered} bytes with a target, ${Buffer.byteLength(JSON.stringify(tools()))} without`);

		// The saved worker's own persona loses its targets: resume cannot bypass the new policy.
		await persona("lead", `${panel}delegate:\n  deny: ["*"]\n`);
		await current.session.prompt("/persona lead");
		await current.session.prompt("/persona reload");
		await ask(call("delegate", { resume: runId, task: "x" }), done);
		assert.match(result().text, /may not delegate to: scout\. This persona has no delegate targets/);
		assert.deepEqual(names(), cold);
		await persona("lead", panel);
		await current.session.prompt("/persona reload");

		// If the persona cannot launch any worker, explain the missing council without offering it.
		await current.session.prompt("/persona panel");
		await ask(call("council", { question: "x", strategy: "fanout", members: ["scout"] }), done);
		assert.deepEqual(names(), cold);
		assert.deepEqual(current.session.getActiveToolNames().sort(), ["council", ...cold]);
		assert.match(prompt(), /Council unavailable: no permitted worker targets/);
		assert.match(result().text, /persona may not spawn "scout"/);
		assert.doesNotMatch(flow(), /tools\.(?:delegate|council)/);

		await current.session.prompt("/persona solo");
		await ask(done);
		await current.close();
		current = await open(SessionManager.open(manager.getSessionFile()!));
		await current.session.prompt("/persona solo");
		await ask(done);
		assert.deepEqual(names(), cold);
		assert.deepEqual(current.session.getActiveToolNames().sort(), all, "the transcript restores tools that were only hidden");
		await current.session.prompt("/persona lead");
		await ask(call("delegate", { resume: runId, task: "What did I say?" }), fauxAssistantMessage("SCOUT-TWO"), done);
		assert.deepEqual(names(), all);
		assert.match(flow(), /tools\.delegate/);
		assert.match(flow(), /tools\.council/);
		assert.match(result().text, /SCOUT-TWO/, "the saved worker resumes once its target is allowed again");

		// The host, not the persona, switches `delegate` off: a permitted target keeps council usable.
		const council = call("council", { question: "x", strategy: "fanout", members: ["scout"] });
		current.session.setActiveToolsByName(all.filter(name => name !== "delegate"));
		await ask(council, fauxAssistantMessage("PANEL-ONE"), done);
		assert.deepEqual(names(), ["council", ...cold]);
		assert.match(result().text, /PANEL-ONE/);
		assert.match(prompt(), /- scout /);
		assert.doesNotMatch(prompt(), /Hand-off shape|Worker call:|Active delegation call policy|magi\[melchior/);
		assert.match(flow(), /tools\.council/);
		await current.session.prompt("/persona reload");
		await ask(council, fauxAssistantMessage("PANEL-AGAIN"), done);
		assert.deepEqual(names(), ["council", ...cold]);
		assert.doesNotMatch(prompt(), /Council unavailable/);
		assert.match(result().text, /PANEL-AGAIN/);
		assert.match(prompt(), /- scout /);
		await current.close();
		current = await open(SessionManager.inMemory(cwd), all.filter(name => name !== "delegate"));
		await current.session.prompt("/persona lead");
		await ask(done);
		assert.deepEqual(names(), cold, "no target is eligible when delegate was never registered for the persona");
		assert.match(prompt(), /Council unavailable: no permitted worker targets/);
		await current.session.prompt("/persona off");
		await ask(council, fauxAssistantMessage("PANEL-TWO"), done);
		assert.deepEqual(names(), ["council", ...cold]);
		assert.match(result().text, /PANEL-TWO/);
		assert.match(prompt(), /- scout /);
		assert.match(flow(), /tools\.council/);
	} finally {
		await current.close();
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
	}
});
