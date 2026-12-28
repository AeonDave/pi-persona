import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { createEventBus, SessionManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import piPersona from "../../src/extension.ts";
import { tempDir } from "../setup/temp-dir.ts";

// A fresh install loads NO personas until `/persona seed` (deliberate). F8 and /doctor must say so
// instead of staying silent. The agent dir is empty and PI_PERSONA_SEED is scrubbed by the hermetic
// import, so no persona is ever installed here.
process.env.PI_CODING_AGENT_DIR = tempDir("pi-persona-zero-persona-");

// biome-ignore lint: a deliberately loose mock of the Pi ExtensionAPI surface
type AnyFn = (...args: any[]) => any;

function makeMockPi() {
	const hooks: Record<string, AnyFn> = {};
	const commands: Record<string, { handler: AnyFn }> = {};
	const shortcuts: Array<{ handler: AnyFn }> = [];
	const pi = {
		on: (name: string, handler: AnyFn) => { hooks[name] = handler; },
		registerTool: () => {},
		events: createEventBus(),
		registerToolRenderer() {},
		registerMarkdownTransformer() {},
		registerMessageRenderer: () => {},
		registerEntryRenderer: () => {},
		appendEntry: () => {},
		registerCommand: (name: string, command: { handler: AnyFn }) => { commands[name] = command; },
		registerShortcut: (_key: unknown, shortcut: { handler: AnyFn }) => { shortcuts.push(shortcut); },
		registerFlag: () => {},
		getFlag: () => false,
		sendMessage: () => {},
		getAllTools: () => [],
		getActiveTools: () => [],
		getSettings: () => ({}),
		setActiveTools: () => {},
		getThinkingLevel: () => "medium",
		setThinkingLevel: () => {},
		setModel: async () => true,
	};
	return {
		pi: pi as unknown as ExtensionAPI,
		fire: (name: string, ...args: unknown[]) => hooks[name]?.(...args),
		cmd: (name: string, args: string, ctx: unknown) => commands[name]?.handler(args, ctx),
		f8: (ctx: unknown) => shortcuts[0]?.handler(ctx),
	};
}

function makeCtx(hasUI: boolean) {
	const notes: string[] = [];
	const cwd = tempDir("pi-persona-zero-persona-cwd-");
	const sessionManager = SessionManager.inMemory(cwd);
	sessionManager.newSession({ id: "zero-persona-test" });
	const ctx = {
		cwd,
		hasUI,
		model: undefined,
		modelRegistry: {
			getAll: () => [],
			getAvailable: () => [],
			getRegisteredProviderIds: () => [],
			getProvider: () => undefined,
			getRegisteredNativeProvider: () => undefined,
			getRegisteredProviderConfig: () => undefined,
		},
		sessionManager,
		isIdle: () => true,
		getContextUsage: () => undefined,
		hasPendingMessages: () => false,
		ui: { setStatus: () => {}, notify: (message: string) => { notes.push(message); }, select: async () => undefined },
	};
	return { ctx, notes };
}

test("with zero personas F8 and /doctor print the /persona seed remedy instead of staying silent", async () => {
	const m = makeMockPi();
	piPersona(m.pi);
	const { ctx, notes } = makeCtx(true);
	await m.fire("session_start", undefined, ctx);
	try {
		await m.f8(ctx);
		assert.equal(notes.length, 1, "F8 tells the operator once, it is not a silent no-op");
		assert.match(notes[0] ?? "", /\/persona seed/);

		notes.length = 0;
		await m.cmd("doctor", "", ctx);
		assert.match(notes.join("\n"), /personas \(0\): .*\/persona seed/);

		notes.length = 0;
		await m.cmd("persona", "list", ctx);
		assert.equal(notes.length, 1);
		assert.match(notes[0] ?? "", /\/persona seed/, "the /persona list remedy is the same sentence");
	} finally {
		await m.fire("session_shutdown", undefined, ctx);
	}
});

test("F8 with zero personas stays quiet without a UI", async () => {
	const m = makeMockPi();
	piPersona(m.pi);
	const { ctx, notes } = makeCtx(false);
	await m.fire("session_start", undefined, ctx);
	try {
		await m.f8(ctx);
		assert.deepEqual(notes, []);
	} finally {
		await m.fire("session_shutdown", undefined, ctx);
	}
});

test("incomplete seeding reports failed paths and retries at the next startup", async (t) => {
	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	const profile = tempDir("pi-persona-incomplete-seed-");
	process.env.PI_CODING_AGENT_DIR = profile;
	process.env.PI_PERSONA_SEED = "on";
	t.after(() => {
		if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
		delete process.env.PI_PERSONA_SEED;
	});

	const personaDir = join(profile, "persona");
	const agents = join(personaDir, "agents");
	const marker = join(personaDir, ".pi-persona-seeded");
	mkdirSync(personaDir, { recursive: true });
	writeFileSync(agents, "This file prevents directory creation.");

	const first = makeMockPi();
	const { ctx, notes } = makeCtx(true);
	piPersona(first.pi);
	await first.fire("session_start", undefined, ctx);
	try {
		assert.ok(notes.some((note) => /seed.*failed/i.test(note) && note.includes(".md")), "auto-seed names a failed file");
		assert.ok(!notes.some((note) => /seeded \d+ default/.test(note)), "partial installation must not announce success too");
		assert.equal(existsSync(marker), false, "an incomplete auto-seed must remain eligible to retry");
		notes.length = 0;
		await first.cmd("persona", "seed", ctx);
		assert.ok(notes.some((note) => /seed.*failed/i.test(note) && note.includes(".md")), "/persona seed names a failed file");
		assert.ok(!notes.some((note) => /seeded \d+ default/.test(note)));
		assert.equal(existsSync(marker), false, "an incomplete explicit seed must also leave the marker absent");
		notes.length = 0;
		await first.cmd("doctor", "", ctx);
		assert.ok(notes.some((note) => /bundled seed warnings/.test(note) && note.includes("multiagent.md")), "/doctor lists failures beyond the toast");
	} finally {
		await first.fire("session_shutdown", undefined, ctx);
	}

	unlinkSync(agents);
	const second = makeMockPi();
	const next = makeCtx(true).ctx;
	piPersona(second.pi);
	await second.fire("session_start", undefined, next);
	try {
		assert.ok(existsSync(join(agents, "multiagent.md")), "the next startup installs the previously blocked definitions");
		assert.ok(existsSync(marker), "the successful retry records completion");
		writeFileSync(marker, "existing completion marker");
		await second.cmd("persona", "seed", next);
		assert.equal(readFileSync(marker, "utf8"), "existing completion marker", "seeding never overwrites an existing marker");
	} finally {
		await second.fire("session_shutdown", undefined, next);
	}
});
