/** Real Pi and Persona; only provider responses are scripted. No operator credentials. */
import assert from "node:assert/strict";
import { once, EventEmitter } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, getCurrentTools } from "@earendil-works/pi-ai";
import { createAgentSession, createCodemodeExtension, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager, type ExtensionFactory } from "@earendil-works/pi-coding-agent";
import persona from "../../src/extension.ts";
import { tempDir } from "../setup/temp-dir.ts";
import { rpcUI } from "../setup/target-rpc-ui.ts";

const answer = (s: string) => fauxAssistantMessage(s);
const bash = (command: string) => fauxAssistantMessage(fauxToolCall("bash", { command }), { stopReason: "toolUse" });

const more = () => fauxAssistantMessage(fauxToolCall("target_continue", {}), { stopReason: "toolUse" });
const read = () => fauxAssistantMessage(fauxToolCall("read", { path: "facts" }), { stopReason: "toolUse" });

async function open(extra?: ExtensionFactory, tools = ["bash", "read", "target_continue"]) {
	const cwd = tempDir("pi-target-");
	const agentDir = process.env.PI_CODING_AGENT_DIR!;
	const runtime = await ModelRuntime.create({ authPath: join(cwd, "auth.json"), modelsPath: null,
		modelsStorePath: join(cwd, "models.json"), refreshOnCreate: false, allowModelNetwork: false });
	const faux = fauxProvider({ provider: "target-offline", models: [{ id: "local" }] });
	runtime.registerNativeProvider(faux.provider);
	await runtime.setRuntimeApiKey("target-offline", "offline-fixture");
	const settings = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { enabled: false }, codemode: { mode: "only" } });
	const loader = new DefaultResourceLoader({ cwd, agentDir, settingsManager: settings, extensionFactories: extra ? [persona, extra] : [persona],
		noContextFiles: true, noSkills: true, noPromptTemplates: true, noThemes: true });
	await loader.reload();
	const { session } = await createAgentSession({ cwd, agentDir, model: faux.models[0]!, modelRuntime: runtime,
		resourceLoader: loader, settingsManager: settings, sessionManager: SessionManager.inMemory(cwd), tools });
	const events = new EventEmitter();
	const requests: string[] = [], notices: string[] = [], errors: unknown[] = [], offered: boolean[] = [];
	session.subscribe(event => { if (event.type === "agent_settled") events.emit("done", event); });
	await session.bindExtensions({ mode: "rpc", uiContext: { ...rpcUI(), notify: text => notices.push(text) }, onError: e => errors.push(e) });
	return {
		cwd, session, notices, requests, offered,
		async prompt(text: string, ...replies: ReturnType<typeof answer>[]) {
			assert.ok(session.extensionRunner?.getCommand("target"), "missing supervisor /target");
			faux.setResponses(replies.map(reply => context => {
				requests.push(JSON.stringify(context.messages));
				offered.push(getCurrentTools(context.messages).some(t => t.name === "target_continue"));
				return reply;
			}));
			const end = once(events, "done", { signal: AbortSignal.timeout(12_000) });
			await Promise.all([end, session.prompt(text)]);
			await session.waitForIdle();
			assert.deepEqual(errors, []);
		},
		async status() {
			await session.prompt("/target status");
			return notices.at(-1) ?? "";
		},
		async [Symbol.asyncDispose]() {
			try {
				await session.abort();
				await session.extensionRunner?.emit({ type: "session_shutdown", reason: "quit" });
			} finally {
				session.dispose();
				await runtime.dispose();
			}
		},
	};
}

test("the signal is opt-in, model-only and budgeted; public answers are never control messages", async () => {
	await using h = await open();
	const active = h.session.getActiveToolNames();
	assert.ok(!h.session.getCallableToolNames().includes("target_continue"));
	await h.prompt("hello", answer("Target: continue"));
	assert.doesNotMatch(h.requests[0]!, /Target mode/);
	await writeFile(join(h.cwd, "facts"), "first");
	await h.prompt("/target Finish the list", read(), more(), answer("75:25"));
	assert.equal(h.requests.length, 4);
	assert.match(h.requests[1]!, /Target mode/);
	assert.doesNotMatch(h.requests[1]!.split("Target mode.").at(-1)!, /Target: (?:met|continue|blocked)/);
	assert.match(await h.status(), /reported.*1\/1 extra/i);
	assert.equal(h.session.getLastAssistantText(), "75:25");
	await h.prompt("/target --extra 0 JSON only", answer('{"answer":"Target: continue"}'));
	assert.equal(h.session.getLastAssistantText(), '{"answer":"Target: continue"}');
	await h.prompt("new request", answer("fine"));
	assert.deepEqual(h.offered, [false, true, true, false, false, false]);
	assert.deepEqual(h.session.getActiveToolNames(), active);
	assert.doesNotMatch(h.requests.at(-1)!, /Target mode|checkpoint 1\/1/i);
});

test("observation still works when the model-only signal isn't granted", async () => {
	await using h = await open(undefined, ["bash"]);
	await h.prompt('/target --check "exit 1" Audit', bash("exit 1"), answer("Which window?"));
	assert.deepEqual(h.offered, [false, false]);
	assert.match(await h.status(), /paused.*exit.*1.*0\/1/i);
});

test("a compacted-away request retains its active target, without a second copy in the initial request", async () => {
	let compacted = false;
	await using h = await open(pi => {
		pi.on("turn_end", event => {
			if (!event.toolResults.length || compacted) return;
			compacted = true;
			return { entries: [...event.entries, { type: "compaction", summary: "Old context replaced", firstKeptEntryId: null }] };
		});
	});
	await h.prompt("/target Find SAPPHIRE-42", bash("echo test"), answer("Verified."));
	assert.equal(h.requests.length, 2);
	assert.equal(h.requests[0]!.split("SAPPHIRE-42").length, 2);
	assert.match(h.requests[1]!, /Old context replaced/);
	assert.equal(h.requests[1]!.split("SAPPHIRE-42").length, 2);
	assert.match(await h.status(), /reported/);
});

test("no claim of verification for checks run together with another command", async () => {
	await using h = await open();
	const pair = fauxAssistantMessage([
		fauxToolCall("bash", { command: "echo tested" }, { id: "check" }),
		fauxToolCall("bash", { command: "echo edit > other" }, { id: "other" }),
	], { stopReason: "toolUse" });
	await h.prompt('/target --check "echo tested" Verify', pair, answer("Target: met"));
	assert.match(await h.status(), /paused.*no current/i);
});

test("/target observes the exact direct Bash exit, not model prose, and does not execute the check itself", async () => {
	await using h = await open();
	await writeFile(join(h.cwd, "verify.cjs"), `const fs=require('node:fs');fs.appendFileSync('calls','x');process.exit(fs.existsSync('fixed')?0:1);`);
	await h.prompt('/target --check "node verify.cjs" Make it work', bash("node verify.cjs"), more(),
		bash("echo fixed > fixed"), bash("node verify.cjs"), answer("Evidence ready."));
	assert.equal(h.requests.length, 5);
	assert.match(h.requests[2]!, /Target mode/);
	assert.match(await h.status(), /passed.*exit(ed)? 0/i);
	assert.equal(await readFile(join(h.cwd, "calls"), "utf8"), "xx");
});

test("/target does not use a check before a later tool, a different command, or fake output as proof", async () => {
	await using h = await open();
	await h.prompt('/target --check "echo checked" Verify', bash("echo checked"), bash("echo changed > file"), answer("Target: met"));
	assert.match(await h.status(), /paused.*no current/i);
	await h.session.prompt("/target clear");
	await h.prompt('/target --check "echo checked" Verify', bash("echo checked; echo exit_code=0"), answer("Target: met"));
	assert.match(await h.status(), /paused.*no current/i);
});

test("/target cannot arm a denied check or take ownership of another goal plugin", async () => {
	await using h = await open(undefined, ["read"]);
	assert.ok(h.session.extensionRunner?.getCommand("target"));
	await h.session.prompt('/target --check "echo forbidden" Test');
	assert.match(h.notices.at(-1)!, /bash/i);
	assert.equal(h.session.isIdle, true);
	await using other = await open(pi => { pi.registerCommand("goal", { description: "external goal", handler: async () => {} }); });
	await other.session.prompt("/target something");
	assert.match(other.notices.at(-1)!, /\/goal/);
	assert.ok(other.session.extensionRunner?.getCommand("goal"));
});

test("an unrelated alarm does not hold a passed check or invite another request", async () => {
	await using h = await open(undefined, ["timer", "bash"]);
	const timer = fauxAssistantMessage(fauxToolCall("timer", { action: "arm", message: "Later", delaySeconds: 1800 }), { stopReason: "toolUse" });
	await h.prompt('/target --check "echo done" Decide', timer, bash("echo done"), answer("done"));
	assert.match(await h.status(), /passed.*exit.*0/i);
	assert.equal(h.requests.length, 3);
});

test("status during asynchronous preflight is a read, not cancellation", async () => {
	const events = new EventEmitter();
	const entered = once(events, "entered"), gate = once(events, "resume");
	await using h = await open(pi => {
		pi.on("input", async () => { events.emit("entered"); await gate; });
	});
	const run = h.prompt("/target Inspect", answer("75:25"));
	try {
		await Promise.race([entered, run]);
		assert.match(await h.status(), /starting/);
		assert.match(await h.status(), /starting/);
	} finally { events.emit("resume"); await run; }
	assert.match(h.requests[0]!, /Target mode/);
	assert.match(await h.status(), /reported/);
});

test("a late abort cannot confirm a genuine check as a successful settlement", async () => {
	await using h = await open(pi => { pi.on("agent_before_settle", (_, ctx) => ctx.abort()); });
	await h.prompt('/target --check "echo done" Inspect', bash("echo done"), answer("Target: met"));
	assert.match(await h.status(), /paused.*interrupt/i);
	assert.ok(!h.notices.some(s => s.startsWith("Target passed")));
});

for (const response of ["Which environment?", "Target: blocked.", "**Target: met**", "Target: continue"]) {
	test(`a red check never turns prose into authorization: ${response}`, async () => {
		await using h = await open();
		await h.prompt('/target --check "exit 1" Inspect', bash("exit 1"), answer(response), answer("unexpected"));
		assert.equal(h.requests.length, 2);
		assert.match(await h.status(), /paused.*exit.*1.*0\/1/i);
	});
}

for (const parallel of [false, true]) test(`native read preserves current verification (parallel=${parallel})`, async () => {
	await using h = await open();
	await writeFile(join(h.cwd, "facts"), "data");
	const pair = fauxAssistantMessage([
		fauxToolCall("bash", { command: "echo tested" }, { id: "check" }),
		fauxToolCall("read", { path: "facts" }, { id: "facts" }),
	], { stopReason: "toolUse" });
	await h.prompt('/target --check "echo tested" Verify', ...(parallel ? [pair] : [bash("echo tested"), read()]), answer("75:25"));
	assert.match(await h.status(), /passed.*exit.*0/i);
});

test("fresh work can request a missing check, a duplicate read cannot earn a second extra", async () => {
	await using h = await open();
	await writeFile(join(h.cwd, "facts"), "data");
	await h.prompt('/target --extra 5 --check "echo tested" Verify', read(), more(), read(), more(), answer("unexpected"));
	assert.equal(h.requests.length, 4);
	assert.match(await h.status(), /paused.*no new.*1\/5/i);
	await h.prompt("/target resume", bash("echo tested"), answer("OK"));
	assert.match(await h.status(), /passed.*0\/5/i);
});

test("a hidden direct Bash declaration cannot be used for a checked target", async () => {
	await using h = await open(createCodemodeExtension(), ["codemode", "bash"]);
	await h.session.prompt('/target --check "echo test" Verify');
	assert.match(h.notices.at(-1) ?? "", /direct bash/i);
	assert.equal(h.session.isIdle, true);
});

test("an intercepted prompt is unconfirmed, never retried and cannot hijack later input", async () => {
	const handled = new EventEmitter();
	await using h = await open(pi => {
		pi.on("input", e => {
			if (e.text !== "intercept") return;
			handled.emit("handled");
			return { action: "handled" };
		});
	});
	await Promise.all([once(handled, "handled", { signal: AbortSignal.timeout(5000) }), h.session.prompt("/target intercept")]);
	assert.match(await h.status(), /starting.*pause.*clear/i);
	await h.prompt("other task", answer("done"));
	assert.doesNotMatch(h.requests[0]!, /Target mode/);
});

test("an operator shell after the check invalidates its evidence", async () => {
	await using h = await open(pi => {
		pi.on("tool_result", async e => {
			if (e.toolName === "bash") await h.session.extensionRunner!.emitUserBash({
				type: "user_bash", command: "echo changed > file", excludeFromContext: true, cwd: h.cwd,
			});
		});
	});
	await h.prompt('/target --check "echo checked" Verify', bash("echo checked"), answer("Target: met"));
	assert.match(await h.status(), /paused.*shell/i);
});

for (const action of ["pause", "clear", "shell"]) test(`/target ${action} during a downstream hook revokes the outstanding continuation`, async () => {
	let proposed = false;
	await using h = await open(pi => {
		pi.on("agent_before_settle", async e => {
			if (e.continue) {
				proposed = true;
				if (action === "shell") await h.session.extensionRunner!.emitUserBash({
					type: "user_bash", command: "echo manual", excludeFromContext: true, cwd: h.cwd,
				});
				else await h.session.prompt(`/target ${action}`);
			}
		});
	});
	await writeFile(join(h.cwd, "facts"), "data");
	await h.prompt("/target Fix it", read(), more(), answer("unexpected"));
	assert.ok(proposed);
	assert.equal(h.requests.length, 2);
	assert.match(await h.status(), action === "clear" ? /No target/ : /paused.*0\/1/);
});

test("a repeated failing check with no other work stops before a larger allowance is used up", async () => {
	await using h = await open();
	await h.prompt('/target --extra 4 --check "exit 1" Verify', bash("exit 1"), more(),
		bash("exit 1"), more(), answer("unexpected"));
	assert.equal(h.requests.length, 4);
	assert.match(await h.status(), /paused.*no new.*1\/4/i);
});

test("a blocked check and a failed tool do not invite blind retries", async () => {
	await using h = await open(pi => {
		pi.on("tool_call", e => e.toolName === "bash" ? { block: true, reason: "operator declined" } : undefined);
	});
	await writeFile(join(h.cwd, "facts"), "data");
	await h.prompt('/target --check "echo bad" Verify', read(), bash("echo bad"), more(), answer("unexpected"));
	assert.match(await h.status(), /paused.*unavailable/i);
	assert.equal(h.requests.length, 3);
	await h.session.prompt("/target clear");
	await h.prompt("/target Check", bash("echo bad"), more());
	assert.match(await h.status(), /paused.*(?:unavailable|no new)/i);
});

for (const method of ["steer", "followUp"] as const) test(`late ${method} reaches Pi once without Target guidance or a charged extra`, async () => {
	let queued = false;
	await using h = await open(pi => {
		pi.on("agent_before_settle", async ({ continue: proposed }) => {
			if (!proposed || queued) return;
			queued = true;
			await h.session[method]("Take the new direction");
		});
	});
	await writeFile(join(h.cwd, "facts"), "data");
	// Pi 1.12 can run on a terminating tool result before draining a late follow-up.
	// Don't require the extra native request, but never let it inherit Target authority.
	await h.prompt("/target Inspect", read(), more(), answer("Acknowledged"), answer("Follow-up received"));
	assert.ok(queued);
	assert.equal(h.session.pendingMessageCount, 0);
	const subsequent = h.requests.slice(2);
	assert.ok(subsequent.length === 1 || (method === "followUp" && subsequent.length === 2));
	assert.equal(subsequent.filter(request => request.includes("Take the new direction")).length, 1);
	assert.match(subsequent.at(-1)!, /Take the new direction/);
	for (const request of subsequent) assert.doesNotMatch(request, /Target mode/);
	assert.ok(!h.offered.slice(2).includes(true));
	assert.match(await h.status(), /paused.*0\/1/i);
});

test("recovered ordinary errors don't discredit a later exact check", async () => {
	await using h = await open();
	await h.prompt('/target --check "echo done" Fix it', read(), bash("echo done"), answer("Verified."));
	assert.match(await h.status(), /passed.*exit.*0/);
});

test("an interrupted exact check cannot earn another request via subsequent work", async () => {
	await using h = await open();
	await h.prompt('/target --check "exit 130" Inspect', bash("exit 130"), bash("echo progress"), more(), answer("unexpected"));
	assert.equal(h.requests.length, 3);
	assert.match(await h.status(), /paused.*unavailable/);
});

test("a revoked Bash grant suppresses reassessment of an unfinished checked target", async () => {
	await using h = await open(pi => {
		pi.on("tool_result", e => {
			if (e.toolName === "read") pi.setActiveTools(pi.getActiveTools().filter(name => name !== "bash"));
		});
	});
	await writeFile(join(h.cwd, "facts"), "data");
	await h.prompt('/target --check "echo done" Inspect', read(), more(), answer("unexpected"));
	assert.equal(h.requests.length, 2);
	assert.match(await h.status(), /paused.*unavailable/);
});

test("a failed native read is not a mutation; a plain report is still an answer after an error", async () => {
	await using h = await open();
	await h.prompt('/target --check "echo done" Fix it', bash("echo done"), read(), answer("Verified."));
	assert.match(await h.status(), /passed.*exit.*0/);
	await h.session.prompt("/target clear");
	await h.prompt("/target Inspect", bash("exit 1"), answer("Here is what failed."));
	assert.match(await h.status(), /reported/);
});

test("distinct Bash observations count once; a short tool preamble is not a verdict", async () => {
	await using h = await open();
	const signal = fauxAssistantMessage([{ type: "text", text: "One more step." }, fauxToolCall("target_continue", {})], { stopReason: "toolUse" });
	await h.prompt("/target --extra 3 Inspect", bash("echo datum"), signal, bash("echo datum"), more(), answer("unexpected"));
	assert.equal(h.requests.length, 4);
	assert.match(await h.status(), /paused.*no new.*1\/3/);
});

test("intercepted steering revokes a proposal without authorizing a request on the tool tail", async () => {
	await using h = await open(pi => {
		pi.on("input", e => e.text === "handled" ? { action: "handled" } : undefined);
		pi.on("agent_before_settle", async e => { if (e.continue) await h.session.steer("handled"); });
	});
	await writeFile(join(h.cwd, "facts"), "data");
	await h.prompt("/target Inspect", read(), more(), answer("unexpected"));
	assert.equal(h.requests.length, 2);
	assert.match(await h.status(), /paused.*0\/1/);
});

test("a signal in a batch cannot buy a continuation or attest to a check", async () => {
	await using h = await open();
	const pair = fauxAssistantMessage([
		fauxToolCall("bash", { command: "echo tested" }, { id: "check" }),
		fauxToolCall("target_continue", {}, { id: "request" }),
	], { stopReason: "toolUse" });
	await h.prompt('/target --check "echo tested" Verify', pair, answer("Finished."));
	assert.match(await h.status(), /paused.*0\/1/i);
	assert.equal(h.requests.length, 2);
});

test("a manual pause during a run takes effect before another request; an ordinary prompt is not a resume", async () => {
	let start!: () => void, release!: () => void;
	const started = new Promise<void>(resolve => { start = resolve; });
	const gate = new Promise<void>(resolve => { release = resolve; });
	await using h = await open(pi => {
		pi.on("tool_call", async e => {
			if (e.toolName !== "bash") return;
			start();
			await gate;
		});
	});
	const run = h.prompt("/target Check", bash("echo active"), answer("Target: continue"));
	try {
		await Promise.race([started, run]);
		await h.session.prompt("/target pause");
	} finally { release(); }
	await run;
	assert.equal(h.requests.length, 2);
	assert.match(await h.status(), /paused.*operator/i);
	await h.prompt("unrelated", answer("done"));
	assert.doesNotMatch(h.requests.at(-1)!, /Target mode/);
	await h.session.reload();
	assert.match(await h.status(), /No target/);
});

for (const stop of ["abort", "veto"] as const) test(`a late ${stop} cannot leak a requested continuation into the next prompt`, async () => {
	let proposed = false;
	await using h = await open(pi => {
		pi.on("agent_before_settle", (event, ctx) => {
			if (!event.continue) return;
			proposed = true;
			if (stop === "abort") ctx.abort();
			else return { continue: false };
		});
	});
	await writeFile(join(h.cwd, "facts"), "data");
	await h.prompt("/target Fix it", read(), more());
	assert.equal(proposed, true);
	assert.equal(h.requests.length, 2);
	assert.match(await h.status(), /paused/i);
	await h.prompt("another topic", answer("fine"));
	assert.doesNotMatch(h.requests.at(-1)!, /Target mode|checkpoint 1\/1/i);
});
