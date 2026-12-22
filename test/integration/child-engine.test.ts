import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { MAX_TIMER_DELAY_MS } from "../../src/core/config.ts";
import { runChildAgent } from "../../src/engine/child.ts";

const FAKE = fileURLToPath(new URL("../fixtures/fake-pi.mjs", import.meta.url));
const resolveFake = (args: string[]) => ({ command: process.execPath, args: [FAKE, ...args] });
const JSON_STREAM = fileURLToPath(new URL("../fixtures/child-json-stream.mjs", import.meta.url));

function resolveJsonStream(payload: string, mode: "exit" | "hang" | "ignore-sigterm" = "exit", delayMs = 0) {
	return () => ({ command: process.execPath, args: [JSON_STREAM, mode, String(delayMs), payload] });
}

function resolveJsonBurst(events: unknown[]) {
	const payload = `${events.map((event) => JSON.stringify(event)).join("\n")}\n`;
	return resolveJsonStream(payload);
}

test("runChildAgent spawns a child, parses output + usage, and reports success", async () => {
	const r = await runChildAgent({ task: "do the thing" }, undefined, { resolveInvocation: resolveFake });
	assert.equal(r.ok, true);
	assert.equal(r.exitCode, 0);
	assert.match(r.output, /echo: Task: do the thing/);
	assert.equal(r.usage.input, 5);
	assert.equal(r.usage.output, 3);
	assert.equal(r.usage.turns, 1);
	assert.equal(r.model, "stub/model");
	assert.equal(r.stopReason, "end");
	assert.equal(r.aborted, false);
});

test("runChildAgent passes model/tool allow+deny flags through to the child", async () => {
	const seen: string[] = [];
	const r = await runChildAgent({ task: "x", model: "prov/m", tools: ["read", "grep", "edit"], excludeTools: ["edit"] }, undefined, {
		resolveInvocation: (args) => {
			seen.push(...args);
			return resolveFake(args);
		},
	});
	assert.equal(r.ok, true);
	assert.ok(seen.includes("--model") && seen.includes("prov/m"));
	assert.ok(seen.includes("--tools") && seen.includes("read,grep,edit"));
	assert.ok(seen.includes("--exclude-tools") && seen.includes("edit"));
	assert.ok(seen.includes("--no-session"));
});

test("a child's prompt directory names its supervisor, so cleanup can tell a stranded one, and goes on exit", async () => {
	let file = "";
	const r = await runChildAgent({ task: "x", systemPrompt: "Role text" }, undefined, {
		resolveInvocation: (args) => {
			file = args[args.indexOf("--append-system-prompt") + 1]!;
			assert.equal(readFileSync(file, "utf8"), "Role text");
			return resolveFake(args);
		},
	});
	assert.equal(r.ok, true);
	assert.equal(dirname(dirname(file)), tmpdir());
	assert.match(basename(dirname(file)), new RegExp(`^pi-persona-prompt-${process.pid}-[A-Za-z0-9]{6}$`));
	assert.equal(existsSync(dirname(file)), false);
});

test("runChildAgent forwards the supervisor's context-file and native MCP opt-outs", async (t) => {
	const originalArgv = process.argv;
	t.after(() => { process.argv = originalArgv; });
	for (const [flags, noContext, noMcp] of [
		[[], false, false], [["-nc"], true, false], [["--no-context-files", "--no-mcp"], true, true],
		[["--", "--no-context-files", "--no-mcp"], false, false],
	] as const) {
		process.argv = [originalArgv[0]!, originalArgv[1]!, ...flags];
		const seen: string[] = [];
		const result = await runChildAgent({ task: "host options", mcp: true }, undefined, {
			resolveInvocation: (args) => {
				seen.push(...args);
				return resolveFake(args);
			},
		});
		assert.equal(result.ok, true);
		assert.equal(seen.includes("--no-context-files"), noContext);
		assert.equal(seen.includes("--no-mcp"), noMcp);
	}
});

test("runChildAgent turns an explicit empty tool allowlist into --no-tools", async () => {
	const seen: string[] = [];
	const r = await runChildAgent({ task: "x", tools: [] }, undefined, {
		resolveInvocation: (args) => {
			seen.push(...args);
			return resolveFake(args);
		},
	});
	assert.equal(r.ok, true);
	assert.ok(seen.includes("--no-tools"), "[] is deny-all, not an absent/default tool grant");
	assert.equal(seen.includes("--tools"), false);
});

test("runChildAgent disables pi-persona in the spawned child (prevents fork-bomb recursion)", async () => {
	const r = await runChildAgent({ task: "check [env]" }, undefined, { resolveInvocation: resolveFake });
	assert.equal(r.ok, true);
	assert.match(r.output, /PI_PERSONA_DISABLE=1/);
	assert.match(r.output, /PI_PERSONA_CHILD=1/);
	assert.match(r.output, /PI_PERSONA_LEG=1/, "the dedicated worker-leg marker is exported to the child");
});

test("runChildAgent reports live progress via onProgress", async () => {
	const snaps: Array<{ output: string; turns: number; tokens: number }> = [];
	const r = await runChildAgent({ task: "do it" }, undefined, {
		resolveInvocation: resolveFake,
		onProgress: (s) => snaps.push(s),
	});
	assert.equal(r.ok, true);
	assert.ok(snaps.length >= 1, "onProgress called at least once");
	assert.match(snaps[snaps.length - 1]!.output, /echo: Task: do it/);
});

test("runChildAgent coalesces one non-tool stdout chunk to one live update plus the final settle", async () => {
	const events = Array.from({ length: 32 }, (_, i) => ({
		type: "message_update",
		message: { role: "assistant", content: [{ type: "text", text: `partial-${i}` }] },
	}));
	const snaps: unknown[] = [];
	const result = await runChildAgent({ task: "burst" }, undefined, {
		resolveInvocation: resolveJsonBurst(events),
		onProgress: (snap) => snaps.push(snap),
	});

	assert.equal(result.ok, true);
	assert.equal(snaps.length, 2, "the 32 parsed lines share one chunk update; finish adds one terminal snapshot");
});

test("runChildAgent emits each lifecycle tool transition exactly once without per-line noise", async () => {
	const events = [
		{ type: "message_update", message: { role: "assistant", content: [{ type: "text", text: "working" }] } },
		{ type: "tool_execution_start", toolCallId: "call-1", toolName: "read", args: { path: "secret" } },
		{ type: "tool_execution_start", toolCallId: "call-1", toolName: "read", args: { path: "secret" } },
		{ type: "tool_execution_end", toolCallId: "call-1", toolName: "read", result: { output: "secret" }, isError: false },
		{ type: "tool_execution_end", toolCallId: "call-1", toolName: "read", result: { output: "secret" }, isError: false },
	];
	const snaps: Array<{ toolEvent?: unknown }> = [];
	const result = await runChildAgent({ task: "tool burst" }, undefined, {
		resolveInvocation: resolveJsonBurst(events),
		onProgress: (snap) => snaps.push(snap),
	});

	assert.equal(result.ok, true);
	assert.deepEqual(snaps.flatMap((snap) => snap.toolEvent ? [snap.toolEvent] : []), [
		{ phase: "start", callId: "call-1", name: "read" },
		{ phase: "end", callId: "call-1", name: "read", failed: false },
	]);
	assert.equal(snaps.length, 4, "two lifecycle transitions + one coalesced chunk update + final settle");
});

test("runChildAgent surfaces an error stop reason as a failure", async () => {
	const r = await runChildAgent({ task: "boom [fail]" }, undefined, { resolveInvocation: resolveFake });
	assert.equal(r.ok, false);
	assert.equal(r.stopReason, "error");
	assert.equal(r.errorMessage, "stub failure");
});

test("runChildAgent kills a hung child after timeoutMs and reports the timeout (timedOut, not aborted)", async () => {
	const r = await runChildAgent({ task: "hang [sleep]" }, undefined, {
		resolveInvocation: resolveFake,
		killGraceMs: 200,
		timeoutMs: 150,
	});
	assert.equal(r.timedOut, true, "timeout is reported via timedOut");
	assert.equal(r.aborted, false, "a timeout is NOT an abort");
	assert.equal(r.ok, false);
	assert.match(r.errorMessage ?? "", /timed out/);
	assert.match(r.errorMessage ?? "", /raise this leg's timeoutMs if its tool is legitimately silent/, "the idle-timeout text names the remedy");
	assert.doesNotMatch(r.errorMessage ?? "", /open tool/, "a silent child has no observed tool to attribute");
});

for (const deadline of ["timeoutMs", "hardTimeoutMs", "startupTimeoutMs"] as const) {
	test(`runChildAgent preserves the stream error known at ${deadline} before final drain`, async (t) => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		const report = (errorMessage: string) => JSON.stringify({ type: "message_end", message: { role: "assistant", content: [], errorMessage } });
		// Complete lines are delivered immediately. The final record has no newline and first
		// becomes an event in finish(), after the watchdog has initiated termination.
		const prior = deadline === "startupTimeoutMs" ? "" : report("preexisting failure") + "\n";
		const payload = prior + report("This operation was aborted");
		let observed!: () => void;
		const firstChunk = new Promise<void>((resolve) => { observed = resolve; });
		const run = runChildAgent({ task: "deadline evidence" }, undefined, {
			resolveInvocation: resolveJsonStream(payload, "hang"),
			[deadline]: 1000, killGraceMs: 150, onProgress: observed,
		});
		await firstChunk;
		t.mock.timers.tick(1000);
		const result = await run;
		assert.equal(result.timedOut, true);
		assert.equal(result.usage.turns, prior ? 2 : 1, "the final message was actually drained");
		if (prior) assert.match(result.errorMessage ?? "", /last error: preexisting failure/);
		else assert.doesNotMatch(result.errorMessage ?? "", /last error/);
		assert.doesNotMatch(result.errorMessage ?? "", /This operation was aborted/);
	});

	test(`runChildAgent honors ${deadline} beyond the native timer limit`, async () => {
		const result = await runChildAgent({ task: "finish normally" }, undefined, {
			resolveInvocation: resolveFake,
			[deadline]: MAX_TIMER_DELAY_MS + 1,
		});
		assert.equal(result.timedOut, false, result.errorMessage);
		assert.equal(result.ok, true, result.stderr);
		assert.match(result.output, /finish normally/);
	});
}

test(
	"runChildAgent escalates to a force tree-kill when the child ignores SIGTERM",
	{ skip: process.platform === "win32", timeout: 15_000 },
	async (t) => {
		const killed: number[] = [];
		let handlerReady = false;
		// A signal sent before the handler is installed would kill the child without any escalation.
		const ready = JSON.stringify({ type: "turn_start" }) + "\n";
		const r = await runChildAgent({ task: "stubborn" }, t.signal, {
			resolveInvocation: resolveJsonStream(ready, "ignore-sigterm", 300),
			timeoutMs: 120,
			killGraceMs: 120,
			isBlocked: () => !handlerReady,
			onProgress: () => { handlerReady = true; },
			killProcessTree: (pid) => {
				killed.push(pid);
				process.kill(pid, "SIGKILL"); // SIGKILL can't be caught → child actually dies
			},
		});
		assert.equal(killed.length, 1, "escalation fired exactly once via the kill seam");
		assert.equal(r.timedOut, true);
		assert.equal(r.aborted, false);
		assert.equal(r.ok, false);
	},
);

test("runChildAgent fails LOUDLY on an unterminated line over its limit instead of silently dropping it", async () => {
	const r = await runChildAgent({ task: "noise [flood-line]" }, undefined, { resolveInvocation: resolveFake, killGraceMs: 200, maxLineChars: 1024 * 1024 });
	assert.equal(r.ok, false, "a flooded leg never 'succeeds' on truncated output");
	assert.match(r.errorMessage ?? "", /unterminated line over 1048576 characters/, "the cause is named");
});

test("runChildAgent keeps a finished run whose closing agent_end line is larger than any line limit", async () => {
	// pi repeats the whole run on its last line. A run of about a hundred turns passed 1 MiB there
	// and was reported as failed after it had answered.
	const r = await runChildAgent({ task: "long run [big-agent-end]" }, undefined, { resolveInvocation: resolveFake, maxLineChars: 64 * 1024 });
	assert.deepEqual({ ok: r.ok, output: r.output, error: r.errorMessage, turns: r.usage.turns }, { ok: true, output: "the finished report", error: undefined, turns: 1 });
});

test("runChildAgent reads one event as large as an image tool result", async () => {
	const tools: string[] = [];
	const r = await runChildAgent({ task: "plot [big-tool-result]" }, undefined, {
		resolveInvocation: resolveFake,
		onProgress: (progress) => { if (progress.toolEvent) tools.push(`${progress.toolEvent.phase}:${progress.toolEvent.failed === true ? "failed" : "ok"}`); },
	});
	assert.deepEqual({ ok: r.ok, output: r.output, error: r.errorMessage }, { ok: true, output: "the finished report", error: undefined });
	assert.deepEqual(tools, ["start:ok", "end:ok"], "the oversized tool_execution_end was read, not dropped");
	assert.deepEqual([r.usage.input, r.usage.output], [6, 8], "the 2 MiB tool result's own usage is billed");
});

test("runChildAgent stops an agent_end line that never ends at the idle window", async () => {
	const r = await runChildAgent({ task: "noise [flood-agent-end]" }, undefined, { resolveInvocation: resolveFake, killGraceMs: 200, timeoutMs: 700 });
	assert.deepEqual({ ok: r.ok, timedOut: r.timedOut }, { ok: false, timedOut: true }, "skipped bytes are not output, so they do not keep the leg alive");
});

test("runChildAgent scrubs stale broker wiring from the inherited env", async () => {
	// A supervisor whose OWN env carries PI_PERSONA_BUS (left over from a broker session)
	// must not boot a plain child's bridge against a dead endpoint. The adapter re-adds
	// the wiring via opts.env when a broker is actually live.
	process.env.PI_PERSONA_BUS = "stale-endpoint";
	process.env.PI_PERSONA_HANDLE = "stale-handle";
	try {
		const r = await runChildAgent({ task: "check [env]" }, undefined, { resolveInvocation: resolveFake });
		assert.equal(r.ok, true);
		assert.match(r.output, /PI_PERSONA_BUS=unset/, "inherited PI_PERSONA_BUS is scrubbed");
		assert.match(r.output, /PI_PERSONA_HANDLE=unset/, "inherited PI_PERSONA_HANDLE is scrubbed");
		// …but a deliberate opts.env wiring (the live-broker path) still reaches the child.
		const r2 = await runChildAgent({ task: "check [env]" }, undefined, {
			resolveInvocation: resolveFake,
			env: { PI_PERSONA_BUS: "live-endpoint", PI_PERSONA_HANDLE: "h-1" },
		});
		assert.match(r2.output, /PI_PERSONA_BUS=live-endpoint/, "opts.env wiring wins deliberately");
		assert.match(r2.output, /PI_PERSONA_HANDLE=h-1/);
	} finally {
		delete process.env.PI_PERSONA_BUS;
		delete process.env.PI_PERSONA_HANDLE;
	}
});

test("runChildAgent settles even when the tree-kill fails and 'close' never arrives", async () => {
	// A wedged kill (taskkill failure, a process handle that never closes) used to hang the
	// run promise FOREVER — the strategy above it never settled. The last-resort timer
	// settles it as a failure instead. The stubbed tree-kill does nothing, so the stray
	// child is really killed afterwards to keep the test process exitable.
	let strayPid: number | undefined;
	const r = await runChildAgent({ task: "stubborn [ignore-term]" }, undefined, {
		resolveInvocation: resolveFake,
		timeoutMs: 120,
		killGraceMs: 100,
		killProcessTree: (pid) => {
			strayPid = pid;
		},
	});
	try {
		assert.equal(r.ok, false);
		assert.equal(r.timedOut, true, "the idle timeout initiated the kill");
	} finally {
		if (strayPid !== undefined) {
			try {
				process.kill(strayPid, "SIGKILL"); // cleanup only — SIGKILL can't be caught
			} catch {
				/* already gone (POSIX group SIGKILL got it) */
			}
		}
	}
});

test("runChildAgent startup-deadline kills a child that makes NO progress within startupTimeoutMs", async () => {
	// [sleep] emits nothing (a stalled init: e.g. a headless mcp:true leg whose MCP adapter hangs).
	// The idle window is long here, so ONLY the startup deadline can settle it.
	const r = await runChildAgent({ task: "hang [sleep]" }, undefined, {
		resolveInvocation: resolveFake,
		killGraceMs: 200,
		startupTimeoutMs: 150,
		timeoutMs: 5_000, // idle window long → proves the STARTUP deadline (not idle) fired
	});
	assert.equal(r.timedOut, true, "a startup-deadline kill is timeout-class");
	assert.equal(r.aborted, false, "a startup deadline is NOT an abort");
	assert.equal(r.ok, false);
	assert.match(r.errorMessage ?? "", /startup window/);
	// The deadline cannot tell a stalled init from a first provider response slower than the
	// window (a queued or rate-limited provider, a cold local model), and only the assistant's
	// own progress disarms it — so the message must offer both readings and name the knob
	// instead of asserting a leg that may well have started never did.
	assert.match(r.errorMessage ?? "", /provider/, "names the slow-first-response reading too");
	assert.match(r.errorMessage ?? "", /PI_PERSONA_AGENT_STARTUP_MS/, "names the knob that raises or disables it");
});

test("runChildAgent startup-deadline still fires when pi echoes the delivered prompt and then stalls", async () => {
	// The echoed USER prompt is pi-persona's own task coming back — not child progress. If it
	// counted, the deadline would be disarmed at prompt delivery and a first-provider-request
	// hang could only be caught by the far longer idle window.
	const r = await runChildAgent({ task: "stall [echo-then-hang]" }, undefined, {
		resolveInvocation: resolveFake,
		killGraceMs: 200,
		startupTimeoutMs: 150,
		timeoutMs: 5_000, // idle window long → proves the STARTUP deadline (not idle) fired
	});
	assert.equal(r.timedOut, true);
	assert.equal(r.ok, false);
	assert.match(r.errorMessage ?? "", /startup window/);
	assert.equal(r.output, "", "the echoed prompt is never salvaged as the leg's output");
});

test(
	"runChildAgent reports a child killed by an external signal as a failure, not a clean success",
	{ skip: process.platform === "win32" },
	async () => {
		// code=null on a signal death must not become exit 0: none of the engine's own kill
		// flags are set, so a bare `code ?? 0` would hand the supervisor truncated mid-run
		// output as a valid result.
		const r = await runChildAgent({ task: "die [self-signal]" }, undefined, { resolveInvocation: resolveFake });
		assert.equal(r.ok, false, "an externally killed child is not a success");
		assert.notEqual(r.exitCode, 0);
		assert.equal(r.aborted, false, "the engine did not initiate this kill");
		assert.equal(r.timedOut, false);
		assert.match(r.errorMessage ?? "", /SIGKILL/);
	},
);

test("runChildAgent startup-deadline does NOT fire once the child makes progress", async () => {
	// A normal child completes a turn (progress) almost immediately, cancelling the deadline.
	const r = await runChildAgent({ task: "do the thing" }, undefined, {
		resolveInvocation: resolveFake,
		startupTimeoutMs: 2_000,
	});
	assert.equal(r.ok, true);
	assert.equal(r.timedOut, false, "progress cancels the startup deadline");
});

test("runChildAgent caps retained stderr and marks it truncated", async () => {
	const r = await runChildAgent({ task: "loud [spew-stderr]" }, undefined, {
		resolveInvocation: resolveFake,
		maxStderrBytes: 1000,
	});
	assert.equal(r.ok, true, "a normal exit is still a success despite noisy stderr");
	assert.ok(r.stderr.length <= 1000 + 32, "stderr is bounded near the cap");
	assert.match(r.stderr, /\[stderr truncated\]/);
});

test("runChildAgent hard-caps an actively-emitting child the idle window would never catch", async () => {
	// [drip] emits every 150ms, (re)arming the idle clock forever — so a long idle timeoutMs
	// never fires. Only the total-lifetime hard cap can stop a busy-but-non-converging child.
	const r = await runChildAgent({ task: "busy [drip]" }, undefined, {
		resolveInvocation: resolveFake,
		killGraceMs: 200,
		timeoutMs: 5_000, // idle window: long → does NOT fire here
		hardTimeoutMs: 250, // total lifetime cap → fires despite the drip
	});
	assert.equal(r.timedOut, true, "the hard cap is reported as a timeout-class death");
	assert.equal(r.aborted, false, "a hard cap is NOT an external abort");
	assert.equal(r.ok, false);
	assert.match(r.errorMessage ?? "", /hard cap/);
});

test("the timeout is idle-based — a child that keeps emitting is NOT killed (total runtime > the window)", async () => {
	// Process boot is part of the first idle window. Give it room under suite load:
	// [idle-drip] emits immediately after boot, then every 600ms for at least 2400ms.
	// Each gap remains below 2000ms while the observed total must exceed that window.
	const idleWindow = 2_000;
	const started = performance.now();
	const r = await runChildAgent({ task: "busy [idle-drip]" }, undefined, { resolveInvocation: resolveFake, timeoutMs: idleWindow });
	assert.equal(r.timedOut, false, "output (re)arms the idle clock, so an active child survives");
	assert.equal(r.ok, true);
	assert.ok(performance.now() - started > idleWindow, "the active child survives longer than one idle window");
});

test("runChildAgent delivers a HUGE task intact over stdin (beyond any argv length cap)", async () => {
	// Flow phases embed upstream outputs in the task — far beyond Windows' ~32 KiB
	// command-line limit. The stdin path must carry it byte-for-byte.
	const big = `count me [len] ${"x".repeat(200_000)}`;
	const r = await runChildAgent({ task: big }, undefined, { resolveInvocation: resolveFake });
	assert.equal(r.ok, true);
	assert.equal(r.output, `len: ${`Task: ${big}`.length}`, "the child received the full task");
});

test("runChildAgent surfaces a spawn failure (ENOENT) in errorMessage instead of swallowing it", async () => {
	const r = await runChildAgent({ task: "x" }, undefined, {
		resolveInvocation: () => ({ command: "definitely-not-a-real-binary-xyz", args: [] }),
	});
	assert.equal(r.ok, false);
	assert.equal(r.exitCode, 1);
	assert.match(r.errorMessage ?? "", /failed to spawn pi:/);
});

test("runChildAgent aborts a running child via the AbortSignal", async () => {
	const ac = new AbortController();
	const p = runChildAgent({ task: "wait [sleep]" }, ac.signal, { resolveInvocation: resolveFake, killGraceMs: 200 });
	setTimeout(() => ac.abort(), 100);
	const r = await p;
	assert.equal(r.aborted, true);
	assert.equal(r.ok, false);
});

test("runChildAgent closes every still-running tool when the child is killed mid-tool", { timeout: 15_000 }, async (t) => {
	// A killed child never emits the tool_execution_end for whatever it was running, so without a
	// synthetic close the consumer shows that tool "running" forever.
	const payload = [
		{ type: "tool_execution_start", toolCallId: "call-1", toolName: "read", args: { path: "secret" } },
		{ type: "tool_execution_start", toolCallId: "call-2", toolName: "bash", args: { cmd: "build" } },
		{ type: "tool_execution_end", toolCallId: "call-1", toolName: "read", result: { output: "secret" }, isError: false },
	].map((event) => `${JSON.stringify(event)}\n`).join("");
	const snaps: Array<{ toolEvent?: unknown }> = [];
	let sawToolBurst = false;
	const r = await runChildAgent({ task: "hang mid-tool" }, t.signal, {
		// Simulate slow process startup before the tool burst, then hang inside the tool.
		resolveInvocation: resolveJsonStream(payload, "hang", 500),
		killGraceMs: 200,
		timeoutMs: 250,
		// Release the idle watchdog when the last fixture event has reached the engine.
		isBlocked: () => !sawToolBurst,
		onProgress: (snap) => {
			snaps.push(snap);
			if (snap.toolEvent?.phase === "end" && snap.toolEvent.callId === "call-1") sawToolBurst = true;
		},
	});

	assert.equal(r.timedOut, true);
	assert.match(r.errorMessage ?? "", /no output for 250ms \(open tool at timeout: bash\)/);
	assert.doesNotMatch(r.errorMessage ?? "", /read|secret|build/, "closed calls and arguments stay out of the diagnosis");
	assert.deepEqual(snaps.flatMap((snap) => snap.toolEvent ? [snap.toolEvent] : []), [
		{ phase: "start", callId: "call-1", name: "read" },
		{ phase: "start", callId: "call-2", name: "bash" },
		{ phase: "end", callId: "call-1", name: "read", failed: false },
		{ phase: "end", callId: "call-2", name: "bash", failed: true },
	], "the call that really ended keeps its own outcome; only the abandoned one is synthesised as failed");
});

test("runChildAgent does not idle-kill a child the bus reports as blocked on a supervisor reply", { timeout: 3000 }, async () => {
	const ac = new AbortController();
	const started = Date.now();
	setTimeout(() => ac.abort(), 400); // the supervisor "answers" by ending the run well after the idle window
	const r = await runChildAgent({ task: "wait [sleep]" }, ac.signal, {
		resolveInvocation: resolveFake,
		killGraceMs: 100,
		timeoutMs: 100, // would fire at 100ms without the re-arm
		startupTimeoutMs: 100,
		isBlocked: () => true,
	});
	assert.equal(r.timedOut, false, "the idle/startup watchdogs must re-arm while the bus reports a pending ask");
	assert.equal(r.aborted, true, "the run ended by the caller's abort, not a timeout");
	assert.ok(Date.now() - started >= 350, "the child lived past the idle window");
});

test("runChildAgent idle-kills once isBlocked flips back to false", { timeout: 3000 }, async (t) => {
	// Observed-state barrier, NOT a sleep: the release is triggered by the engine's own
	// isBlocked consultation. A fixed release timer races the idle checks under load (the
	// 200ms timer could land after the 200ms check, re-arming it again and again), which is
	// what made the old elapsed < 500ms window flaky. Here the run itself proves the ask was
	// outstanding at a real watchdog check; only then does the test settle the ask.
	let blocked = true;
	const checks: boolean[] = [];
	let sawBlocked: () => void = () => {};
	const blockedObserved = new Promise<void>((res) => { sawBlocked = res; });
	const isBlocked = () => {
		const outstanding = blocked;
		checks.push(outstanding);
		if (outstanding) sawBlocked();
		return outstanding;
	};

	// The test signal also cleans up the child if the barrier or an assertion fails.
	const run = runChildAgent({ task: "wait [sleep]" }, t.signal, {
		resolveInvocation: resolveFake,
		killGraceMs: 100,
		timeoutMs: 100,
		isBlocked,
	});
	// Race the barrier against the run so a child that settles early (or never consults the
	// bus) fails with a real assertion instead of hanging until the test timeout. No dangling
	// timers are left behind: `run` is always awaited below.
	const first = await Promise.race([
		blockedObserved.then(() => "watchdog-saw-blocked" as const),
		run.then(() => "settled-early" as const),
	]);
	assert.equal(first, "watchdog-saw-blocked", "the idle watchdog re-armed because the bus still reported a pending ask");
	assert.equal(blocked, true, "the release happens AFTER that observation, never before it");

	blocked = false; // the supervisor answers the ask; the next idle check must see real silence
	const r = await run;

	assert.equal(r.timedOut, true, "the idle watchdog fires once the bus no longer reports a pending ask");
	assert.equal(r.aborted, false, "the kill came from the idle deadline, not a caller abort");
	assert.ok(checks.length >= 2, `the watchdog consulted the bus more than once, got ${checks.length}`);
	assert.ok(checks.includes(true), "the watchdog consulted the bus while the ask was outstanding");
	assert.equal(checks[checks.length - 1], false, "the killing check saw the ask settled");
});

test("the hard cap fires for a blocked leg regardless of isBlocked", { timeout: 3000 }, async () => {
	const r = await runChildAgent({ task: "wait [sleep]" }, undefined, {
		resolveInvocation: resolveFake, killGraceMs: 100, timeoutMs: 100, isBlocked: () => true, hardTimeoutMs: 250,
	});
	assert.equal(r.timedOut, true);
	assert.match(r.errorMessage ?? "", /250ms hard cap/);
});
