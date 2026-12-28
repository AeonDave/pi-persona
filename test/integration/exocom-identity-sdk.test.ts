import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, type Context } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, type AgentSession } from "@earendil-works/pi-coding-agent";
import piPersona from "../../src/extension.ts";
import { rpcUI } from "../setup/target-rpc-ui.ts";
import { loadLedger } from "../../src/exocom/ledger.ts";
import { ledgerPath, workspaceHash } from "../../src/exocom/paths.ts";
import { readAll } from "../../src/exocom/registry.ts";
import { ExocomPlane } from "../../src/exocom/plane.ts";

// Two real SDK supervisors, offline faux models, the real local bus. Every wait is on a session event.

type Step = (context: Context) => ReturnType<typeof fauxAssistantMessage> | Promise<ReturnType<typeof fauxAssistantMessage>>;
const persona = (name: string, extra = "") => `---\nname: ${name}\npersona: true\ndescription: Test persona.\n${extra}---\n${name}.\n`;
const PERSONAS = { scout: persona("scout"), maker: persona("maker"), mute: persona("mute", "tools:\n  deny: [intercom]\n") };

interface ToolEnd { name: string; isError: boolean; text: string; details: any }

const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
const say = (text: string): Step => () => fauxAssistantMessage(text);

function gate() {
	let open!: () => void;
	let reach!: () => void;
	const opened = new Promise<void>((resolve) => { open = resolve; });
	const reached = new Promise<void>((resolve) => { reach = resolve; });
	return { open, reached, hold: (text: string): Step => async () => { reach(); await opened; return fauxAssistantMessage(text); } };
}

/** The reply address and id exactly as the delivered peer message offers them to the model. */
function replyHint(context: Context, body: string): { target: string; in_reply_to: string } {
	const text = context.messages.map((m) => JSON.stringify(m.content)).filter((m) => m.includes(body)).at(-1) ?? "";
	const hint = /exocom_send\(\{ target:\\"([^"\\]+)\\", message:\\"\.\.\.\\", in_reply_to:\\"([^"\\]+)\\"/.exec(text);
	assert.ok(hint, `no reply hint for ${body}: ${text}`);
	return { target: hint[1]!, in_reply_to: hint[2]! };
}

async function bounded<T>(promise: Promise<T>, what: string, ms = 25_000): Promise<T> {
	let timer: NodeJS.Timeout | undefined;
	try {
		return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), ms); })]);
	} finally { clearTimeout(timer); }
}

async function supervisor(label: string, cwd: string, agentDir: string) {
	const provider = `identity-offline-${label}`;
	const faux = fauxProvider({ provider, models: [{ id: "local" }] });
	const steps: Step[] = [];
	const failures: unknown[] = [];
	const router: Step = async (context) => {
		try { return await (steps.shift() ?? say("noted"))(context); }
		catch (error) { failures.push(error); throw error; }
	};
	faux.setResponses(Array.from({ length: 40 }, () => router));
	const runtime = await ModelRuntime.create({ authPath: join(agentDir, `auth-${label}.json`), modelsPath: null, modelsStorePath: join(agentDir, `models-${label}.json`), refreshOnCreate: false, allowModelNetwork: false });
	runtime.registerNativeProvider(faux.provider);
	await runtime.setRuntimeApiKey(provider, "synthetic-key-never-transmitted");
	const settings = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false } });
	const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager: settings, extensionFactories: [piPersona], noContextFiles: true, noSkills: true, noPromptTemplates: true, noThemes: true });
	await loader.reload();
	const { session } = await createAgentSession({ cwd, agentDir, model: faux.models[0]!, modelRuntime: runtime, settingsManager: settings, resourceLoader: loader, sessionManager: SessionManager.inMemory(cwd) });
	const received: string[] = [];
	const tools: ToolEnd[] = [];
	const watchers = new Set<() => void>();
	session.subscribe((event) => {
		if (event.type === "tool_execution_end") tools.push({ name: event.toolName, isError: event.isError, text: JSON.stringify(event.result.content), details: event.result.details });
		if (event.type === "message_end" && event.message.role === "custom" && event.message.customType === "exocom_received") received.push(String(event.message.content));
		for (const watcher of [...watchers]) watcher();
	});
	await session.bindExtensions({ uiContext: rpcUI(), mode: "rpc", onError: e => failures.push(e.error) });
	return {
		session, runtime, steps, received, tools, failures,
		id: session.sessionManager.getSessionId(),
		/** Resolves on the session event that makes `done` true. */
		until(what: string, done: () => boolean, ms?: number): Promise<void> {
			return bounded(new Promise<void>((resolve) => {
				const watch = () => { if (done()) { watchers.delete(watch); resolve(); } };
				watchers.add(watch);
				watch();
			}), `${label}: ${what}`, ms);
		},
		tool(name: string): ToolEnd {
			const found = tools.filter((t) => t.name === name).at(-1);
			assert.ok(found, `${label}: no ${name} result`);
			return found;
		},
	};
}
type Supervisor = Awaited<ReturnType<typeof supervisor>>;

async function workspace(run: (w: { cwd: string; agentDir: string; open: (label: string) => Promise<Supervisor> }) => Promise<void>): Promise<void> {
	const root = await mkdtemp(join(tmpdir(), "exocom-identity-sdk-"));
	const cwd = join(root, "workspace");
	const agentDir = join(root, "agent");
	const extra = join(root, "personas");
	const previous = { ...process.env };
	const opened: Supervisor[] = [];
	try {
		for (const dir of [cwd, agentDir, extra]) await mkdir(dir, { recursive: true });
		for (const [name, text] of Object.entries(PERSONAS)) await writeFile(join(extra, `${name}.md`), text);
		Object.assign(process.env, { PI_CODING_AGENT_DIR: agentDir, PI_PERSONA_EXOCOM: "1", PI_PERSONA_SEED: "off", PI_PERSONA_PERSIST: "off", PI_PERSONA_DIRS: extra });
		await run({ cwd, agentDir, open: async (label) => { const s = await supervisor(label, cwd, agentDir); opened.push(s); return s; } });
	} finally {
		for (const s of opened) {
			await s.session.abort();
			await s.session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
			s.session.dispose();
			await s.runtime.dispose();
		}
		for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key];
		Object.assign(process.env, previous);
		await rm(root, { recursive: true, force: true });
	}
}

const system = (context: Context) => JSON.stringify(context.messages.filter((m) => (m.role as string) === "system"));
const registered = (agentDir: string, cwd: string, session: AgentSession) =>
	readAll(agentDir, workspaceHash(cwd)).find((entry) => entry.session_id === session.sessionManager.getSessionId());
const BOOTSTRAP = "FIRST action: invent a distinct short personal handle";
const count = (items: string[], needle: string) => items.filter((item) => item.includes(needle)).length;

test("two SDK supervisors keep identities, routes and pending work across first contact and persona changes", { timeout: 90_000 }, async () => {
	await workspace(async ({ cwd, agentDir, open }) => {
		const [a, b] = await Promise.all([open("a"), open("b")]);
		const contexts: Record<string, string> = {};
		const seen = (key: string, next: Step): Step => (context) => { contexts[key] = JSON.stringify(context.messages); return next(context); };

		// First contact: the unnamed, idle B is woken by A's message.
		let bTarget = "";
		a.steps.push(
			seen("a-first", () => call("exocom_name", { name: "Amber-Lathe" })),
			() => call("exocom_list", {}),
			() => { bTarget = a.tool("exocom_list").details.peers[0].target; return call("exocom_send", { target: bTarget, message: "FIRST_CONTACT" }); },
			say("sent"),
		);
		b.steps.push(
			seen("b-first", () => call("exocom_name", { name: "scout" })), // reserved by a persona
			seen("b-after-rejection", () => call("exocom_name", { name: "Cobalt-Finch" })),
			(context) => call("exocom_send", { ...replyHint(context, "FIRST_CONTACT"), message: "FIRST_REPLY" }),
			say("replied"),
		);
		await a.session.prompt("coordinate with the other window");
		await a.until("first reply", () => count(a.received, "FIRST_REPLY") === 1);
		await Promise.all([a.session.waitForIdle(), b.session.waitForIdle()]);
		assert.ok(contexts["a-first"]!.includes(BOOTSTRAP));
		assert.match(contexts["b-first"]!, /invent a distinct short personal handle from the current task or inbound peer request/);
		assert.equal(b.tools[0]!.isError, true, "a persona name cannot become a peer identity");
		assert.ok(!contexts["b-after-rejection"]!.includes(BOOTSTRAP), "a rejected name does not restart the bootstrap");
		assert.match(b.received[0]!, /^\[Amber-Lathe[\] (]/);
		assert.match(a.received[0]!, /^\[Cobalt-Finch[\] (]/);
		assert.equal(registered(agentDir, cwd, a.session)?.name, "Amber-Lathe");
		assert.equal(registered(agentDir, cwd, b.session)?.name, "Cobalt-Finch");
		const aTarget = replyHint({ messages: [{ role: "user", content: b.received[0]!, timestamp: 0 }] }, "FIRST_CONTACT").target;
		assert.notEqual(aTarget, bTarget);

		// Both supervisors are mid-turn, each with a claim or an unread message from the other.
		const aGate = gate();
		const bGate = gate();
		a.steps.push(
			// B must send first: a pending ask closes B's gate to further sends, even mid-turn.
			async () => { await bGate.reached; return call("exocom_ask", { target: bTarget, work_key: "review", question: "PENDING_ASK" }); },
			aGate.hold("released"),
			() => call("exocom_claim", { work_key: "a-overlap", write_set: ["src/b.ts"], slice: "overlaps B" }),
			say("A done"),
		);
		b.steps.push(
			() => call("exocom_claim", { work_key: "b-slice", write_set: ["src/b.ts"], slice: "B edit" }),
			() => call("exocom_send", { target: aTarget, message: "PENDING_FROM_B" }),
			bGate.hold("released"),
		);
		try {
			const turns = [a.session.prompt("A works"), b.session.prompt("B works")];
			// A's turn is held only after its ask was sent; B's only after its send.
			await bounded(Promise.all([aGate.reached, bGate.reached]), "both supervisors busy");
			assert.equal(a.tool("exocom_ask").isError, false, a.tool("exocom_ask").text);
			assert.equal(b.tool("exocom_claim").isError, false, b.tool("exocom_claim").text);
			const before = [a.received.length, b.received.length];
			await bounded(Promise.all([a.session.prompt("/persona maker"), b.session.prompt("/persona scout")]), "persona switches");
			assert.deepEqual([a.received.length, b.received.length], before, "nothing is injected into a live turn");
			assert.equal(registered(agentDir, cwd, a.session)?.name, "Amber-Lathe");
			assert.equal(registered(agentDir, cwd, b.session)?.name, "Cobalt-Finch");

			const askId: string = a.tool("exocom_ask").details.ask_id;
			b.steps.push(
				seen("b-ask", () => call("exocom_answer", { ask_id: askId, work_key: "review", ok: true, evidence: "PENDING_ANSWER" })),
				say("answered"),
			);
			aGate.open();
			bGate.open();
			await Promise.all(turns);
			await Promise.all([
				a.until("B's message and answer", () => count(a.received, "PENDING_FROM_B") === 1 && count(a.received, "PENDING_ANSWER") === 1),
				b.until("A's ask answered", () => b.tools.some((t) => t.name === "exocom_answer")),
			]);
			await Promise.all([a.session.waitForIdle(), b.session.waitForIdle()]);
		} finally {
			aGate.open();
			bGate.open();
		}
		assert.equal(b.tool("exocom_answer").isError, false, b.tool("exocom_answer").text);
		assert.equal(count(b.received, "PENDING_ASK"), 1);
		assert.equal(count(a.received, "PENDING_FROM_B"), 1);
		assert.equal(count(a.received, "PENDING_ANSWER"), 1);
		assert.ok(!contexts["b-ask"]!.includes(BOOTSTRAP), "a persona change does not ask for a second name");
		assert.equal(a.tool("exocom_claim").isError, true, "B's claim survives B's persona change");
		assert.match(a.tool("exocom_claim").text, /overlap/);
		assert.deepEqual(loadLedger(ledgerPath(agentDir, workspaceHash(cwd))).claims.map((c) => c.from_session), [b.id]);

		// The addresses learned before the persona changes still name the same sessions.
		// The registry's persona label waits for the heartbeat, so read the switch from the next model request.
		const prompts: string[] = [];
		a.steps.push((context) => { prompts.push(system(context)); return call("exocom_list", {}); }, () => call("exocom_send", { target: bTarget, message: "OLD_ADDRESS" }), say("sent"));
		b.steps.push((context) => { prompts.push(system(context)); return fauxAssistantMessage("here"); });
		await a.session.prompt("list peers");
		await b.session.prompt("report");
		assert.ok(prompts[0]!.includes("<persona>\\nmaker."), "A runs under maker");
		assert.ok(prompts[1]!.includes("<persona>\\nscout."), "B runs under scout");
		assert.equal(a.tool("exocom_send").isError, false, a.tool("exocom_send").text);
		assert.equal(a.tool("exocom_list").details.peers[0].target, `Cobalt-Finch@${bTarget.split("@")[1]}`);
		await b.until("a message to the pre-naming address", () => count(b.received, "OLD_ADDRESS") === 1);
		await b.session.waitForIdle();
		assert.deepEqual([...a.failures, ...b.failures], []);
	});
});

for (const mode of ["receiver only", "both peers", "failed rejoin", "sender reload"] as const) test(`a queued message keeps its original reply identity (${mode})`, { timeout: 60_000 }, async (t) => {
	await workspace(async ({ agentDir, cwd, open }) => {
		const [a, b] = await Promise.all([open("a"), open("b")]);
		const bGate = gate();
		b.steps.push(() => call("exocom_name", { name: "Cobalt-Finch" }), bGate.hold("released"));
		try {
			const turn = b.session.prompt("B works");
			await bounded(bGate.reached, "B busy");
			a.steps.push(
				() => call("exocom_name", { name: "Amber-Lathe" }),
				() => call("exocom_list", {}),
				() => call("exocom_send", { target: a.tool("exocom_list").details.peers[0].target, message: "ACCEPTED_BEFORE_SWITCH" }),
				say("sent"),
			);
			await a.session.prompt("send it");
			assert.equal(a.tool("exocom_send").isError, false, "the sender holds a successful receipt");
			const originalId = a.tool("exocom_send").details.msg_id;
			assert.equal(typeof originalId, "string");
			const sender = registered(agentDir, cwd, a.session);
			const receiver = registered(agentDir, cwd, b.session);
			assert.ok(sender?.public_key && receiver?.public_key && sender.public_key !== receiver.public_key);
			await bounded(b.session.prompt("/persona mute"), "persona switch");
			assert.equal(registered(agentDir, cwd, b.session), undefined, "B left Exocom");
			assert.equal(b.received.length, 0, "a revoked persona cannot receive queued text");
			assert.ok(!b.session.getActiveToolNames().some(name => name.startsWith("exocom_")));
			if (mode === "sender reload") {
				await a.session.reload();
				const reloaded = registered(agentDir, cwd, a.session);
				assert.ok(reloaded && reloaded.session_id === sender.session_id && reloaded.public_key !== sender.public_key);
			} else if (mode !== "receiver only") {
				await a.session.prompt("/persona mute");
				assert.equal(registered(agentDir, cwd, a.session), undefined);
				if (mode === "failed rejoin") {
					const attempt = t.mock.method(ExocomPlane.prototype, "start", async () => {
						throw new Error("temporary fixture admission failure");
					}, { times: 1 });
					await a.session.prompt("/persona maker");
					assert.equal(attempt.mock.callCount(), 1);
					assert.equal(registered(agentDir, cwd, a.session), undefined);
					assert.ok(!a.session.getActiveToolNames().some(name => name.startsWith("exocom_")));
				}
				await a.session.prompt("/persona maker");
				assert.equal(registered(agentDir, cwd, a.session)?.name, "Amber-Lathe");
			}
			b.steps.push(context => {
				const hint = replyHint(context, "ACCEPTED_BEFORE_SWITCH");
				assert.equal(hint.target, "Amber-Lathe@" + createHash("sha256").update(a.id).digest("hex").slice(0, 24));
				assert.equal(hint.in_reply_to, originalId);
				return call("exocom_send", { ...hint, message: "POST_SWITCH_REPLY" });
			}, say("replied"));
			await bounded(b.session.prompt("/persona maker"), "persona switch back");
			assert.equal(registered(agentDir, cwd, b.session)?.name, "Cobalt-Finch", "the name is stable across leaving and rejoining");
			bGate.open();
			await turn;
			await b.until("the accepted message", () => count(b.received, "ACCEPTED_BEFORE_SWITCH") === 1);
			await b.session.waitForIdle();
			assert.equal(count(b.received, "ACCEPTED_BEFORE_SWITCH"), 1);
			assert.deepEqual([...a.failures, ...b.failures], []);
			if (mode === "sender reload") {
				const rejected = b.tool("exocom_send");
				assert.equal(rejected.isError, true);
				assert.match(rejected.text, /reply not sent.*route.*changed/i);
				assert.doesNotMatch(rejected.text, /POST_SWITCH_REPLY|unauthenticated ack/);
				assert.equal(b.tools.filter(tool => tool.name === "exocom_send").length, 1);
				// A new, explicitly addressed message provides a delivery barrier:
				// the stale reply must not precede it in the receiver's FIFO.
				b.steps.push(() => call("exocom_list", {}),
					() => call("exocom_send", { target: b.tool("exocom_list").details.peers[0].target, message: "FRESH_CONTACT" }),
					say("sent"));
				await b.session.prompt("Start a separate conversation with the current peer.");
				assert.equal(b.tool("exocom_send").isError, false);
				await a.until("fresh postcard", () => count(a.received, "FRESH_CONTACT") === 1);
				await a.session.waitForIdle();
				assert.equal(count(a.received, "POST_SWITCH_REPLY"), 0);
				assert.deepEqual([...a.failures, ...b.failures], []);
				return;
			}
			await a.until("threaded reply", () => count(a.received, "POST_SWITCH_REPLY") === 1);
			await a.session.waitForIdle();
			assert.equal(count(a.received, "POST_SWITCH_REPLY"), 1);
			assert.match(a.received[0]!, /— reply ·/);
			for (const peer of [a, b]) assert.equal(peer.tools.filter(tool => tool.name === "exocom_send").length, 1, "no retry");
			const receipt = b.tool("exocom_send");
			assert.equal(receipt.isError, false, receipt.text);
			assert.equal(typeof receipt.details.msg_id, "string");
			assert.notEqual(receipt.details.msg_id, originalId);
			assert.ok(a.received[0]!.includes(`in_reply_to:"${receipt.details.msg_id}"`));
			for (const [peer, original] of [[a, sender], [b, receiver]] as const) {
				const current = registered(agentDir, cwd, peer.session);
				assert.ok(current?.endpoint === original.endpoint && current.public_key === original.public_key);
			}
			assert.deepEqual([...a.failures, ...b.failures], []);
		} finally { bGate.open(); }
	});
});
