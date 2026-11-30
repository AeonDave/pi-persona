import assert from "node:assert/strict";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { contentText, fauxAssistantMessage, fauxProvider, fauxToolCall, type TranscriptContext } from "@earendil-works/pi-ai";
import { createAgentSession, createCodemodeExtension, DefaultResourceLoader, ModelRegistry, ModelRuntime, SessionManager, SettingsManager, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { makeInProcessEngine } from "../../src/engine/inproc.ts";
import projectInstructions from "../../src/project-instructions.ts";
import { tempDir } from "../setup/temp-dir.ts";

const localRule = "Use the narrower scope's WIDGET_RULE when modifying files.";
const rootRule = "ROOT_INSTRUCTIONS_AVAILABLE";
const projection = "[Nested project instructions]";

async function fixture(t: TestContext, options: { codemode?: boolean; noContextFiles?: boolean; noRead?: boolean; noWorkspaceContext?: boolean; guard?: ExtensionFactory } = {}) {
	const cwd = tempDir("project-instructions-sdk-");
	const agentDir = join(cwd, "agent-dir");
	await mkdir(agentDir);
	await mkdir(join(cwd, "nested"));
	await writeFile(join(cwd, "nested", "AGENTS.md"), localRule);
	await writeFile(join(cwd, "nested", "widget.ts"), "original");
	if (options.noWorkspaceContext) await writeFile(join(agentDir, "AGENTS.md"), rootRule);
	else await writeFile(join(cwd, "AGENTS.md"), rootRule);
	const settings = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false, keepRecentTokens: 1 }, ...(options.codemode ? { codemode: { mode: "on" } } : {}) });
	const runtime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null, modelsStorePath: join(agentDir, "models.json"), refreshOnCreate: false, allowModelNetwork: false });
	const faux = fauxProvider({ provider: "project-instructions-faux", models: [{ id: "offline" }] });
	runtime.registerNativeProvider(faux.provider);
	await runtime.setRuntimeApiKey(faux.provider.name, "synthetic-test-key");
	const factories: ExtensionFactory[] = [projectInstructions, (pi) => {
		pi.on("session_before_compact", ({ preparation }) => ({
			compaction: { summary: "Offline compaction input", firstKeptEntryId: preparation.firstKeptEntryId, tokensBefore: preparation.tokensBefore },
		}));
		if (options.codemode) pi.on("before_agent_start", () => ({ systemPrompt: "Forced system prompt fixture" }));
	}];
	if (options.codemode) factories.push(createCodemodeExtension());
	if (options.guard) factories.push(options.guard);
	const manager = SessionManager.inMemory(cwd);
	for (let index = 0; index < 3; index++) {
		manager.appendMessage({ role: "user", content: "prior input ".repeat(60), timestamp: index * 2 });
		manager.appendMessage(fauxAssistantMessage("prior answer"));
	}
	const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager: settings, extensionFactories: factories, noExtensions: true, noContextFiles: options.noContextFiles ?? false, noSkills: true, noPromptTemplates: true, noThemes: true });
	await loader.reload();
	const { session } = await createAgentSession({
		cwd, agentDir, model: faux.models[0]!, modelRuntime: runtime, settingsManager: settings, resourceLoader: loader, sessionManager: manager,
		tools: [...(options.noRead ? [] : ["read"]), "write", "edit", ...(options.codemode ? ["codemode"] : [])],
		...(options.noRead ? { excludeTools: ["read"] } : {}),
	});
	t.after(async () => {
		await session.abort();
		await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
		session.dispose();
	});
	await session.bindExtensions({ mode: "rpc" });
	const requests: TranscriptContext["messages"][] = [];
	function promptWith(...responses: ReturnType<typeof fauxAssistantMessage>[]) {
		faux.setResponses([...responses, fauxAssistantMessage("done")].map((response) => (context) => {
			requests.push(structuredClone(context.messages));
			return response;
		}));
		return session.prompt("Apply the requested change.");
	}
	return { cwd, manager, session, requests, promptWith };
}

function call(tool: string, args: Parameters<typeof fauxToolCall>[1], id: string) {
	return fauxAssistantMessage(fauxToolCall(tool, args, { id }), { stopReason: "toolUse" });
}

function write(path: string, id: string) {
	return call("write", { path, content: "updated" }, id);
}

function result(messages: TranscriptContext["messages"], id: string) {
	const message = messages.find((entry) => entry.role === "toolResult" && entry.toolCallId === id);
	assert.ok(message?.role === "toolResult", `result for ${id}`);
	return { error: message.isError, text: contentText(message.content) };
}

test("a scoped write waits for a whole authorized read and a model request", async (t) => {
	const { cwd, requests, promptWith } = await fixture(t);
	const widget = join("nested", "widget.ts");
	await promptWith(
		call("read", { path: widget }, "discover"),
		write(widget, "blocked"),
		call("read", { path: join("nested", "AGENTS.md") }, "guidance"),
		write(widget, "edited"),
	);
	assert.doesNotMatch(JSON.stringify(requests[0]), /WIDGET_RULE|Nested project instructions/);
	assert.match(JSON.stringify(requests[1]), /Nested project instructions/);
	assert.doesNotMatch(JSON.stringify(requests[1]), /WIDGET_RULE/);
	assert.deepEqual(result(requests[2]!, "blocked").error, true);
	assert.match(result(requests[2]!, "blocked").text, /read.*nested.*AGENTS\.md/i);
	assert.match(JSON.stringify(requests[3]), /WIDGET_RULE/);
	assert.equal(JSON.stringify(requests[3]).split("WIDGET_RULE").length - 1, 1, "Pi already exposes the whole direct read");
	assert.equal(result(requests[4]!, "edited").error, false);
	assert.equal(await readFile(join(cwd, widget), "utf8"), "updated");
	assert.equal(JSON.stringify(requests[3]).split(rootRule).length - 1, 1);
});

test("real codemode cannot edit in the request that first reads discarded guidance", async (t) => {
	const { cwd, manager, requests, promptWith, session } = await fixture(t, { codemode: true });
	await promptWith(call("codemode", { code: [
		'await tools.read({ path: "nested/AGENTS.md" });',
		'await tools.write({ path: "nested/widget.ts", content: "too early" });',
		'console.log("outer script only");',
	].join("\n") }, "script"));
	assert.equal(await readFile(join(cwd, "nested", "widget.ts"), "utf8"), "original");
	assert.doesNotMatch(result(requests[1]!, "script").text, /WIDGET_RULE/);
	assert.match(JSON.stringify(requests[1]), /\[Nested project instructions\].*WIDGET_RULE/);
	assert.match(JSON.stringify(requests[1]), /Forced system prompt fixture/);
	assert.ok(!JSON.stringify(manager.getEntries()).includes(projection), "the request projection is not a session entry");
	await session.compact();
	await promptWith(write("nested/widget.ts", "after-compaction"));
	assert.match(JSON.stringify(requests[2]), /\[Nested project instructions\].*WIDGET_RULE/);
	assert.equal(result(requests[3]!, "after-compaction").error, false);
	assert.equal(await readFile(join(cwd, "nested", "widget.ts"), "utf8"), "updated");
});

test("a later read-result policy can withhold guidance from the request", async (t) => {
	const { cwd, requests, promptWith } = await fixture(t, { guard: (pi) => {
		pi.on("tool_result", ({ toolName }) => {
			if (toolName === "read") return { content: [{ type: "text", text: "Filtered by policy" }] };
		});
	} });
	await promptWith(call("read", { path: "nested/AGENTS.md" }, "filtered"), write("nested/widget.ts", "closed"));
	assert.doesNotMatch(JSON.stringify(requests), /WIDGET_RULE/);
	assert.match(result(requests[2]!, "closed").text, /filtered|policy|unavailable/i);
	assert.equal(await readFile(join(cwd, "nested", "widget.ts"), "utf8"), "original");
});

test("a native read denied by policy cannot authorize the scoped write", async (t) => {
	const { cwd, requests, promptWith } = await fixture(t, { guard: (pi) => {
		pi.on("tool_call", ({ toolName }) => {
			if (toolName === "read") return { block: true, reason: "File policy denies the guidance read" };
		});
	} });
	await promptWith(call("read", { path: "nested/AGENTS.md" }, "denied"), write("nested/widget.ts", "closed"));
	assert.doesNotMatch(JSON.stringify(requests), /WIDGET_RULE/);
	assert.match(result(requests[2]!, "denied").text, /File policy denies the guidance read/);
	assert.equal(result(requests[2]!, "closed").error, true);
	assert.equal(await readFile(join(cwd, "nested", "widget.ts"), "utf8"), "original");
});

test("a restricted worker cannot acquire guidance through its write grant", async (t) => {
	const { cwd, requests, promptWith } = await fixture(t, { noRead: true });
	await promptWith(write("nested/widget.ts", "restricted"));
	assert.doesNotMatch(JSON.stringify(requests), /WIDGET_RULE/);
	assert.match(result(requests[1]!, "restricted").text, /native read.*unavailable/i);
	assert.equal(await readFile(join(cwd, "nested", "widget.ts"), "utf8"), "original");
});

for (const option of ["noContextFiles", "noWorkspaceContext"] as const) {
	test(`the independent extension stays inactive with ${option}`, async (t) => {
		const { cwd, requests, promptWith } = await fixture(t, { [option]: true });
		await promptWith(write("nested/widget.ts", "permitted"));
		assert.doesNotMatch(JSON.stringify(requests), /WIDGET_RULE|Nested project instructions/);
		assert.equal(result(requests[1]!, "permitted").error, false);
		assert.equal(await readFile(join(cwd, "nested", "widget.ts"), "utf8"), "updated");
	});
}

test("native edit rechecks amended guidance and requires fresh delivery after reload", async (t) => {
	const { cwd, requests, promptWith, session } = await fixture(t);
	const guidance = join(cwd, "nested", "AGENTS.md");
	const widget = join(cwd, "nested", "widget.ts");
	const edit = (id: string, oldText: string, newText: string) => call("edit", {
		path: pathToFileURL(widget).href, edits: [{ oldText, newText }],
	}, id);
	await promptWith(call("read", { path: guidance, limit: 1 }, "partial"), edit("partial-blocked", "original", "partial"));
	assert.equal(result(requests.at(-1)!, "partial-blocked").error, true);
	await promptWith(call("read", { path: guidance }, "first-read"), edit("first-edit", "original", "first"));
	assert.equal(result(requests.at(-1)!, "first-edit").error, false);
	await writeFile(guidance, "NEW_SCOPE_RULE\r\nUse the revised local instructions.\r\n");
	await promptWith(edit("amended-blocked", "first", "old-guidance"),
		call("read", { path: guidance }, "amended-read"), edit("amended-edit", "first", "revised"));
	assert.equal(result(requests.at(-1)!, "amended-blocked").error, true);
	assert.equal(result(requests.at(-1)!, "amended-edit").error, false);
	await session.reload();
	await promptWith(edit("reload-blocked", "revised", "after reload"));
	assert.equal(result(requests.at(-1)!, "reload-blocked").error, true);
	assert.equal(await readFile(widget, "utf8"), "revised");
});

test("oversized instructions and workspace links do not authorize a write", async (t) => {
	const { cwd, requests, promptWith } = await fixture(t);
	const outside = tempDir("project-instructions-outside-");
	await writeFile(join(outside, "AGENTS.md"), "OUTSIDE_SCOPE_PAYLOAD");
	await writeFile(join(outside, "widget.ts"), "outside");
	await symlink(outside, join(cwd, "alias"), process.platform === "win32" ? "junction" : "dir");
	await symlink(join(cwd, "nested"), join(outside, "inbound"), process.platform === "win32" ? "junction" : "dir");
	await writeFile(join(cwd, "nested", "AGENTS.md"), "OVERSIZED_GUIDANCE".repeat(600));
	await promptWith(write("nested/widget.ts", "oversized"), write("alias/widget.ts", "outside"), write(join(outside, "inbound", "widget.ts"), "inbound"));
	assert.match(result(requests.at(-1)!, "oversized").text, /exceeds 8192 bytes/);
	assert.match(result(requests.at(-1)!, "outside").text, /outside the workspace/);
	assert.match(result(requests.at(-1)!, "inbound").text, /exceeds 8192 bytes/);
	assert.doesNotMatch(JSON.stringify(requests), /OUTSIDE_SCOPE_PAYLOAD|OVERSIZED_GUIDANCE/);
	assert.equal(await readFile(join(cwd, "nested", "widget.ts"), "utf8"), "original");
	assert.equal(await readFile(join(outside, "widget.ts"), "utf8"), "outside");
});

test("an override takes priority and the nested target still inherits its parent scope", async (t) => {
	const { cwd, requests, promptWith } = await fixture(t);
	await writeFile(join(cwd, "nested", "AGENTS.override.md"), "OVERRIDE_RULE");
	await mkdir(join(cwd, "nested", "child"));
	await writeFile(join(cwd, "nested", "child", "AGENTS.md"), "CHILD_RULE");
	const target = "nested/child/widget.ts";
	await promptWith(call("read", { path: "nested/AGENTS.md" }, "lower-priority"),
		call("read", { path: "nested/child/AGENTS.md" }, "child-scope"),
		write(target, "override-required"),
		call("read", { path: "nested/AGENTS.override.md" }, "override-scope"),
		write(target, "both-projected"));
	assert.match(result(requests.at(-1)!, "override-required").text, /AGENTS\.override\.md/);
	assert.equal(result(requests.at(-1)!, "both-projected").error, false);
	assert.equal(await readFile(join(cwd, target), "utf8"), "updated");
});

test("a real in-process worker discovers the standalone extension and inherits CLI context opt-out", async (t) => {
	const cwd = tempDir("project-instructions-worker-");
	const agentDir = tempDir("project-instructions-profile-");
	const packagePath = fileURLToPath(new URL("../../", import.meta.url));
	await writeFile(join(agentDir, "settings.json"), JSON.stringify({ packages: [{ source: packagePath, extensions: ["src/project-instructions.ts"] }] }));
	await mkdir(join(cwd, "nested"));
	await writeFile(join(cwd, "AGENTS.md"), rootRule);
	await writeFile(join(cwd, "nested", "AGENTS.md"), localRule);
	await writeFile(join(cwd, "nested", "widget.ts"), "original");
	const runtime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null, modelsStorePath: join(agentDir, "models.json"), refreshOnCreate: false, allowModelNetwork: false });
	const faux = fauxProvider({ provider: "project-instructions-worker-faux", models: [{ id: "offline" }] });
	runtime.registerNativeProvider(faux.provider);
	await runtime.setRuntimeApiKey(faux.provider.name, "synthetic-test-key");
	const engine = makeInProcessEngine({ cwd, agentDir, modelRegistry: new ModelRegistry(runtime),
		resolveAgent: () => ({ name: "worker", source: "test", systemPrompt: "Test worker instructions." }) });
	const originalArgv = process.argv;
	t.after(() => { process.argv = originalArgv; });
	for (const disabled of [false, true]) {
		process.argv = [originalArgv[0]!, originalArgv[1]!, ...(disabled ? ["-nc"] : [])];
		const requests: TranscriptContext["messages"][] = [];
		faux.setResponses([write("nested/widget.ts", "worker-write"), fauxAssistantMessage("done")].map((response) => (context) => {
			requests.push(structuredClone(context.messages));
			return response;
		}));
		const run = await engine.run({ agent: "worker", model: "project-instructions-worker-faux/offline", task: "Make a scoped edit.", tools: ["read", "write"] });
		assert.equal(run.ok, true, run.error);
		assert.equal(result(requests[1]!, "worker-write").error, !disabled);
		assert.equal(JSON.stringify(requests[0]).includes(rootRule), !disabled);
		assert.equal(JSON.stringify(requests[1]).includes(projection), !disabled);
		assert.equal(await readFile(join(cwd, "nested", "widget.ts"), "utf8"), disabled ? "updated" : "original");
	}
});
