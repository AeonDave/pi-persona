import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { stripVTControlCharacters } from "node:util";
import {
	createAssistantMessageEventStream, fauxAssistantMessage, fauxProvider, fauxToolCall,
	type Model, type TranscriptContext,
} from "@earendil-works/pi-ai";
import {
	createAgentSessionFromServices, createAgentSessionRuntime, createAgentSessionServices,
	InteractiveMode, ModelRuntime, SessionManager, SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { resetCapabilitiesCache, type Terminal } from "@earendil-works/pi-tui";
import { PNG } from "pngjs";
import piPersona from "../../src/extension.ts";

// Keep Pi's managed binaries and model discovery offline. CI provisions rg and fd separately.
process.env.PI_OFFLINE = "1";
process.env.TERM = "xterm-256color";
process.env.LC_ALL = "C.UTF-8";
delete process.env.NO_COLOR;

/** Reassemble Pi's absolute row writes. Kitty frames clear rows before drawing their placements. */
class FullscreenTerminal implements Terminal {
	readonly columns = 120;
	readonly rows = 38;
	readonly kittyProtocolActive = false;
	private readonly screen: string[] = [];
	private readonly listeners = new Set<() => void>();
	private onInput: ((data: string) => void) | undefined;

	start(onInput: (data: string) => void): void { this.onInput = onInput; }
	stop(): void { this.onInput = undefined; }
	async drainInput(): Promise<void> {}
	moveBy(): void {}
	hideCursor(): void {}
	showCursor(): void {}
	clearLine(): void {}
	clearFromCursor(): void {}
	clearScreen(): void { this.screen.length = 0; }
	setTitle(): void {}
	setProgress(): void {}
	setProgramStatus(): void {}

	write(data: string): void {
		if (data.includes("\x1b[2J")) this.clearScreen();
		for (const match of data.matchAll(/\x1b\[(\d+);1H(\x1b\[2K)?([\s\S]*?)(?=\x1b\[\d+;\d+H|\x1b\[\?25[hl]|\x1b\[\?2026l|$)/g)) {
			if (match[2] || match[3]) this.screen[Number(match[1]) - 1] = match[3]!;
		}
		for (const listener of this.listeners) listener();
	}

	get ansi(): string { return this.screen.join("\n"); }
	get text(): string { return stripVTControlCharacters(this.ansi); }

	press(...keys: string[]): void {
		assert.ok(this.onInput, "Pi owns the active terminal input handler");
		for (const key of keys) this.onInput(key);
	}

	async waitFor(pattern: RegExp | ((frame: string) => boolean), ansi = false): Promise<void> {
		const frame = () => ansi ? this.ansi : this.text;
		const matches = () => typeof pattern === "function" ? pattern(frame()) : pattern.test(frame());
		if (matches()) return;
		let check!: () => void;
		let timeout!: ReturnType<typeof setTimeout>;
		try {
			await new Promise<void>((resolve, reject) => {
				check = () => { if (matches()) resolve(); };
				this.listeners.add(check);
				timeout = setTimeout(() => reject(new Error(`Never rendered ${pattern}. Final screen:\n${this.text}`)), 8_000);
			});
		} finally {
			clearTimeout(timeout);
			this.listeners.delete(check);
		}
	}
}

function deadline<T>(value: Promise<T>, description: string): Promise<T> {
	let timeout: ReturnType<typeof setTimeout>;
	const expiry = new Promise<never>((_, reject) => {
		timeout = setTimeout(() => reject(new Error(`Timed out waiting for ${description}`)), 8_000);
	});
	return Promise.race([value, expiry]).finally(() => clearTimeout(timeout));
}

function latch() {
	let release!: () => void;
	const promise = new Promise<void>((resolve) => { release = resolve; });
	return { promise, release };
}

/** Drive real Pi stream events one delta at a time, keeping the worker alive between keypresses. */
function controlledWorker() {
	const started = latch();
	let running: { model: Model<string>; events: ReturnType<typeof createAssistantMessageEventStream> } | undefined;
	let finished = false;
	let text = "";
	const message = (model: Model<string>) => ({ ...fauxAssistantMessage(text), api: model.api, provider: model.provider, model: model.id });
	function complete() {
		if (!running) return;
		const { model, events } = running;
		const result = message(model);
		events.push({ type: "text_end", contentIndex: 0, content: text, partial: result });
		events.push({ type: "done", reason: "stop", message: result });
		events.end(result);
	}
	return {
		open(model: Model<string>) {
			assert.equal(running, undefined, `one request for worker ${model.id}`);
			const events = createAssistantMessageEventStream();
			running = { model, events };
			const partial = message(model);
			events.push({ type: "start", partial });
			events.push({ type: "text_start", contentIndex: 0, partial });
			started.release();
			if (finished) complete();
			return events;
		},
		started: started.promise,
		append(delta: string) {
			assert.ok(running && !finished, "the worker is still streaming");
			text += delta;
			running.events.push({ type: "text_delta", contentIndex: 0, delta, partial: message(running.model) });
		},
		finish() {
			if (finished) return;
			finished = true;
			complete();
		},
	};
}

async function fixture(t: TestContext, workers: Record<string, ReturnType<typeof controlledWorker>> = {}) {
	const root = await mkdtemp(join(tmpdir(), "pi-persona-interactive-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const cwd = join(root, "workspace");
	const agentDir = join(root, "agent");
	const sessionDir = join(root, "sessions");
	await mkdir(cwd);
	await mkdir(agentDir);
	const faux = fauxProvider({
		provider: "persona-tui-test",
		models: [{ id: "supervisor", input: ["text", "image"] }, ...Object.keys(workers).map((id) => ({ id }))],
	});
	const modelRuntime = await ModelRuntime.create({
		authPath: join(agentDir, "synthetic-auth.json"), modelsPath: null,
		modelsStorePath: join(agentDir, "synthetic-models.json"), refreshOnCreate: false, allowModelNetwork: false,
	});
	modelRuntime.registerNativeProvider({
		...faux.provider,
		streamSimple(model, context, options) {
			return workers[model.id]?.open(model) ?? faux.provider.streamSimple(model, context, options);
		},
	});
	await modelRuntime.setRuntimeApiKey(faux.provider.id, "synthetic-key-never-transmitted");

	async function open(sessionManager = SessionManager.create(cwd, sessionDir),
		terminalSettings: { images?: false | "kitty"; showImages?: boolean } = { images: false }) {
		const settingsManager = SettingsManager.inMemory({
			// These sessions exercise the transcript after Pi's first-launch Radius overlay has been dismissed.
			radiusIntroShown: true,
			quietStartup: true, theme: "dark", retry: { enabled: false }, compaction: { enabled: false },
			terminal: { trueColor: true, showImages: true, ...terminalSettings },
		});
		const runtime = await createAgentSessionRuntime(async ({ cwd, agentDir, sessionManager, sessionStartEvent }) => {
			const services = await createAgentSessionServices({
				cwd, agentDir, modelRuntime, settingsManager,
				resourceLoaderOptions: {
					extensionFactories: [piPersona], noExtensions: true, noSkills: true,
					noContextFiles: true, noPromptTemplates: true, noThemes: true,
				},
			});
			const result = await createAgentSessionFromServices({
				services, sessionManager, model: faux.models[0], ...(sessionStartEvent ? { sessionStartEvent } : {}),
			});
			return { ...result, services, diagnostics: services.diagnostics };
		}, { cwd, agentDir, sessionManager });
		const terminal = new FullscreenTerminal();
		const mode = new InteractiveMode(runtime, { terminal, tuiMode: "fullscreen", initialThemeSetting: "dark" });
		async function close(): Promise<void> {
			try { await runtime.dispose(); }
			finally { mode.stop(); }
		}
		try { await mode.init(); }
		catch (error) { await close(); throw error; }
		return { close, session: runtime.session, terminal };
	}

	async function installSupervisor() {
		const dir = join(cwd, ".pi", "agents");
		await mkdir(dir, { recursive: true });
		await Promise.all([
			writeFile(join(dir, "tui-probe.md"), "---\nname: tui-probe\npersona: true\ndelegate:\n  allow: [scout]\n---\nOffline interactive supervisor fixture.\n"),
			writeFile(join(dir, "scout.md"), "---\nname: scout\ntools: [read]\n---\nOffline interactive worker fixture.\n"),
		]);
	}

	return { cwd, faux, installSupervisor, open, sessionDir };
}

test("Pi reopens native read attachments with Herdr detection, explicit graphics and cell-only settings", { timeout: 45_000 }, async (t) => {
	const saved = { TERM_PROGRAM: process.env.TERM_PROGRAM, PI_IMAGE_PROTOCOL: process.env.PI_IMAGE_PROTOCOL, TMUX: process.env.TMUX };
	t.after(() => {
		for (const [key, value] of Object.entries(saved)) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		resetCapabilitiesCache();
	});
	process.env.TERM_PROGRAM = "herdr";
	delete process.env.PI_IMAGE_PROTOCOL;
	delete process.env.TMUX;
	resetCapabilitiesCache();
	const { cwd, faux, open, sessionDir } = await fixture(t);
	const imagePath = join(cwd, "read-history.png");
	const png = new PNG({ width: 64, height: 8 });
	for (let i = 0; i < png.data.length; i += 4) {
		png.data.set([233, 17, 91, 255], i);
	}
	await writeFile(imagePath, PNG.sync.write(png));
	let nextRequest: TranscriptContext | undefined;
	faux.setResponses([
		fauxAssistantMessage(fauxToolCall("read", { path: "read-history.png" }, { id: "history-read" }), { stopReason: "toolUse" }),
		(context) => {
			nextRequest = context;
			return fauxAssistantMessage("Image read complete.");
		},
	]);

	const cells = /\x1b\[38;2;233;17;91m(?:\x1b\[[\d;]+m)*▀/;
	const kitty = /\x1b_Ga=[Tp],[^;\x1b]*\br=(\d+)/;
	const first = await open(undefined, {});
	const sessionPath = first.session.sessionManager.getSessionFile();
	try {
		await first.session.prompt("Read the test image.");
		assert.ok(sessionPath, "Pi saved a session file");
		const read = first.session.sessionManager.getBranch().find((entry) =>
			entry.type === "message" && entry.message.role === "toolResult" && entry.message.toolName === "read");
		assert.ok(read?.type === "message" && read.message.role === "toolResult");
		const attachment = read.message.content.find((block) => block.type === "image");
		assert.ok(attachment, "Pi persisted the native read attachment");
		const delivered = nextRequest?.messages.find((message) => message.role === "toolResult");
		assert.ok(delivered?.role === "toolResult");
		assert.deepEqual(delivered.content.find((block) => block.type === "image"), attachment, "Pi delivered the saved attachment to the vision model");
		await first.terminal.waitFor(cells, true);
		await first.terminal.waitFor(kitty, true);
	} finally { await first.close(); }
	await rm(imagePath);

	for (const sample of [
		{ name: "Herdr auto", settings: {}, native: true, cells: true },
		{ name: "pane protocol off", protocol: "none", settings: {}, native: false, cells: true },
		{ name: "Pi protocol off", settings: { images: false }, native: false, cells: true },
		{ name: "pane selects Kitty", protocol: "kitty", settings: {}, native: true, cells: false },
		{ name: "Pi selects Kitty", settings: { images: "kitty" }, native: true, cells: false },
		{ name: "hidden images", settings: { showImages: false }, native: false, cells: false },
	] as const) {
		if ("protocol" in sample) process.env.PI_IMAGE_PROTOCOL = sample.protocol;
		else delete process.env.PI_IMAGE_PROTOCOL;
		// Each SDK reopen represents a fresh Pi launch with this pane's environment.
		resetCapabilitiesCache();
		const reopened = await open(SessionManager.open(sessionPath, sessionDir), sample.settings);
		try {
			await reopened.terminal.waitFor(/read-history\.png/);
			if (sample.cells) await reopened.terminal.waitFor(cells, true);
			if (sample.native) await reopened.terminal.waitFor(kitty, true);
			const frame = reopened.terminal.ansi;
			const reservation = frame.match(kitty);
			assert.equal(Boolean(reservation), sample.native, sample.name);
			if (reservation) assert.ok(Number(reservation[1]) > 1, "Pi reserves multiple Kitty rows for this attachment");
			assert.equal(cells.test(frame), sample.cells, sample.name);
			assert.equal(faux.state.callCount, 2, "replaying a tool result did not make another model request");
		} finally { await reopened.close(); }
	}
});

const key = { f9: "\x1b[20~", enter: "\r", escape: "\x1b", home: "\x1b[H", end: "\x1b[F" };

function launch(workers: readonly string[]) {
	const task = (name: string) => ({
		agent: "scout", name, model: `persona-tui-test/${name}`, task: `Investigate the ${name} fixture.`,
	});
	const args = workers.length === 1 ? task(workers[0]!) : { tasks: workers.map(task) };
	return fauxAssistantMessage(fauxToolCall("delegate", args, { id: "launch-workers" }), { stopReason: "toolUse" });
}

test("F9 worker chat follows keyboard navigation while the worker streams", { timeout: 30_000 }, async (t) => {
	const worker = controlledWorker();
	const { faux, installSupervisor, open } = await fixture(t, { navigator: worker });
	await installSupervisor();
	faux.setResponses([launch(["navigator"]), fauxAssistantMessage("Worker launched."), fauxAssistantMessage("Worker complete.")]);
	const h = await open();
	try {
		await h.session.prompt("/persona tui-probe");
		assert.ok(h.session.getActiveToolNames().includes("delegate"));
		await h.session.prompt("Launch the navigation fixture.");
		await deadline(worker.started, "worker stream start").catch((error: unknown) => {
			throw new Error(h.terminal.text, { cause: error });
		});
		const paragraphs = Array.from({ length: 42 }, (_, index) => `WORKER PARAGRAPH ${index}`);
		worker.append(paragraphs.join("\n\n"));

		h.terminal.press(key.f9);
		await h.terminal.waitFor(/Agents/);
		await h.terminal.waitFor(/⏳ navigator/);
		h.terminal.press(key.enter);
		await h.terminal.waitFor(/run chat · latest/);
		await h.terminal.waitFor(/WORKER PARAGRAPH 41/);

		h.terminal.press(key.home);
		await h.terminal.waitFor(/Investigate the navigator fixture/);
		const priorRows = /run chat · (\d+) newer rows/.exec(h.terminal.text);
		assert.ok(priorRows, "Home pinned the earliest portion of the worker conversation");
		const appended = ["WORKER STREAM CONTINUES", "WORKER LIVE TAIL"].join("\n\n");
		worker.append(`\n\n${appended}`);
		await h.terminal.waitFor((frame) => Number(/run chat · (\d+) newer rows/.exec(frame)?.[1]) > Number(priorRows[1]));
		assert.match(h.terminal.text, /Investigate the navigator fixture/, "the arriving delta preserved the reading position");
		assert.doesNotMatch(h.terminal.text, /WORKER LIVE TAIL/);

		h.terminal.press(key.end);
		await h.terminal.waitFor(/WORKER LIVE TAIL/);
		assert.match(h.terminal.text, /run chat · latest/);
		h.terminal.press(key.escape);
		await h.terminal.waitFor(/Agents/);
		h.terminal.press(key.f9);
		await h.terminal.waitFor(/^(?![\s\S]*\bAgents\b)[\s\S]*Worker launched\./);
		worker.finish();
		await h.terminal.waitFor(/Worker complete\./);
	} finally {
		worker.finish();
		await h.close();
	}
});

test("parallel delegate workers render one completion summary and trigger one interactive wake", { timeout: 30_000 }, async (t) => {
	const workers = { amber: controlledWorker(), cobalt: controlledWorker(), jade: controlledWorker() };
	const { faux, installSupervisor, open } = await fixture(t, workers);
	await installSupervisor();
	const requests: TranscriptContext[] = [];
	const supervisorResponse = latch();
	faux.setResponses([
		(context) => { requests.push(context); return launch(Object.keys(workers)); },
		async (context) => {
			requests.push(context);
			await supervisorResponse.promise;
			return fauxAssistantMessage("Parallel workers launched.");
		},
		(context) => { requests.push(context); return fauxAssistantMessage("Processed the grouped wake."); },
	]);
	const h = await open();
	let launchTurn: Promise<void> | undefined;
	try {
		await h.session.prompt("/persona tui-probe");
		launchTurn = h.session.prompt("Launch three parallel workers.");
		// All requests have to start before releasing any of them, so sequential execution would fail.
		await deadline(Promise.all(Object.values(workers).map((worker) => worker.started)), "three concurrent worker streams");
		h.terminal.press(key.f9);
		await h.terminal.waitFor(/Agents/);
		for (const name of Object.keys(workers)) await h.terminal.waitFor(new RegExp(`⏳ ${name}`));

		workers.amber.append("AMBER RESULT");
		workers.amber.finish();
		await h.terminal.waitFor(/✓ amber/);
		workers.cobalt.append("COBALT RESULT");
		workers.cobalt.finish();
		await h.terminal.waitFor(/✓ cobalt/);
		assert.match(h.terminal.text, /⏳ jade/);
		// Finishing the launch turn gives Pi's idle transition a chance to deliver the first two
		// results while the last worker is still held. There is no timer-based observation window.
		supervisorResponse.release();
		await launchTurn;
		assert.equal(faux.state.callCount, 2, "an idle supervisor has not been woken with incomplete results");
		assert.equal(h.session.sessionManager.getBranch().filter((entry) => entry.type === "custom_message" && entry.customType === "pi-persona").length, 0);
		h.terminal.press(key.f9);
		await h.terminal.waitFor(/^(?![\s\S]*\bAgents\b)[\s\S]*Parallel workers launched\./);

		const settled = new Promise<void>((resolve) => {
			const unsubscribe = h.session.subscribe((event) => {
				if (event.type !== "agent_settled") return;
				unsubscribe();
				resolve();
			});
		});
		workers.jade.append("JADE RESULT");
		workers.jade.finish();
		await deadline(settled, "the automatic supervisor turn to settle");
		await h.terminal.waitFor(/Processed the grouped wake\./);
		assert.equal(faux.state.callCount, 3, "the automatic turn is the only supervisor request after launch");
		const wakes = h.session.sessionManager.getBranch().flatMap((entry) =>
			entry.type === "custom_message" && entry.customType === "pi-persona" && typeof entry.content === "string" && /async runs? settled/.test(entry.content)
				? [entry.content] : []);
		assert.equal(wakes.length, 1, "the supervisor branch records one wake");
		assert.match(wakes[0]!, /3 async runs settled — 3 done, 0 failed/);
		const delivered = JSON.stringify(requests[2]?.messages);
		for (const result of ["AMBER RESULT", "COBALT RESULT", "JADE RESULT"]) {
			assert.match(wakes[0]!, new RegExp(result));
			assert.match(delivered, new RegExp(result), "the wake request carries every worker result");
		}
		assert.equal(h.terminal.text.match(/settled · 3 done/g)?.length, 1, `Pi renders one batch completion card:\n${h.terminal.text}`);
	} finally {
		supervisorResponse.release();
		for (const worker of Object.values(workers)) worker.finish();
		await launchTurn?.catch(() => {});
		await h.close();
	}
});
