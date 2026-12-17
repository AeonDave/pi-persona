import assert from "node:assert/strict";
import test from "node:test";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { ExtensionEditorComponent, initTheme, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Editor } from "@earendil-works/pi-tui";
import { HANDOFF_DRAFT_LIMIT } from "../../../src/core/handoff.ts";
import { registerHandoff } from "../../../src/extension/handoff.ts";
import { openHandoff, pendingHandoff, receiveHandoff, terminalEnvironment } from "../../../src/extension/handoff-window.ts";
import { parsePiCliArgs } from "../../../src/extension/pi-cli-args.ts";
import { resolvePersonaConfig } from "../../../src/core/settings.ts";

initTheme("dark", false);

function fixture() {
	const log: string[] = [];
	let command: Parameters<ExtensionAPI["registerCommand"]>[1] | undefined;
	let leaf = "original";
	const model = { provider: "local", id: "current", maxTokens: 4096, contextWindow: 32_000 };
	const state = {
		mode: "tui", idle: true, pending: false, busy: false, confirm: true, saved: true, git: false, launch: false,
		reply: fauxAssistantMessage("Resume blue."), review: (text: string): string | undefined => text, duringGeneration() {}, beforeLoader() {},
		messages: [{ role: "user", content: "Check blue." }], model,
	};
	const pi = {
		registerCommand(name: string, c: typeof command) { assert.equal(name, "handoff"); command = c; },
		appendUsage() { log.push("usage"); leaf = "usage"; },
		getSettings: () => ({}),
		exec() { log.push("git"); throw new Error("not a repository"); },
	} as unknown as ExtensionAPI;
	const shutdown = registerHandoff(pi, {
		busy: () => state.busy, canUseWorkspace: () => state.git, persona: () => "dev", scope: () => undefined,
		personas: () => ["dev"], models: () => [model, { provider: "local", id: "gpt-6-luna" }],
		terminal: async () => { log.push("launch"); },
	});
	const ctx = {
		get mode() { return state.mode; }, get model() { return state.model; }, hasUI: true,
		isIdle: () => state.idle, hasPendingMessages: () => state.pending, cwd: process.cwd(), thinkingLevel: "high",
		sessionManager: {
			getSessionId: () => "source", getLeafId: () => leaf, getSessionFile: () => state.saved ? "session.jsonl" : undefined,
			buildSessionProjection: () => ({ messages: state.messages }),
		},
		modelRegistry: { streamSimple() { log.push("generate"); return { result: async () => { state.duringGeneration(); return state.reply; } }; } },
		ui: {
			notify(text: string) { log.push(text); },
			confirm: async (title: string, text: string) => {
				if (title.startsWith("Open separate Pi")) { log.push(text); return state.launch; }
				log.push("confirm"); return state.confirm;
			},
			custom: async (show: Parameters<ExtensionCommandContext["ui"]["custom"]>[0]) => {
				let dispose: (() => void) | undefined;
				return new Promise(resolve => {
					if (!log.includes("generate")) state.beforeLoader();
					let done = false;
					const loader = show({ requestRender() {} } as never, { fg: (_: string, t: string) => t } as never, { getKeys: () => ["ctrl+x"] } as never, result => {
						if (done) log.push("duplicate done");
						done = true;
						resolve(result);
					});
					if (loader instanceof ExtensionEditorComponent) {
						log.push("edit");
						const input = loader.children.find(child => child instanceof Editor)!;
						resolve(state.review(input.getExpandedText()));
					} else dispose = () => (loader as { dispose(): void }).dispose();
				}).finally(() => dispose?.());
			},
		},
		newSession: async () => { log.push("switch"); return { cancelled: true }; },
	} as unknown as ExtensionCommandContext;
	return { log, state, run: (args = "") => command!.handler(args, ctx), shutdown, move: () => { leaf = "changed"; } };
}

test("a separate handoff needs a valid route and approval, never interprets a bare command as external", async () => {
	for (const options of [{}, { model: "other/missing" }, { persona: "missing" }, { thinking: "wrong" },
		{ exocom: true }, { run: "false" }, { branch: "new" }, { goal: "/quit" }]) {
		const h = fixture();
		h.state.git = true;
		h.state.reply = fauxAssistantMessage(JSON.stringify({ goal: "Review C", notes: "Prior C", model: "local/gpt-6-luna", ...options }));
		await h.run("Open a Pi with local/luna6 high for C");
		assert.ok(!h.log.includes("launch") && !h.log.includes("switch"));
		assert.equal(h.log.includes("edit"), !Object.keys(options).length, h.log.join(","));
		if (!Object.keys(options).length) assert.match(h.log.join(" "), /local\/gpt-6-luna.*high/);
	}
	const bare = fixture();
	bare.state.git = bare.state.launch = true;
	bare.state.reply = fauxAssistantMessage('{"goal":"Open a window","notes":"reference","run":true}');
	await bare.run();
	assert.ok(!bare.log.includes("launch") && bare.log.includes("switch"));
});

test("an unlinked handoff does not turn a Persona storage override into a Pi profile or inherit Exocom", async () => {
	const env = terminalEnvironment({ PI_AGENT_DIR: process.cwd(), PI_PERSONA_EXOCOM: "1", TERM_PROGRAM: "herdr" });
	assert.equal(env.PI_AGENT_DIR, process.cwd());
	assert.equal(env.PI_CODING_AGENT_DIR, undefined);
	assert.equal(env.TERM_PROGRAM, undefined);
	assert.equal(resolvePersonaConfig({ exocom: true }, env).exocom, false);
});

test("a private handoff is one-use, honors Pi restrictions and never runs a mismatched draft", async () => {
	const original = process.argv;
	process.argv = ["node", "pi", "--approve", "--api-key", "private", "--exclude-tools", "write", "--no-mcp"];
	let id = "", draft = "", sent = 0;
	const target = { cwd: process.cwd(), model: "local/m", persona: "dev", thinking: "high" as const, run: true };
	const ctx = { cwd: target.cwd, model: { provider: "local", id: "other" }, thinkingLevel: "high",
		sessionManager: { getSessionId: () => id, getEntries: () => [] },
		ui: { getEditorText: () => "", setEditorText: (text: string) => { draft = text; }, notify() {} },
	} as unknown as ExtensionCommandContext;
	const pi = { sendUserMessage() { sent++; } } as unknown as ExtensionAPI;
	const capture = async (_cwd: string, args: string[]) => {
		const parsed = parsePiCliArgs(["node", "pi", ...args]);
		id = parsed.sessionId!;
		assert.ok(pendingHandoff(id));
		assert.deepEqual(parsed.excludeTools, ["write"]);
		assert.equal(parsed.noMcp, true);
		assert.doesNotMatch(JSON.stringify(args), /--agent-dir|--approve|--exocom|private|reviewed text/);
	};
	try {
		await openHandoff(target, "reviewed text", capture);
		assert.ok(receiveHandoff(pi, ctx, "dev"));
		assert.equal(draft, "reviewed text");
		assert.equal(sent, 0);
		assert.equal(receiveHandoff(pi, ctx, "dev"), false);
		assert.equal(pendingHandoff(id), false, "resuming a delivered session uses ordinary startup defaults");
		await assert.rejects(openHandoff(target, "reviewed text", async (...args) => { await capture(...args); throw new Error("terminal failed"); }), /terminal failed/);
		assert.equal(pendingHandoff(id), false);
	} finally { process.argv = original; }
});

test("handoff refuses non-TUI, missing history or persistence, busy work and preflight cancellation without spending", async () => {
	for (const options of [{ mode: "rpc" }, { saved: false }, { messages: [] }, { idle: false }, { pending: true }, { busy: true }, { confirm: false }]) {
		const h = fixture();
		Object.assign(h.state, options);
		await h.run();
		assert.ok(h.log.length);
		assert.ok(!h.log.some(x => ["generate", "switch", "git"].includes(x)), h.log.join(","));
	}
});

test("handoff aborts on preview cancellation, stale input, model change or new work; counts generation even if not sent", async () => {
	for (const action of ["cancel", "empty", "changed", "busy", "model", "shutdown", "slash", "bang", "oversized"]) {
		const h = fixture();
		h.state.review = text => {
			if (action === "cancel") return undefined;
			if (action === "empty") return "   ";
			if (action === "slash") return "/quit";
			if (action === "bang") return " !echo";
			if (action === "oversized") return "a".repeat(HANDOFF_DRAFT_LIMIT + 1);
			if (action === "changed") h.move();
			if (action === "busy") h.state.busy = true;
			if (action === "model") h.state.model = { ...h.state.model, provider: "other" };
			if (action === "shutdown") h.shutdown();
			return text;
		};
		await h.run();
		assert.deepEqual(h.log.slice(0, 4), ["confirm", "generate", "usage", "edit"], action);
		assert.ok(!h.log.includes("switch"), action);
		assert.ok(!h.log.includes("duplicate done"), action);
	}
});

test("handoff never dispatches when the source changes while Pi opens the loader", async () => {
	const h = fixture();
	h.state.beforeLoader = h.move;
	await h.run();
	assert.ok(!h.log.includes("generate"));
	assert.ok(!h.log.includes("switch"));
});

test("handoff warns about unrecordable usage rather than writing to a different branch", async () => {
	const h = fixture();
	h.state.duringGeneration = h.move;
	await h.run();
	assert.ok(h.log.includes("generate"));
	assert.ok(!h.log.includes("usage"));
	assert.match(h.log.join(" "), /usage.*not recorded/i);
	assert.ok(!h.log.includes("edit"));
	assert.ok(!h.log.includes("switch"));
});

test("handoff does not transfer failed, truncated, empty or tool responses", async () => {
	for (const stopReason of ["length", "error", "aborted", "toolUse", "stop"] as const) {
		const h = fixture();
		h.state.reply = fauxAssistantMessage(stopReason === "stop" ? "" : "Partial", { stopReason });
		await h.run();
		assert.ok(h.log.includes("generate"));
		assert.ok(!h.log.includes("edit"));
		assert.ok(!h.log.includes("switch"));
	}
});

test("handoff is single-flight, permits a bare command, tolerates unavailable Git and respects a native switch veto", async () => {
	const h = fixture();
	h.state.git = true;
	await Promise.all([h.run(), h.run()]);
	for (const event of ["confirm", "generate", "git", "edit", "switch"]) assert.equal(h.log.filter(x => x === event).length, 1, h.log.join(","));
	assert.match(h.log.at(-1)!, /cancel/i);
});
