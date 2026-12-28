import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, type ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import piPersona from "../../src/extension.ts";
import { ExocomPlane } from "../../src/exocom/plane.ts";
import { endpoint, workspaceHash } from "../../src/exocom/paths.ts";
import { EXOCOM } from "../../src/exocom/limits.ts";
import { EXOCOM_RELOAD_ENTRY, unconsumedReloadIds } from "../../src/exocom/reload.ts";
import { parseCommunicationCardDetails } from "../../src/ui/communication-card.ts";

function ui(notify: ExtensionUIContext["notify"]): ExtensionUIContext {
	return {
		select: async () => undefined, confirm: async () => false, input: async () => undefined,
		notify, onTerminalInput: () => () => {}, setStatus: () => {}, setWorkingMessage: () => {},
		setWorkingVisible: () => {}, setWorkingIndicator: () => {}, setHiddenThinkingLabel: () => {}, setWidget: () => {},
		setFooter: () => {}, setHeader: () => {}, setTitle: () => {}, custom: async <T>() => undefined as T,
		pasteToEditor: () => {}, setEditorText: () => {}, getEditorText: () => "", editor: async () => undefined,
		addAutocompleteProvider: () => {}, setEditorComponent: () => {}, getEditorComponent: () => undefined,
		theme: {} as ExtensionUIContext["theme"], getAllThemes: () => [], getTheme: () => undefined,
		setTheme: () => ({ success: true }), getToolsExpanded: () => false, setToolsExpanded: () => {},
	};
}

for (const mode of ["active", "muted retry", "expired before retry", "off branch at retry", "rejected restoration"] as const)
test(`queued peer messages across native reload: ${mode}`, { timeout: 30_000 }, async (t) => {
	const muted = mode !== "active";
	const shouldRestore = !muted || mode === "muted retry";
	const root = await mkdtemp(join(tmpdir(), "exocom-reload-sdk-"));
	const cwd = join(root, "workspace");
	const agentDir = join(root, "agent");
	await mkdir(cwd, { recursive: true });
	await mkdir(agentDir, { recursive: true });
	const previous = { ...process.env };
	Object.assign(process.env, { PI_CODING_AGENT_DIR: agentDir, PI_PERSONA_EXOCOM: "1", PI_PERSONA_SEED: "off", PI_PERSONA_PERSIST: "off" });
	if (muted) {
		const personas = join(root, "personas");
		await mkdir(personas);
		await writeFile(join(personas, "mute.md"), "---\nname: mute\npersona: true\ntools:\n  deny: [intercom]\n---\nMute Exocom.\n");
		process.env.PI_PERSONA_DIRS = personas;
	}
	let release!: () => void;
	const gate = new Promise<void>((resolve) => { release = resolve; });
	let started!: () => void;
	const busy = new Promise<void>((resolve) => { started = resolve; });
	let holdRestoredSettlement = false;
	let releaseSettlement!: () => void;
	const settlementGate = new Promise<void>((resolve) => { releaseSettlement = resolve; });
	let settlementReached!: () => void;
	const settling = new Promise<void>((resolve) => { settlementReached = resolve; });
	let firstId = "";
	let queuedId = "";
	const senderId = `reload-sender-${process.pid}`;
	const senderTarget = `ReloadSender@${createHash("sha256").update(senderId).digest("hex").slice(0, 24)}`;
	const faux = fauxProvider({ provider: "exocom-reload-offline", models: [{ id: "local" }] });
	faux.setResponses([
		() => fauxAssistantMessage(fauxToolCall("exocom_send", { target: senderTarget, message: "first reply", in_reply_to: firstId }, { id: "first-reply" }), { stopReason: "toolUse" }),
		() => fauxAssistantMessage("first reply sent"),
		async () => { started(); await gate; return fauxAssistantMessage("busy turn finished"); },
		() => fauxAssistantMessage(fauxToolCall("exocom_send", { target: senderTarget, message: "reply after reload", in_reply_to: queuedId }, { id: "restored-reply" }), { stopReason: "toolUse" }),
		() => { holdRestoredSettlement = true; return fauxAssistantMessage("received"); },
	]);
	const runtime = await ModelRuntime.create({ authPath: join(agentDir, "auth.json"), modelsPath: null, modelsStorePath: join(agentDir, "models.json"), refreshOnCreate: false, allowModelNetwork: false });
	runtime.registerNativeProvider(faux.provider);
	await runtime.setRuntimeApiKey("exocom-reload-offline", "synthetic-key-never-transmitted");
	const settings = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } });
	const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager: settings, extensionFactories: [piPersona, (pi) => {
		// A companion may still be finishing its settlement work after the inner agent is idle.
		pi.on("agent_before_settle", async () => {
			if (!holdRestoredSettlement) return;
			holdRestoredSettlement = false;
			settlementReached();
			await settlementGate;
		});
	}], noContextFiles: true, noSkills: true, noPromptTemplates: true, noThemes: true });
	await loader.reload();
	const { session } = await createAgentSession({ cwd, agentDir, model: faux.models[0]!, modelRuntime: runtime, settingsManager: settings, resourceLoader: loader, sessionManager: SessionManager.inMemory(cwd) });
	const received: string[] = [];
	const messages: Array<{ id?: string; text: string }> = [];
	const diagnostics: string[] = [];
	const notices: string[] = [];
	session.subscribe((event) => {
		if (event.type === "tool_execution_end" && event.isError) diagnostics.push(JSON.stringify(event.result));
		if (event.type === "message_end" && event.message?.role === "custom" && event.message.customType === "exocom_received") {
			received.push(JSON.stringify(event.message));
			messages.push(...(parseCommunicationCardDetails(event.message.details)?.messages ?? []));
		}
	});
	const hash = workspaceHash(cwd);
	const replies: Array<{ msg_id: string; in_reply_to?: string; hops: number }> = [];
	const sender = new ExocomPlane({ agentDir, hash, identity: { session_id: senderId, name: "ReloadSender", persona: "", purpose: "", color: "", model: "offline", endpoint: endpoint(agentDir, hash, senderId, process.platform), cwd }, getCard: () => ({ name: "ReloadSender", persona: "", model: "offline", context_pct: 0, inbox: 0 }), onInbound: (msg) => { replies.push(msg); return { accepted: true }; } });
	try {
		await session.bindExtensions({ uiContext: ui((message) => { notices.push(message); }), mode: "rpc" });
		// A joined session is offered the thirteen Exocom tools, and not the handle tool that would refuse it.
		const offered = session.getActiveToolNames();
		assert.equal(offered.filter((name) => name.startsWith("exocom_")).length, 13, offered.join(" "));
		assert.equal(offered.includes("agent_name"), false, offered.join(" "));
		session.setActiveToolsByName(["exocom_send"]);
		await sender.start();
		const manager = session.sessionManager;
		const sessionId = manager.getSessionId();
		const registered = () => sender.listPeers().find((peer) => peer.session_id === sessionId);
		const outstanding = () => unconsumedReloadIds(manager.getEntries(), sessionId);
		const receiver = registered();
		assert.ok(receiver, "the SDK session registered in the isolated scope");
		firstId = (await sender.send(receiver.target, "start reply chain")).msg_id;
		let deadline = Date.now() + 5000;
		while (replies.length < 1 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
		await session.waitForIdle();
		assert.equal(replies[0]?.in_reply_to, firstId, JSON.stringify({ received, diagnostics }));
		assert.equal(replies[0]?.hops, 1);
		received.length = 0;
		messages.length = 0;
		const otherBranch = manager.getLeafId();
		const turn = session.prompt("hold this turn");
		await busy;
		queuedId = (await sender.send(receiver.target, "EXOCOM_RELOAD_PROBE", replies[0]!.msg_id)).msg_id;
		const expected = [{ id: queuedId, text: "EXOCOM_RELOAD_PROBE" }];
		const heldAt = Date.now() - EXOCOM.SEEN_TTL_MS / 2;
		if (muted) {
			const second = await sender.send(receiver.target, "EXOCOM_RELOAD_SECOND");
			expected.push({ id: second.msg_id, text: "EXOCOM_RELOAD_SECOND" });
			const holdClock = mode === "expired before retry" ? t.mock.method(Date, "now", () => heldAt) : undefined;
			try { await session.prompt("/persona mute"); } finally { holdClock?.mock.restore(); }
			assert.equal(registered(), undefined, "the receiver left the plane before reload");
			assert.deepEqual(outstanding(), [], "muting alone does not write a handoff");
			process.env.PI_PERSONA_DEFAULT = "mute";
		}
		assert.equal(received.length, 0, "the accepted messages are held while the supervisor is busy");
		release();
		await turn;
		assert.equal(received.length, 0, "the queued delivery has not fired before reload");
		await session.reload();
		if (muted) {
			assert.equal(session.sessionManager, manager, "native reload keeps the handoff's manager");
			assert.equal(registered(), undefined, "the receiver is still muted after native reload");
			assert.equal(received.length, 0);
			const ids = outstanding();
			assert.equal(ids.length, 1, "reload saved exactly one authorized handoff");
			const snapshotLeaf = manager.getLeafId();
			const start = t.mock.method(ExocomPlane.prototype, "start", async () => {
				throw new Error("temporary fixture admission failure");
			}, { times: 1 });
			await session.prompt("/persona off");
			assert.equal(start.mock.callCount(), 1);
			assert.equal(registered(), undefined, "failed start did not publish the receiver");
			assert.ok(!session.getActiveToolNames().some((name) => name.startsWith("exocom_")));
			assert.equal(received.length, 0, "failed start did not disclose peer text");
			assert.ok(notices.some((notice) => notice.includes("the original handoff remains pending")));
			assert.ok(!notices.some((notice) => notice.includes("EXOCOM_RELOAD_")));
			assert.deepEqual(outstanding(), ids);

			if (mode === "off branch at retry") {
				assert.ok(otherBranch && snapshotLeaf);
				manager.branch(otherBranch);
				assert.ok(!manager.getBranch().some((entry) => entry.id === snapshotLeaf));
			}
			// Past the original deadline, but well within a TTL incorrectly restarted at reload or failure.
			const expired = heldAt + EXOCOM.SEEN_TTL_MS + 1;
			const clock = mode === "expired before retry" ? t.mock.method(Date, "now", () => expired) : undefined;
			const originalRestore = ExocomPlane.prototype.restoreInboundContext;
			let restoreCalls = 0;
			const restore = mode === "rejected restoration" ? t.mock.method(ExocomPlane.prototype, "restoreInboundContext",
				function (this: ExocomPlane, context: Parameters<typeof originalRestore>[0]) {
					return ++restoreCalls === 1 && originalRestore.call(this, context);
				}, { times: 2 }) : undefined;
			notices.length = 0;
			try { await session.prompt("/persona off"); } finally { clock?.mock.restore(); }
			if (restore) {
				assert.equal(restore.mock.callCount(), 2, "the second item's context was rejected");
				assert.equal(registered(), undefined, "rejected restoration rolls back the admission");
				assert.equal(received.length, 0, "the valid prefix was not delivered");
				await session.prompt("/persona off");
			}
			const readmitted = registered();
			assert.ok(readmitted, "the receiver eventually rejoins");
			assert.notEqual(readmitted.public_key, receiver.public_key, "transport identity does not survive native reload");
			if (!shouldRestore) {
				assert.deepEqual(outstanding(), [], "a terminal rejection consumes the authorization across branches");
				assert.ok(notices.some((notice) => notice.includes("pending peer messages could not be restored")));
				assert.ok(!notices.some((notice) => notice.includes("EXOCOM_RELOAD_")));
				if (mode === "off branch at retry") manager.branch(snapshotLeaf!);
			}
			delete process.env.PI_PERSONA_DEFAULT;
		}
		if (!shouldRestore) {
			await session.reload();
			await new Promise((resolve) => setTimeout(resolve, 300));
			assert.deepEqual(messages, [], "no rejected handoff is later replayed");
			return;
		}
		deadline = Date.now() + 5000;
		while (received.length === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
		const delivered = () => messages.map(({ id, text }) => ({ id, text }));
		assert.deepEqual(delivered(), expected, "the original accepted IDs and bodies arrive once, in FIFO order");
		assert.deepEqual(outstanding(), [], "admission consumes the handoff");
		const handoffEntries = manager.getEntries().filter((entry) => entry.type === "custom" && entry.customType === EXOCOM_RELOAD_ENTRY);
		assert.equal(handoffEntries.length, 2, "one snapshot and one consumption marker, no replacement handoff");
		while (replies.length < 2 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
		await session.agent.waitForIdle();
		await settling;
		assert.equal(session.isStreaming, true, "the inner agent can be idle while the SDK session is still settling");
		const settled = session.waitForIdle();
		releaseSettlement();
		await settled;
		assert.equal(session.isStreaming, false, "reload waits for the complete session, including companion settlement");
		assert.equal(received.length, 1, "one restored peer delivery reaches the session");
		assert.match(received[0]!, /EXOCOM_RELOAD_PROBE/);
		assert.equal(replies[1]?.in_reply_to, queuedId);
		assert.equal(replies[1]?.hops, 3, "reply chain depth survives reload");
		await session.reload();
		await new Promise((resolve) => setTimeout(resolve, 300));
		assert.equal(received.length, 1, "a second reload does not replay the delivered batch");
		assert.deepEqual(delivered(), expected);
	} finally {
		release();
		releaseSettlement();
		await sender.stop();
		await session.abort();
		await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
		session.dispose();
		for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key];
		Object.assign(process.env, previous);
		await rm(root, { recursive: true, force: true });
	}
});
