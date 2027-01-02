import assert from "node:assert/strict";
import { test } from "node:test";
import { copyFile, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSession, createCodemodeExtension, DefaultResourceLoader, ModelRegistry, ModelRuntime, SessionManager, SettingsManager, type ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { nativeToolNames, withNativeToolDefaults } from "../../src/engine/native-tools.ts";
import { makeCodeOutlineTool } from "../../src/tools/code-outline.ts";
import { makeShowImageTool } from "../../src/tools/show-image.ts";
import { PNG } from "pngjs";
import { makeInProcessEngine } from "../../src/engine/inproc.ts";
import piPersona from "../../src/extension.ts";
import { tempDir } from "../setup/temp-dir.ts";

test("defaultTools advice follows startup and explicit persona selections without changing Pi's loadout", { timeout: 20_000 }, async () => {
	// Telemetry retention can still be traversing this profile after session shutdown.
	const root = tempDir("pi-persona-native-advisory-");
	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	const previousPersona = process.env.PI_PERSONA_DEFAULT;
	process.env.PI_CODING_AGENT_DIR = root;
	try {
		const cwd = join(root, "workspace");
		const agentsDir = join(cwd, ".pi", "agents");
		await mkdir(agentsDir, { recursive: true });
		const native = ["grep", "find", "ls", ...(process.platform === "win32" ? ["powershell"] : [])];
		await writeFile(join(agentsDir, "quiet.md"), `---\nname: quiet\npersona: true\ntools:\n  deny: [${native.join(", ")}]\n---\nQuiet supervisor.\n`);
		for (const name of ["dev", "magi"]) {
			await copyFile(new URL(`../../personas/${name}.md`, import.meta.url), join(agentsDir, `${name}.md`));
		}
		await writeFile(join(agentsDir, "custom.md"), "---\nname: custom\npersona: true\npreferredTools: [ls, project_index, find, code_outline, missing_tool]\n---\nCustom supervisor.\n");
		await writeFile(join(agentsDir, "empty.md"), "---\nname: empty\npersona: true\npreferredTools: []\n---\nSupervisor without tool preferences.\n");
		const provider = "native-advisory-offline";
		const faux = fauxProvider({ provider, models: [{ id: "local" }] });
		const runtime = await ModelRuntime.create({ authPath: join(root, "auth.json"), modelsPath: null,
			modelsStorePath: join(root, "models.json"), refreshOnCreate: false, allowModelNetwork: false });
		runtime.registerNativeProvider(faux.provider);
		await runtime.setRuntimeApiKey(provider, "offline-test-key");
		const missing = native.filter((name) => name !== "find");
		for (const scenario of [
			{ mode: "tui", expected: missing, exerciseLifecycle: true },
			{ mode: "tui", expected: missing.filter((name) => name !== "grep"), excludeTools: ["gr*"] },
			{ mode: "tui", expected: [], tools: ["read"] },
			{ mode: "tui", expected: [], persona: "quiet" },
			{ mode: "tui", expected: missing, persona: "dev" },
			{ mode: "tui", expected: ["grep", "ls", "code_outline", ...(process.platform === "win32" ? ["powershell"] : [])], persona: "dev", inactiveTool: "code_outline" },
			{ mode: "tui", expected: ["council", ...missing], persona: "magi", inactiveTool: "council" },
			{ mode: "tui", expected: ["ls", "project_index", ...missing.filter(name => name !== "ls")], persona: "custom" },
			{ mode: "tui", expected: missing.filter(name => name !== "ls"), persona: "custom", excludeTools: ["ls", "project_index"] },
			{ mode: "tui", expected: [], persona: "empty" },
			{ mode: "tui", expected: [], startReason: "reload", exerciseSwitch: true },
			{ mode: "tui", expected: [], startReason: "reload" },
			{ mode: "rpc", expected: [], persona: "custom" },
			{ mode: "print", expected: [] },
		] as const) {
			if ("persona" in scenario) process.env.PI_PERSONA_DEFAULT = scenario.persona;
			else delete process.env.PI_PERSONA_DEFAULT;
			const inactiveTool = "inactiveTool" in scenario ? scenario.inactiveTool : undefined;
			const settings = SettingsManager.inMemory({ defaultTools: ["+find"], retry: { enabled: false }, compaction: { enabled: false } });
			const loader = new DefaultResourceLoader({ cwd, agentDir: root, settingsManager: settings,
				noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true,
				...(inactiveTool ? { additionalExtensionPaths: [fileURLToPath(new URL("../../src/extension.ts", import.meta.url))] } : {}),
				extensionFactories: [(pi) => {
					pi.registerTool({ ...makeCodeOutlineTool(), name: "project_index", defaultActive: false });
					if (!inactiveTool) return piPersona(pi);
				}],
			});
			await loader.reload();
			const { session } = await createAgentSession({ cwd, agentDir: root, model: faux.models[0]!, modelRuntime: runtime,
				settingsManager: settings, resourceLoader: loader, sessionManager: SessionManager.inMemory(cwd),
				...("excludeTools" in scenario ? { excludeTools: [...scenario.excludeTools] } : {}),
				...("tools" in scenario ? { tools: [...scenario.tools] } : {}),
				...("startReason" in scenario ? { sessionStartEvent: { type: "session_start", reason: scenario.startReason } } : {}),
			});
			const notices: Array<{ text: string; level: string | undefined }> = [];
			const errors: unknown[] = [];
			const uiContext = {
				notify: (text: string, level?: string) => notices.push({ text, level }),
				setStatus: () => {},
				setWidget: () => {},
			} as unknown as ExtensionUIContext;
			const advisories = () => notices.filter(({ text }) => text.startsWith("pi-persona: ") && text.includes("tools inactive."));
			try {
				if (inactiveTool) {
					assert.ok(session.getActiveToolNames().includes(inactiveTool));
					session.setActiveToolsByName(session.getActiveToolNames().filter(name => name !== inactiveTool));
				}
				await session.bindExtensions({ mode: scenario.mode, uiContext, onError: (error) => errors.push(error) });
				assert.deepEqual(errors, [], "session startup ran without extension errors");
				assert.deepEqual(advisories().map(({ text, level }) => [text.match(/\+\w+/g), level]),
					scenario.expected.length ? [[scenario.expected.map((name) => `+${name}`), "info"]] : []);
				for (const { text } of advisories()) assert.match(text, /to Pi's defaultTools/);
				if (inactiveTool) assert.ok(!session.getActiveToolNames().includes(inactiveTool));
				for (const name of missing) assert.ok(!session.getActiveToolNames().includes(name), `${name} stays inactive`);
				if ("persona" in scenario && scenario.persona === "dev") {
					await session.prompt("/doctor");
					const preferred = ["find", "grep", "ls", "code_outline", ...(process.platform === "win32" ? ["powershell"] : [])];
					assert.ok(notices.at(-1)?.text.includes(`preferred tools: ${preferred.join(", ")} (active:`));
				}
				if ("persona" in scenario && scenario.persona === "custom") {
					await session.prompt("/doctor");
					assert.match(notices.at(-1)?.text ?? "", /preferred tools: ls, project_index, find, code_outline, missing_tool \(active: find, code_outline\)/);
					assert.ok(!session.getActiveToolNames().includes("project_index"), "advice leaves the extension tool inactive");
					if (scenario.mode === "rpc") {
						await session.prompt("/persona dev");
						assert.doesNotMatch(notices.at(-1)?.text ?? "", /defaultTools/);
						await session.prompt("/persona off");
					}
				}
				if ("exerciseSwitch" in scenario) {
					await session.prompt("/persona custom");
					assert.match(notices.at(-1)?.text ?? "", /^persona: .* active\nrecommended tools inactive\. Add \+ls, \+project_index, \+grep/);
					const runner = session.extensionRunner!;
					const cycle = runner.getShortcuts({}).get("f8")!;
					await cycle.handler(runner.createContext()); // custom -> dev
					assert.deepEqual(advisories(), [], "Dev adds no new advice after custom's combined notice");
					await session.prompt("/persona custom");
					assert.doesNotMatch(notices.at(-1)?.text ?? "", /defaultTools/, "do not repeat the same advice");
					await cycle.handler(runner.createContext());
					assert.equal(advisories().length, 0, "F8 still must not repeat any of those names");
					for (const name of missing) assert.ok(!session.getActiveToolNames().includes(name), `selecting a preference leaves ${name} inactive`);
					await session.prompt("/persona off");
				}
				if ("exerciseLifecycle" in scenario) {
					let providerContext = "";
					faux.setResponses([(context) => { providerContext = JSON.stringify(context.messages); return fauxAssistantMessage("done"); }]);
					await session.prompt("Reply with done.");
					assert.match(providerContext, /Reply with done/);
					assert.doesNotMatch(providerContext, /native tools inactive/);
					for (const reason of ["reload", "resume", "new", "fork", "startup"] as const) {
						await session.extensionRunner?.emit({ type: "session_start", reason });
					}
					await session.prompt("/doctor");
					assert.match(notices.at(-1)?.text ?? "", /\nnative tools inactive\. Add \+grep/);
					assert.equal(advisories().length, 1, "turns and subsequent lifecycle events do not repeat the notice");
					assert.deepEqual(errors, [], "turn and lifecycle hooks completed");
				}
			} finally {
				await session.extensionRunner?.emit({ type: "session_shutdown", reason: "quit" });
				session.dispose();
			}
		}
	} finally {
		if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
		if (previousPersona === undefined) delete process.env.PI_PERSONA_DEFAULT;
		else process.env.PI_PERSONA_DEFAULT = previousPersona;
	}
});

test("/doctor fix asks in the TUI only, rechecks the proposal and edits just the user tool list without inference", { timeout: 30_000 }, async () => {
	const root = tempDir("pi-doctor-fix-");
	const file = join(root, "settings.json");
	const original = '{\r\n  "custom": {"value": 9007199254740993},\r\n  "defaultTools": ["+find"]\r\n}\r\n';
	const project = join(root, "workspace", ".pi", "settings.json");
	await mkdir(join(root, "workspace", ".pi"), { recursive: true });
	const before = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = root;
	try {
		const cwd = join(root, "workspace");
		const faux = fauxProvider({ provider: "doctor-offline", models: [{ id: "local" }] });
		const runtime = await ModelRuntime.create({ authPath: join(root, "auth.json"), modelsPath: null,
			modelsStorePath: join(root, "models.json"), refreshOnCreate: false, allowModelNetwork: false });
		runtime.registerNativeProvider(faux.provider);
		for (const mode of ["late", "tui", "rpc", "project", "empty", "implicit"] as const) {
			const implicit = mode === "implicit" || mode === "late";
			const user = implicit ? '\uFEFF{\n  "theme": "dark"\n}\n' : mode === "empty" ? '{"defaultTools":[]}' : original;
			const local = mode === "project" ? '{"defaultTools":["+project_only"]}' : '{}';
			await writeFile(file, user);
			await writeFile(project, local);
			const settings = SettingsManager.create(cwd, root, { projectTrusted: true });
			const loader = new DefaultResourceLoader({ cwd, agentDir: root, settingsManager: settings,
				noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true, extensionFactories: [piPersona,
					...(implicit ? [{ name: "codemode", factory: createCodemodeExtension(), replaceable: true, builtin: true }] : []),
					pi => {
						if (mode === "late") pi.on("session_start", async () => {
							await Promise.resolve();
							pi.setActiveTools([...pi.getActiveTools(), "codemode"]);
						});
					}] });
			await loader.reload();
			const { session } = await createAgentSession({ cwd, agentDir: root, model: faux.models[0]!, modelRuntime: runtime,
				settingsManager: settings, resourceLoader: loader, sessionManager: SessionManager.inMemory(cwd) });
			const notices: string[] = [], previews: string[] = [], errors: unknown[] = [];
			let decision: "cancel" | "race" | "save" = "cancel";
			const uiContext = { setWidget() {}, setStatus() {}, notify: (text: string) => notices.push(text),
				select: async (title: string, choices: string[]) => {
					previews.push(title);
					assert.equal(choices[0], "Cancel");
					if (decision === "race") await writeFile(file, user + " ");
					return decision === "cancel" ? choices[0] : choices[1];
				} } as unknown as ExtensionUIContext;
			try {
				await session.bindExtensions({ mode: mode === "rpc" ? "rpc" : "tui", uiContext, onError: e => errors.push(e) });
				const active = session.getActiveToolNames();
				if (mode === "late") {
					assert.ok(active.includes("codemode"));
					assert.deepEqual(notices.filter(t => t.includes("tools inactive.")), [], "later startup handler enabled codemode");
				}
				await session.prompt("/doctor");
				const report = notices.at(-1)!;
				assert.equal(previews.length, 0);
				assert.equal(await readFile(file, "utf8"), user);
				await session.prompt("/doctor fix");
				assert.equal(await readFile(file, "utf8"), user);
				if (mode === "tui") {
					assert.match(report, /"defaultTools":\s*\["\+find","\+grep","\+ls"/);
					assert.match(report, /\/doctor fix/);
					assert.equal(previews.length, 1);
					assert.ok(previews[0]!.includes(file));
					assert.match(previews[0]!, /\+grep/);
					assert.doesNotMatch(previews[0]!, /custom|900719/);
					decision = "race";
					await session.prompt("/doctor fix");
					assert.equal(await readFile(file, "utf8"), user + " ", "concurrent edit survives");
					decision = "save";
					await session.prompt("/doctor fix");
					const saved = await readFile(file, "utf8");
					const expected = ["+find", "+grep", "+ls", ...(process.platform === "win32" ? ["+powershell"] : [])];
					assert.equal(saved, user.replace('["+find"]', JSON.stringify(expected)) + " ");
					assert.match(notices.at(-1)!, /\/reload/);
					await session.prompt("/doctor");
					assert.match(notices.at(-1)!, /already saved.*\/reload/i);
					assert.doesNotMatch(notices.at(-1)!, /Add \+grep/);
					await session.prompt("/doctor fix");
					assert.equal(previews.length, 3, "a pending reload cannot apply the old plan again");
					assert.equal(await readFile(file, "utf8"), saved);
					assert.deepEqual(SettingsManager.create(cwd, root).getDefaultTools(), ["read", "bash", "edit", "write", ...expected.map(t => t.slice(1))]);
				} else if (mode === "implicit") {
					assert.equal(previews.length, 1);
					assert.match(report, /inactive: codemode/);
					assert.equal(notices.filter(text => text.includes("tools inactive.") && text.startsWith("pi-persona:")).length, 1);
					decision = "save";
					await session.prompt("/doctor fix");
					const updated = await readFile(file, "utf8");
					assert.ok(updated.startsWith('\uFEFF{\n  "theme": "dark",'), notices.at(-1));
					const expected = ["grep", "find", "ls", ...(process.platform === "win32" ? ["powershell"] : []), "codemode"];
					assert.deepEqual(SettingsManager.create(cwd, root).getDefaultTools(), ["read", "bash", "edit", "write", ...expected]);
				} else {
					assert.equal(previews.length, 0);
					if (mode === "empty") assert.match(report, /defaultTools: \[\].*restrict/i);
				}
				assert.deepEqual(session.getActiveToolNames(), active);
				assert.equal(await readFile(project, "utf8"), local);
				assert.deepEqual(errors, []);
			} finally {
				await session.extensionRunner?.emit({ type: "session_shutdown", reason: "quit" });
				session.dispose();
			}
		}
		assert.equal(faux.state.callCount, 0);
	} finally {
		if (before === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = before;
	}
});

test("Pi SDK exposes native search, code-outline and image preview tools against the session cwd", { timeout: 20_000 }, async () => {
	const previousOffline = process.env.PI_OFFLINE;
	process.env.PI_OFFLINE = "1";
	const root = await mkdtemp(join(tmpdir(), "pi-persona-native-tools-"));
	const cwd = join(root, "workspace");
	await mkdir(cwd);
	await writeFile(join(cwd, "needle.txt"), "native-search-marker\n");
	const runtime = await ModelRuntime.create({ authPath: join(root, "auth.json"), modelsPath: null,
		modelsStorePath: join(root, "models.json"), refreshOnCreate: false, allowModelNetwork: false });
	const faux = fauxProvider({ provider: "native-tools-offline", models: [{ id: "local" }] });
	runtime.registerNativeProvider(faux.provider);
	const settings = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } });
	const loader = new DefaultResourceLoader({ cwd, agentDir: root, settingsManager: settings,
		noExtensions: true, noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true,
		extensionFactories: [(pi) => { pi.registerTool(makeCodeOutlineTool()); pi.registerTool(makeShowImageTool()); }] });
	await loader.reload();
	const nativeNames = nativeToolNames([
		{ name: "grep", sourceInfo: { source: "builtin" } }, { name: "find", sourceInfo: { source: "builtin" } },
		{ name: "ls", sourceInfo: { source: "builtin" } }, { name: "powershell", sourceInfo: { source: "builtin" } },
	], process.platform);
	const tools = withNativeToolDefaults(undefined, nativeNames);
	const { session } = await createAgentSession({ cwd, agentDir: root, model: faux.models[0]!, modelRuntime: runtime,
		settingsManager: settings, resourceLoader: loader, sessionManager: SessionManager.inMemory(cwd),
		...(tools !== undefined ? { tools } : {}),
	});
	try {
		const names = session.agent.state.tools.map((tool) => tool.name);
		assert.ok(names.includes("grep"));
		assert.ok(names.includes("find"));
		assert.ok(names.includes("ls"));
		assert.equal(names.includes("powershell"), process.platform === "win32");
		assert.ok(names.includes("code_outline"), "the real SDK registers the local outline tool");
		assert.ok(names.includes("show_image"), "the real SDK registers the display tool");
		const execute = async (name: string, params: Record<string, unknown>) => {
			const tool = session.agent.state.tools.find((candidate) => candidate.name === name);
			assert.ok(tool, `${name} is callable`);
			return await tool.execute(`${name}-offline-proof`, params as never, new AbortController().signal);
		};
		const grep = await execute("grep", { pattern: "native-search-marker", path: "." });
		assert.match(grep.content.map((part) => part.type === "text" ? part.text : "").join("\n"), /needle\.txt/);
		const find = await execute("find", { pattern: "*.txt", path: "." });
		assert.match(find.content.map((part) => part.type === "text" ? part.text : "").join("\n"), /needle\.txt/);
		const ls = await execute("ls", { path: "." });
		assert.match(ls.content.map((part) => part.type === "text" ? part.text : "").join("\n"), /needle\.txt/);
		const pixel = new PNG({ width: 1, height: 1 });
		pixel.data.set([255, 0, 0, 128]);
		await writeFile(join(cwd, "pixel.png"), PNG.sync.write(pixel));
		const image = await execute("show_image", { path: "pixel.png", mode: "ascii" });
		assert.deepEqual(image.content.map((part) => part.type), ["text"], "display pixels never enter model content");
		assert.deepEqual(image.structuredContent, { path: join(cwd, "pixel.png"), mimeType: "image/png", width: 1, height: 1,
			previewWidth: 1, previewHeight: 1, frame: "first" }, "codemode receives the small metadata contract");
		assert.ok((image.details as { image?: { pngBase64?: string } }).image?.pngBase64, "the TUI gets its serialized preview");
		await writeFile(join(cwd, "fixture.tsx"), "// function fake() {}\nclass Box { hiddenMethod() {} }\n");
		const tsx = await execute("code_outline", { path: "fixture.tsx" });
		assert.deepEqual((tsx.details as { symbols: Array<{ name: string }> }).symbols.map((symbol) => symbol.name), ["Box", "hiddenMethod"]);
		assert.match(tsx.content.map((part) => part.type === "text" ? part.text : "").join("\n"), /language="TypeScript JSX" grammar="tsx"/);
		await writeFile(join(cwd, "fixture.py"), "# def fake():\ndef load():\n    class Worker:\n        def run(self):\n            pass\n");
		const python = await execute("code_outline", { path: "fixture.py" });
		assert.deepEqual((python.details as { symbols: Array<{ name: string; startLine: number; endLine: number }> }).symbols.map((symbol) => [symbol.name, symbol.startLine, symbol.endLine]), [["load", 2, 5], ["Worker", 3, 5], ["run", 4, 5]]);
		assert.match(python.content.map((part) => part.type === "text" ? part.text : "").join("\n"), /language="Python" grammar="python"/);
		await writeFile(join(cwd, "fixture.cs"), "namespace N {\n class C { void M() {} }\n}\n");
		const csharp = await execute("code_outline", { path: "fixture.cs" });
		assert.deepEqual((csharp.details as { symbols: Array<{ name: string }> }).symbols.map((symbol) => symbol.name), ["N", "C", "M"]);
		assert.match(csharp.content.map((part) => part.type === "text" ? part.text : "").join("\n"), /language="C#" grammar="c-sharp"/);
		if (process.platform === "win32") {
			const powershell = await execute("powershell", { command: 'Write-Output "PERSONA_NATIVE_PS_OK"' });
			assert.match(powershell.content.map((part) => part.type === "text" ? part.text : "").join("\n"), /PERSONA_NATIVE_PS_OK/);
		}
		const restricted = await createAgentSession({ cwd, agentDir: root, model: faux.models[0]!, modelRuntime: runtime,
			settingsManager: SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } }),
			resourceLoader: loader, sessionManager: SessionManager.inMemory(cwd), tools: [],
		});
		try {
			assert.deepEqual(restricted.session.agent.state.tools.map((tool) => tool.name), [], "explicit empty allowlist stays empty");
		} finally {
			await restricted.session.extensionRunner?.emit({ type: "session_shutdown", reason: "quit" });
			restricted.session.dispose();
		}
		const excludedTools = withNativeToolDefaults(undefined, nativeNames);
		const excluded = await createAgentSession({ cwd, agentDir: root, model: faux.models[0]!, modelRuntime: runtime,
			settingsManager: SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } }),
			resourceLoader: loader, sessionManager: SessionManager.inMemory(cwd), excludeTools: ["gr*", "show_image"],
			...(excludedTools !== undefined ? { tools: excludedTools } : {}),
		});
		try {
			assert.ok(!excluded.session.agent.state.tools.some((tool) => tool.name === "grep"), "Pi's exclusion matcher remains authoritative");
			assert.ok(!excluded.session.agent.state.tools.some((tool) => tool.name === "show_image"), "display tool exclusions remain authoritative");
			assert.ok(excluded.session.agent.state.tools.some((tool) => tool.name === "find"));
		} finally {
			await excluded.session.extensionRunner?.emit({ type: "session_shutdown", reason: "quit" });
			excluded.session.dispose();
		}
		assert.equal(faux.state.callCount, 0, "no provider requests");
	} finally {
		await session.extensionRunner?.emit({ type: "session_shutdown", reason: "quit" });
		session.dispose();
		await rm(root, { recursive: true, force: true });
		if (previousOffline === undefined) delete process.env.PI_OFFLINE;
		else process.env.PI_OFFLINE = previousOffline;
	}
});

test("production in-process engine uses the real Pi SDK outline grant with local faux responses only", { timeout: 20_000 }, async () => {
	const root = await mkdtemp(join(tmpdir(), "pi-persona-outline-inproc-"));
	const cwd = join(root, "workspace");
	await mkdir(cwd);
	await writeFile(join(cwd, "fixture.tsx"), "// function fake() {}\nclass Box { hiddenMethod() {} }\n");
	await writeFile(join(cwd, "fixture.py"), "def load():\n    class Worker:\n        def run(self):\n            pass\n");
	const provider = "outline-inproc-offline";
	const faux = fauxProvider({ provider, models: [{ id: "local" }] });
	const runtime = await ModelRuntime.create({ authPath: join(root, "auth.json"), modelsPath: null,
		modelsStorePath: join(root, "models.json"), refreshOnCreate: false, allowModelNetwork: false });
	runtime.registerNativeProvider(faux.provider);
	await runtime.setRuntimeApiKey(provider, "test-key-not-transmitted");
	let transcript = "";
	faux.setResponses([
		fauxAssistantMessage(fauxToolCall("code_outline", { path: "fixture.tsx" }, { id: "outline-tsx" })),
		fauxAssistantMessage(fauxToolCall("code_outline", { path: "fixture.py" }, { id: "outline-python" })),
		(context) => { transcript = JSON.stringify(context.messages); return fauxAssistantMessage("outline complete"); },
	]);
	const engine = makeInProcessEngine({ cwd, agentDir: root, modelRegistry: new ModelRegistry(runtime),
		resolveAgent: (name) => ({ name, model: `${provider}/local`, tools: ["code_outline"], systemPrompt: "Use the granted outline tool.", source: "<integration>" }),
	});
	try {
		const result = await engine.run({ agent: "scout", task: "Outline fixture.tsx and fixture.py." });
		assert.equal(result.ok, true, result.error);
		assert.match(transcript, /hiddenMethod/);
		assert.match(transcript, /Worker/);
		assert.match(transcript, /"grammar":"tsx"/);
		assert.match(transcript, /"grammar":"python"/);
		assert.equal(faux.state.callCount, 3, "only the local faux provider was called; no external model or network requests");
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("in-process SDK skips extra native defaults for explicit root CLI selectors while honoring per-leg grants", { timeout: 20_000 }, async () => {
	const root = await mkdtemp(join(tmpdir(), "pi-persona-cli-tool-clamp-"));
	const previousArgv = process.argv;
	const provider = "native-cli-clamp-offline";
	const faux = fauxProvider({ provider, models: [{ id: "local" }] });
	const runtime = await ModelRuntime.create({ authPath: join(root, "auth.json"), modelsPath: null,
		modelsStorePath: join(root, "models.json"), refreshOnCreate: false, allowModelNetwork: false });
	runtime.registerNativeProvider(faux.provider);
	await runtime.setRuntimeApiKey(provider, "offline-test-key");
	const engine = makeInProcessEngine({ cwd: root, agentDir: root, modelRegistry: new ModelRegistry(runtime),
		resolveAgent: (name) => ({ name, model: `${provider}/local`, systemPrompt: "test", source: "<integration>", ...(name === "excluded" ? { excludeTools: ["gr*"] } : {}) }),
	});
	try {
		const observed = async (agent: string, tools?: string[]) => {
			let names: string[] | undefined;
			faux.setResponses([(context) => {
				const active = new Set<string>();
				for (const message of context.messages) if (message.role === "system") {
					for (const tool of message.toolsAdded ?? []) active.add(tool.name);
					for (const tool of message.toolsRemoved ?? []) active.delete(tool.name);
				}
				names = [...active];
				return fauxAssistantMessage("done");
			}]);
			const result = await engine.run({ agent, task: "Do nothing.", ...(tools !== undefined ? { tools } : {}) });
			assert.equal(result.ok, true, result.error);
			assert.ok(names, "provider must receive a tool loadout");
			return names;
		};
		process.argv = [...previousArgv];
		assert.ok((await observed("default")).includes("grep"), "implicit defaults include native search");
		process.argv = [...previousArgv, "--tools", "read,bash,edit,write"];
		const selected = await observed("selected");
		for (const name of ["grep", "find", "ls", "powershell"]) assert.ok(!selected.includes(name), `${name} is not added as an automatic native default`);
		assert.ok((await observed("granted", ["grep"])).includes("grep"), "an explicit per-leg grant remains authoritative");
		assert.deepEqual(await observed("empty", []), [], "an explicit empty per-leg grant remains empty");
		assert.ok(!(await observed("excluded", ["grep"])).includes("grep"), "per-leg exclusions still win over a grant");
	} finally {
		process.argv = previousArgv;
		await rm(root, { recursive: true, force: true });
	}
});

test("disabled Persona stays inert unless the captured dedicated leg marker is set", { timeout: 20_000 }, async () => {
	const root = await mkdtemp(join(tmpdir(), "pi-persona-native-leg-"));
	const faux = fauxProvider({ provider: "native-tools-leg", models: [{ id: "local" }] });
	const runtime = await ModelRuntime.create({ authPath: join(root, "auth.json"), modelsPath: null,
		modelsStorePath: join(root, "models.json"), refreshOnCreate: false, allowModelNetwork: false });
	runtime.registerNativeProvider(faux.provider);
	const savedDisable = process.env.PI_PERSONA_DISABLE;
	const savedLeg = process.env.PI_PERSONA_LEG;
	const savedOutline = process.env.PI_PERSONA_CODE_OUTLINE;
	try {
		for (const state of [
			{ disabled: false, leg: false, outline: false },
			{ disabled: false, leg: false, outline: false, noBuiltin: true },
			{ disabled: true, leg: false, outline: false },
			{ disabled: true, leg: true, outline: false },
			{ disabled: true, leg: true, outline: true },
		]) {
			if (state.disabled) process.env.PI_PERSONA_DISABLE = "1";
			else delete process.env.PI_PERSONA_DISABLE;
			if (state.leg) process.env.PI_PERSONA_LEG = "1";
			else delete process.env.PI_PERSONA_LEG;
			if (state.outline) process.env.PI_PERSONA_CODE_OUTLINE = "1";
			else delete process.env.PI_PERSONA_CODE_OUTLINE;
			const settings = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } });
			const loader = new DefaultResourceLoader({ cwd: root, agentDir: root, settingsManager: settings,
				noSkills: true, noContextFiles: true, noPromptTemplates: true, noThemes: true,
				extensionFactories: [(pi) => piPersona(pi)],
			});
			await loader.reload();
			const { session } = await createAgentSession({ cwd: root, agentDir: root, model: faux.models[0]!, modelRuntime: runtime,
				settingsManager: settings, resourceLoader: loader, sessionManager: SessionManager.inMemory(root),
				...(state.noBuiltin ? { noTools: "builtin" as const } : {}),
			});
			try {
				await session.bindExtensions({ mode: "rpc" });
				const names = session.agent.state.tools.map((tool) => tool.name);
				assert.equal(names.includes("grep"), (!state.disabled || state.leg) && !state.noBuiltin,
					state.leg ? "delegated leaf has grep" : state.disabled ? "user-disabled supervisor has no new tools" : "normal supervisor has grep");
				if (state.disabled && !state.outline) {
					assert.ok(!names.includes("delegate") && !names.includes("council") && !names.includes("flow"));
					assert.equal(names.includes("code_outline"), false, "disabled supervisors and ungranted leaf legs get no outline tool");
				} else if (state.disabled && state.outline) {
					assert.equal(names.includes("code_outline"), true, "a no-broker child receives only the adapter's explicit marker grant");
					const sourcePath = join(root, "broker-off.py");
					await writeFile(sourcePath, "def child_symbol():\n    pass\n");
					const outline = session.agent.state.tools.find((tool) => tool.name === "code_outline")!;
					const result = await outline.execute("offline-child-outline", { path: sourcePath }, new AbortController().signal);
					assert.deepEqual((result.details as { symbols: Array<{ name: string }> }).symbols.map((symbol) => symbol.name), ["child_symbol"]);
				} else if (!state.leg) {
					const outline = session.agent.state.tools.find((tool) => tool.name === "code_outline");
					assert.ok(outline, "enabled root supervisor receives the tool through the real extension");
					const sourcePath = join(root, "root.py");
					await writeFile(sourcePath, "def root_symbol():\n    pass\n");
					const result = await outline.execute("root-outline", { path: sourcePath }, new AbortController().signal);
					assert.deepEqual((result.details as { symbols: Array<{ name: string; kind: string; startLine: number; endLine: number }> }).symbols, [{ name: "root_symbol", kind: "function", startLine: 1, endLine: 2 }]);
				}
			} finally {
				await session.extensionRunner?.emit({ type: "session_shutdown", reason: "quit" });
				session.dispose();
			}
		}
	} finally {
		if (savedDisable === undefined) delete process.env.PI_PERSONA_DISABLE;
		else process.env.PI_PERSONA_DISABLE = savedDisable;
		if (savedLeg === undefined) delete process.env.PI_PERSONA_LEG;
		else process.env.PI_PERSONA_LEG = savedLeg;
		if (savedOutline === undefined) delete process.env.PI_PERSONA_CODE_OUTLINE;
		else process.env.PI_PERSONA_CODE_OUTLINE = savedOutline;
		await rm(root, { recursive: true, force: true });
	}
});
