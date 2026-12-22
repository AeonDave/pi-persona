import assert from "node:assert/strict";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { contentText, fauxAssistantMessage, fauxProvider, fauxToolCall, type TranscriptContext } from "@earendil-works/pi-ai";
import { createAgentSession, createCodemodeExtension, DEFAULT_MAX_BYTES, DefaultResourceLoader, ModelRegistry, ModelRuntime, SessionManager, SettingsManager, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { makeInProcessEngine } from "../../src/engine/inproc.ts";
import projectInstructions from "../../src/project-instructions.ts";
import { readPage } from "../../src/project-instructions/read-page.ts";
import { tempDir } from "../setup/temp-dir.ts";

const localRule = "Use the narrower scope's WIDGET_RULE when modifying files.";
const rootRule = "ROOT_INSTRUCTIONS_AVAILABLE";
const projection = "[Nested project instructions]";

interface FixtureOptions {
	codemode?: boolean;
	noContextFiles?: boolean;
	noRead?: boolean;
	noWorkspaceContext?: boolean;
	contextAlias?: "agent-directory" | "workspace-file";
	agentsFilesOverride?: ConstructorParameters<typeof DefaultResourceLoader>[0]["agentsFilesOverride"];
	guard?: ExtensionFactory;
}

async function fixture(t: TestContext, options: FixtureOptions = {}) {
	const root = tempDir("project-instructions-sdk-");
	const cwd = join(root, "workspace");
	const agentDir = join(root, "agent-dir");
	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	t.after(() => {
		if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
	});
	await mkdir(cwd);
	if (options.contextAlias === "agent-directory") await symlink(cwd, agentDir, process.platform === "win32" ? "junction" : "dir");
	else await mkdir(agentDir);
	await mkdir(join(cwd, "nested"));
	await writeFile(join(cwd, "nested", "AGENTS.md"), localRule);
	await writeFile(join(cwd, "nested", "widget.ts"), "original");
	if (options.contextAlias === "workspace-file") {
		await writeFile(join(agentDir, "AGENTS.md"), rootRule);
		await symlink(join(agentDir, "AGENTS.md"), join(cwd, "AGENTS.md"), "file");
	} else if (options.noWorkspaceContext) await writeFile(join(agentDir, "AGENTS.md"), rootRule);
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
	const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager: settings, extensionFactories: factories, noExtensions: true, noContextFiles: options.noContextFiles ?? false, noSkills: true, noPromptTemplates: true, noThemes: true,
		...(options.agentsFilesOverride && { agentsFilesOverride: options.agentsFilesOverride }) });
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
	return { cwd, agentDir, contextPaths: loader.getAgentsFiles().agentsFiles.map(file => file.path), manager, session, settings, requests, promptWith };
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

test("the gate governs the directory Pi writes: @ and Unicode spaces are part of the name", async (t) => {
	const { cwd, requests, promptWith } = await fixture(t);
	await mkdir(join(cwd, "@scoped"));
	await writeFile(join(cwd, "@scoped", "AGENTS.md"), localRule);
	await mkdir(join(cwd, "my nested"));
	await writeFile(join(cwd, "my nested", "AGENTS.md"), localRule);
	await writeFile(join(cwd, "my nested", "widget.ts"), "original");
	const spaced = "my\u00A0nested/widget.ts";
	await promptWith(
		write("@nested/widget.ts", "elsewhere"),
		write("@scoped/widget.ts", "scoped"),
		call("edit", { path: spaced, edits: [{ oldText: "original", newText: "changed" }] }, "found"),
		write(spaced, "created"),
	);
	const last = requests.at(-1)!;
	assert.equal(result(last, "elsewhere").error, false, "nested/AGENTS.md does not govern @nested");
	assert.equal(await readFile(join(cwd, "@nested", "widget.ts"), "utf8"), "updated");
	assert.match(result(last, "scoped").text, /read.*@scoped.*AGENTS\.md/i);
	assert.match(result(last, "found").text, /read.*my nested.*AGENTS\.md/i, "edit finds the plain-space entry");
	assert.equal(result(last, "created").error, false, "write creates the name as given");
	assert.equal(await readFile(join(cwd, "my nested", "widget.ts"), "utf8"), "original");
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

for (const contextAlias of ["agent-directory", "workspace-file"] as const) {
	test(`nested instructions recognize the loader's global spelling with the ${contextAlias} alias`, async (t) => {
		let h: Awaited<ReturnType<typeof fixture>>;
		try {
			h = await fixture(t, { contextAlias });
		} catch (error) {
			const cause = error as NodeJS.ErrnoException;
			if (contextAlias !== "workspace-file" || process.platform !== "win32" || cause.code !== "EPERM" || cause.syscall !== "symlink") throw error;
			t.skip("Windows did not grant file-symlink creation in this profile.");
			return;
		}
		assert.deepEqual(h.contextPaths, [join(h.agentDir, "AGENTS.md")]);
		await h.promptWith(write("nested/widget.ts", "before"), call("read", { path: "nested/AGENTS.md" }, "guidance"), write("nested/widget.ts", "after"));
		assert.equal(result(h.requests.at(-1)!, "before").error, true);
		assert.equal(result(h.requests.at(-1)!, "after").error, false);
		assert.equal(await readFile(join(h.cwd, "nested/widget.ts"), "utf8"), "updated");
	});
}

test("matching instruction text in a separate workspace file does not establish a context grant", async (t) => {
	const h = await fixture(t, { noWorkspaceContext: true });
	assert.deepEqual(h.contextPaths, [join(h.agentDir, "AGENTS.md")]);
	await writeFile(join(h.cwd, "AGENTS.md"), rootRule);
	await h.promptWith(write("nested/widget.ts", "distinct"));
	assert.equal(result(h.requests.at(-1)!, "distinct").error, false);
	assert.doesNotMatch(JSON.stringify(h.requests), /WIDGET_RULE|Nested project instructions/);
});

test("an SDK override supplying an unrelated path cannot stand in for the global context", async (t) => {
	const alias = join(tempDir("project-instructions-override-"), "alias");
	const path = join(alias, "AGENTS.md");
	const h = await fixture(t, { agentsFilesOverride: () => ({ agentsFiles: [{ path, content: rootRule }] }) });
	await symlink(h.cwd, alias, process.platform === "win32" ? "junction" : "dir");
	assert.deepEqual(h.contextPaths, [path]);
	await h.promptWith(write("nested/widget.ts", "override"));
	assert.equal(result(h.requests.at(-1)!, "override").error, false);
	assert.doesNotMatch(JSON.stringify(h.requests), /WIDGET_RULE|Nested project instructions/);
});

test("a shared context path does not grant nested instructions in an untrusted workspace", async (t) => {
	const h = await fixture(t, { contextAlias: "agent-directory" });
	h.settings.setProjectTrusted(false);
	await h.promptWith(write("nested/widget.ts", "untrusted"));
	assert.equal(result(h.requests.at(-1)!, "untrusted").error, false);
	assert.doesNotMatch(JSON.stringify(h.requests), /WIDGET_RULE|Nested project instructions/);
});

test("native edit rechecks amended guidance and requires fresh delivery after reload", async (t) => {
	const { cwd, requests, promptWith, session } = await fixture(t);
	const guidance = join(cwd, "nested", "AGENTS.md");
	const widget = join(cwd, "nested", "widget.ts");
	await writeFile(guidance, localRule + "\nSECOND_RULE");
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

test("large guidance gates scoped writes until its full native read reaches the model", async (t) => {
	const { cwd, requests, promptWith } = await fixture(t);
	const content = "A project rule.\r\n".repeat(680).padEnd(11_585 - "FINAL_LARGE_RULE".length) + "FINAL_LARGE_RULE";
	await writeFile(join(cwd, "nested", "AGENTS.md"), content);
	await promptWith(write("nested/widget.ts", "unread"),
		call("read", { path: "nested/AGENTS.md" }, "large-read"), write("nested/widget.ts", "authorized"));
	assert.match(result(requests.at(-1)!, "unread").text, /read.*AGENTS\.md/i);
	assert.match(JSON.stringify(requests[2]), /FINAL_LARGE_RULE/);
	assert.equal(result(requests.at(-1)!, "authorized").error, false);
	assert.equal(await readFile(join(cwd, "nested", "widget.ts"), "utf8"), "updated");
});

test("repairing the selected regular guidance itself still requires its parent's guidance", async (t) => {
	const { cwd, requests, promptWith } = await fixture(t);
	await mkdir(join(cwd, "nested", "child"));
	const guidance = "nested/child/AGENTS.md";
	await writeFile(join(cwd, guidance), "x".repeat(70_000));
	await promptWith(write(guidance, "parent-unread"), call("read", { path: "nested/AGENTS.md" }, "parent"),
		call("edit", { path: guidance, edits: [{ oldText: "x".repeat(70_000), newText: "REPAIRED_RULE" }] }, "repair"),
		write("nested/child/source.ts", "still-gated"));
	assert.match(result(requests.at(-1)!, "parent-unread").text, /nested\/AGENTS\.md/);
	assert.equal(result(requests.at(-1)!, "repair").error, false);
	assert.equal(await readFile(join(cwd, guidance), "utf8"), "REPAIRED_RULE");
	assert.match(result(requests.at(-1)!, "still-gated").text, /child\/AGENTS\.md/);
});

test("guidance beyond four native read windows asks for repair instead of an unsatisfiable read", async (t) => {
	const { cwd, requests, promptWith } = await fixture(t);
	const guidance = "nested/AGENTS.md";
	await writeFile(join(cwd, guidance), ("x".repeat(99) + "\n").repeat(Math.ceil((4 * DEFAULT_MAX_BYTES + 1) / 100)));
	await promptWith(write("nested/widget.ts", "oversized"), write(guidance, "repair"),
		call("read", { path: guidance }, "repaired-read"), write("nested/widget.ts", "after-repair"));
	const messages = requests.at(-1)!;
	assert.equal(result(messages, "oversized").error, true);
	assert.match(result(messages, "oversized").text, /exceeds/);
	assert.match(JSON.stringify(requests[1]), /\[Nested project instructions\].*exceeds/);
	assert.equal(result(messages, "repair").error, false);
	assert.equal(result(messages, "after-repair").error, false, result(messages, "after-repair").text);
	assert.equal(await readFile(join(cwd, "nested", "widget.ts"), "utf8"), "updated");
});

test("scoped edits wait for contiguous native pages from the same guidance revision", async (t) => {
	const { cwd, requests, promptWith } = await fixture(t);
	const guidance = "nested/AGENTS.md";
	const path = join(cwd, guidance);
	const prefix = "Règle de projet.\r\n".repeat(2_000);
	await writeFile(path, prefix + "PREVIOUS_TAIL\r\n");
	await promptWith(call("read", { path: guidance }, "page-one"), write("nested/widget.ts", "incomplete"));
	assert.match(result(requests.at(-1)!, "page-one").text, /offset=2001/);
	assert.match(result(requests.at(-1)!, "incomplete").text, /offset=2001/);
	await writeFile(path, prefix + "NEW_REVISION_TAIL\r\n");
	await promptWith(call("read", { path: guidance, offset: 2001 }, "orphan"),
		write("nested/widget.ts", "new-revision-blocked"), call("read", { path: guidance }, "restart"),
		call("read", { path: guidance, offset: 2002 }, "skipped-line"), write("nested/widget.ts", "gap"),
		call("read", { path: guidance, offset: 2001 }, "last"), write("nested/widget.ts", "complete"));
	const messages = requests.at(-1)!;
	assert.equal(result(messages, "new-revision-blocked").error, true);
	assert.equal(result(messages, "gap").error, true);
	assert.equal(result(messages, "complete").error, false);
	assert.equal(await readFile(join(cwd, "nested/widget.ts"), "utf8"), "updated");
});

test("a native truncation notice matching the missing byte count cannot stand in for the last rule", async (t) => {
	const { cwd, requests, promptWith } = await fixture(t);
	const content = "x\n".repeat(2_000) + "y".repeat(61);
	await writeFile(join(cwd, "nested", "AGENTS.md"), content);
	await promptWith(call("read", { path: "nested/AGENTS.md" }, "same-size"),
		write("nested/widget.ts", "missing-tail"));
	const messages = requests.at(-1)!;
	assert.equal(Buffer.byteLength(result(messages, "same-size").text), Buffer.byteLength(content));
	assert.equal(result(messages, "missing-tail").error, true);
	assert.equal(await readFile(join(cwd, "nested", "widget.ts"), "utf8"), "original");
});

test("a read policy that removes native truncation details cannot authorize a same-size partial read", async (t) => {
	const { cwd, requests, promptWith } = await fixture(t, { guard: (pi) => {
		pi.on("tool_result", ({ toolName }) => toolName === "read" ? { details: null } : undefined);
	} });
	await writeFile(join(cwd, "nested", "AGENTS.md"), "x\n".repeat(2_000) + "y".repeat(61));
	await promptWith(call("read", { path: "nested/AGENTS.md" }, "filtered"), write("nested/widget.ts", "closed"));
	const visible = result(requests.at(-1)!, "filtered").text;
	assert.equal(Buffer.byteLength(visible), 4_061);
	assert.ok(!readPage({ content: [{ type: "text", text: visible }], structuredContent: visible, details: null }, 4_061, 1));
	assert.equal(result(requests.at(-1)!, "closed").error, true);
	assert.equal(await readFile(join(cwd, "nested", "widget.ts"), "utf8"), "original");
});

test("guidance larger than Pi's byte window requires visible pages again after compaction", async (t) => {
	const { cwd, requests, promptWith, session } = await fixture(t);
	const path = "nested/AGENTS.md";
	const line = "x".repeat(1_023) + "\n";
	await writeFile(join(cwd, path), line.repeat(52) + "LAST_BYTE_WINDOW_RULE");
	await promptWith(call("read", { path }, "window"), call("read", { path, offset: 51 }, "tail"),
		write("nested/widget.ts", "seen"));
	assert.match(result(requests.at(-1)!, "window").text, /offset=51/);
	assert.equal(result(requests.at(-1)!, "seen").error, false);
	await session.compact();
	await promptWith(write("nested/more.ts", "compacted"));
	assert.doesNotMatch(JSON.stringify(requests.at(-1)), /LAST_BYTE_WINDOW_RULE/);
	assert.match(result(requests.at(-1)!, "compacted").text, /read.*AGENTS\.md/i);
});

test("large codemode-only guidance can be relayed in explicit native read ranges", async (t) => {
	const { cwd, requests, promptWith } = await fixture(t, { codemode: true });
	const guidance = ("x".repeat(127) + "\n").repeat(415) + "LAST_CODEMODE_RULE";
	await writeFile(join(cwd, "nested", "AGENTS.md"), guidance);
	const reads = Array.from({ length: 5 }, (_, index) => call("codemode", {
		code: `text(await tools.read({path:"nested/AGENTS.md",offset:${index * 85 + 1},limit:85}));`,
	}, `page-${index}`));
	await promptWith(call("codemode", { code: 'await tools.read({path:"nested/AGENTS.md",limit:85});' }, "discarded"));
	assert.match(JSON.stringify(requests.at(-1)), /one page per call/);
	await promptWith(...reads, call("codemode", { code: 'text(await tools.write({path:"nested/widget.ts",content:"updated"}));' }, "after"));
	assert.match(result(requests.at(-1)!, "page-4").text, /LAST_CODEMODE_RULE/);
	assert.equal(await readFile(join(cwd, "nested/widget.ts"), "utf8"), "updated");
});

test("workspace links do not escape scope enforcement", async (t) => {
	const { cwd, requests, promptWith } = await fixture(t);
	const outside = tempDir("project-instructions-outside-");
	await writeFile(join(outside, "AGENTS.md"), "OUTSIDE_SCOPE_PAYLOAD");
	await writeFile(join(outside, "widget.ts"), "outside");
	await symlink(outside, join(cwd, "alias"), process.platform === "win32" ? "junction" : "dir");
	await symlink(join(cwd, "nested"), join(outside, "inbound"), process.platform === "win32" ? "junction" : "dir");
	await promptWith(write("alias/widget.ts", "outside"), write(join(outside, "inbound", "widget.ts"), "inbound"));
	assert.match(result(requests.at(-1)!, "outside").text, /outside the workspace/);
	assert.match(result(requests.at(-1)!, "inbound").text, /read.*AGENTS\.md/i);
	assert.doesNotMatch(JSON.stringify(requests), /OUTSIDE_SCOPE_PAYLOAD|WIDGET_RULE/);
	assert.equal(await readFile(join(cwd, "nested", "widget.ts"), "utf8"), "original");
	assert.equal(await readFile(join(outside, "widget.ts"), "utf8"), "outside");
});

test("a nonregular guidance path cannot claim the regular file self-repair exemption", async (t) => {
	const { cwd, requests, promptWith } = await fixture(t);
	const link = "other/AGENTS.md";
	await mkdir(join(cwd, link), { recursive: true });
	await promptWith(write("other/source.ts", "not-file"));
	assert.match(result(requests.at(-1)!, "not-file").text, /not a regular file/);
	const alias = "other/AGENTS.override.md";
	const target = join(cwd, "nested", "AGENTS.md");
	try {
		await symlink(target, join(cwd, alias), "file");
	} catch (error) {
		if (process.platform !== "win32" || (error as NodeJS.ErrnoException).code !== "EPERM") throw error;
		t.diagnostic("Windows did not grant file-symlink creation in this profile.");
		return;
	}
	await promptWith(write(alias, "linked-repair"));
	assert.equal(result(requests.at(-1)!, "linked-repair").error, true);
	assert.equal(await readFile(target, "utf8"), localRule);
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

test("a worktree can apply every inherited instruction across six nested scopes", async (t) => {
	const { cwd, requests, promptWith } = await fixture(t);
	const directories = Array.from({ length: 6 }, (_, index) => ["nested", ...Array<string>(index).fill("child")].join("/"));
	const target = directories.at(-1)! + "/source.ts";
	const reads = [];
	for (const [index, directory] of directories.entries()) {
		await mkdir(join(cwd, directory), { recursive: true });
		await writeFile(join(cwd, directory, "AGENTS.md"), `RULE_${index}`);
		reads.push(call("read", { path: directory + "/AGENTS.md" }, `read-scope-${index}`));
	}
	await promptWith(write(target, "before"), ...reads.slice(0, -1), write(target, "missing-last"),
		reads.at(-1)!, write(target, "after"));
	const messages = requests.at(-1)!;
	assert.equal(result(messages, "before").error, true);
	assert.equal(result(messages, "missing-last").error, true);
	assert.equal(result(messages, "after").error, false);
	assert.equal(await readFile(join(cwd, target), "utf8"), "updated");
});

test("parallel edits under two nested guidance chains both proceed after one round of reads", async (t) => {
	const { cwd, requests, promptWith } = await fixture(t);
	const chains = ["left", "right"].map((side) => Array.from({ length: 3 }, (_, depth) => [side, ...Array<string>(depth).fill("child")].join("/")));
	for (const directory of chains.flat()) {
		await mkdir(join(cwd, directory), { recursive: true });
		await writeFile(join(cwd, directory, "AGENTS.md"), `RULE_${directory}`);
	}
	const together = (tool: string, id: string, inputs: Parameters<typeof fauxToolCall>[1][]) => fauxAssistantMessage(
		inputs.map((input, index) => fauxToolCall(tool, input, { id: `${id}-${index}` })), { stopReason: "toolUse" });
	const writes = chains.map((chain) => ({ path: chain.at(-1)! + "/source.ts", content: "updated" }));
	await promptWith(
		together("write", "blocked", writes),
		together("read", "guidance", chains.flat().map((directory) => ({ path: directory + "/AGENTS.md" }))),
		together("write", "after", writes),
	);
	const messages = requests.at(-1)!;
	for (const index of [0, 1]) {
		assert.equal(result(messages, `blocked-${index}`).error, true);
		assert.equal(result(messages, `after-${index}`).error, false, result(messages, `after-${index}`).text);
	}
});
