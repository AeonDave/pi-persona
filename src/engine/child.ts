/**
 * ChildProcessEngine — runs a sub-agent as a separate `pi --mode json -p`
 * process (the correctness baseline; guardrails I1). Cross-OS via the same
 * binary-resolution recipe Pi's reference subagent uses. The JSON stream is
 * folded by the pure `stream.ts` helpers; this file is only process plumbing.
 */

import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { ThinkingLevel } from "../core/types.ts";
import { isPositiveFiniteMs } from "../core/config.ts";
import { applyEvent, type ChildUsage, createLineReader, createStreamState, type ProgressSnapshot, snapshot } from "./stream.ts";
import { armWatchdogTimeout } from "./watchdog-timeout.ts";
import { deadlineDiagnostic, type WatchdogDeadline } from "./deadline-diagnostic.ts";
import { safeChildStderr } from "./model-registry-diagnostic.ts";
import { parsePiCliArgs } from "../extension/pi-cli-args.ts";
import type { WorkerSession } from "./worker-session.ts";

export interface ChildRunSpec {
	task: string;
	/** Opt into the child's native MCP connection, subject to the host's --no-mcp flag. */
	mcp?: boolean;
	/** Private session-local extension entry, when selected skill preload is requested. */
	extensionPath?: string;
	/** Private contract guard loaded after the selected-skills extension. */
	sessionExtensionPath?: string;
	model?: string;
	thinking?: ThinkingLevel;
	tools?: string[];
	excludeTools?: string[];
	systemPrompt?: string;
	cwd?: string;
	session?: WorkerSession;
}

export interface ChildRunResult {
	ok: boolean;
	output: string;
	usage: ChildUsage;
	exitCode: number;
	stderr: string;
	/** Pi reported a file-level models.json error before stderr redaction. */
	modelConfigUnavailable?: true;
	/** True only when an external AbortSignal cancelled the run. */
	aborted: boolean;
	/** True when the idle watchdog OR the hard wall-clock cap fired. Disjoint from `aborted`. */
	timedOut: boolean;
	/** Process closed, or spawn failed before it had a pid. False after forced early settlement. */
	quiescent: boolean;
	model?: string;
	thinkingEffective?: ThinkingLevel;
	stopReason?: string;
	errorMessage?: string;
}

export interface ChildEngineOptions {
	/** Override how the `pi` invocation is resolved (used in tests). */
	resolveInvocation?: (args: string[]) => { command: string; args: string[] };
	/** Grace period before escalating SIGTERM → force tree-kill on abort/timeout. */
	killGraceMs?: number;
	/** Live progress callback (for async peek / supervision). */
	onProgress?: (snapshot: ProgressSnapshot) => void;
	/** IDLE window (ms): a child that emits NOTHING for this long is killed (SIGTERM→tree-kill).
	 *  Any output re-arms it, so a long-but-active child survives. 0/absent = no idle watchdog. */
	timeoutMs?: number;
	/** HARD wall-clock cap (ms): a definite lifetime ceiling, armed ONCE and never re-armed by
	 *  output — so it kills a busy-but-non-converging child (a loop that keeps emitting) that the
	 *  idle window above never catches. 0/absent = no cap. */
	hardTimeoutMs?: number;
	/** STARTUP deadline (ms): a child that never makes PROGRESS (no completed turn, no tokens,
	 *  no streamed output) within this window is killed as a stalled start — the "never started"
	 *  case the idle window is too generous for (a headless `mcp: true` leg whose MCP adapter hangs
	 *  in init emits only the session header, then nothing). The FIRST progress cancels it
	 *  permanently, so a slow-but-streaming turn is never touched. 0/absent = no startup deadline.
	 *
	 *  CHOOSE THE VALUE FOR THE WHOLE COLD START, not for init alone. Only the CHILD'S OWN
	 *  assistant output counts as progress — pi's echo of the delivered prompt is filtered out
	 *  (stream.ts), and header/turn_start noise never counted — so the window has to cover
	 *  process spawn + pi init + MCP init + the FIRST provider response. A queued or
	 *  rate-limited provider, a cold serverless endpoint or a local model doing a long prompt
	 *  eval can spend minutes there, and this deadline kills such a leg outright (failureKind
	 *  "timeout"); the idle watchdog would not, because it is re-armed by any stdout at all. */
	startupTimeoutMs?: number;
	/** The child may legitimately go silent while BLOCKED on a supervisor reply (`contact_supervisor`
	 *  decision/interview over the broker, up to the bus ask cap). The idle watchdog and the startup
	 *  deadline stay armed regardless — silence is ambiguous on its own — but when either FIRES, this
	 *  is consulted first: true means the bus confirms a live pending ask from this child, so the
	 *  watchdog re-arms instead of killing; false means the silence is real. Absent ⇒ never blocked,
	 *  i.e. today's behavior. The hard cap (`hardTimeoutMs`) still applies unconditionally either way. */
	isBlocked?: () => boolean;
	/** Override the cross-OS force tree-kill (used in tests). Defaults to
	 *  {@link killProcessTree}. */
	killProcessTree?: (pid: number) => void;
	/** Cap on retained stderr bytes (default 256 KiB) — a verbose child must not
	 *  inflate supervisor memory without bound. */
	maxStderrBytes?: number;
	/** Cap on one unterminated stdout line, in characters (default 32 Mi): room for any single event pi emits, a
	 *  tool result carrying several 4.5 MiB images included. A longer line is a flood, not an event.
	 *  Events the engine does not read, `agent_end` with its copy of the whole run among them, are
	 *  dropped as they arrive and never count. */
	maxLineChars?: number;
	/** Extra env vars merged into the child's environment on top of the defaults
	 *  (e.g. the broker wiring `PI_PERSONA_BUS`/`PI_PERSONA_HANDLE` — adapter.ts's job,
	 *  this file only plumbs them through). Absent ⇒ env is exactly today's. */
	env?: Record<string, string>;
}

/** Resolve how to re-invoke `pi` on any OS (script vs generic runtime vs PATH). */
export function getPiInvocation(args: string[]): { command: string; args: string[] } {
	const currentScript = process.argv[1];
	const isBunVirtual = currentScript?.startsWith("/$bunfs/root/") ?? false;
	if (currentScript && !isBunVirtual && fs.existsSync(currentScript)) {
		return { command: process.execPath, args: [currentScript, ...args] };
	}
	const execName = path.basename(process.execPath).toLowerCase();
	if (!/^(node|bun)(\.exe)?$/.test(execName)) return { command: process.execPath, args };
	return { command: "pi", args };
}

/**
 * Force-kill a process *and its children*, cross-OS. Mirrors Pi's
 * `killProcessTree` helper (taskkill /F /T on Windows; SIGKILL to the process
 * group, falling back to the lone pid, on POSIX).
 *
 * This is the escalation used when a child ignores SIGTERM. `proc.kill("SIGKILL")`
 * alone is unreliable: `proc.killed` only records that a signal was *sent* (so a
 * `!proc.killed` guard no-ops once SIGTERM was delivered), and a single-pid kill
 * never reaches grandchildren (e.g. a `pi` child's own tool subprocesses).
 */
export function killProcessTree(pid: number): void {
	if (process.platform === "win32") {
		try {
			const tk = spawn("taskkill", ["/F", "/T", "/PID", String(pid)], { stdio: "ignore", detached: true, windowsHide: true });
			// An async spawn 'error' (e.g. taskkill missing, EACCES across a session boundary) is
			// emitted on the ChildProcess — with no listener Node re-throws it as an UNCAUGHT
			// exception that crashes the host. The try/catch only covers a synchronous throw.
			tk.on("error", () => {});
			tk.unref();
		} catch {
			/* ignore — best effort */
		}
		return;
	}
	try {
		// Negative pid targets the whole process group (the child is spawned
		// `detached`, so it is its own group leader).
		process.kill(-pid, "SIGKILL");
	} catch {
		try {
			process.kill(pid, "SIGKILL");
		} catch {
			/* already dead */
		}
	}
}

const ownedTrees = new Map<number, NodeJS.Signals>();

/** An exit listener can only do synchronous work. On Windows, wait for taskkill: once this process is gone the
 * system ends its children, and their own descendants can no longer be found. */
function endOwnedTrees(): void {
	if (process.platform !== "win32") {
		for (const [pid, signal] of ownedTrees) try { process.kill(-pid, signal); } catch { /* already gone */ }
		return;
	}
	const pids = [...ownedTrees.keys()].flatMap((pid) => ["/PID", String(pid)]);
	spawnSync("taskkill", ["/F", "/T", ...pids], { stdio: "ignore", timeout: 2000, windowsHide: true });
}

/** End this process tree with Pi, even when an uncaught exception skips `session_shutdown`. On POSIX a Pi worker
 * needs SIGTERM: its shell runs in a process group of its own, which only the worker can end. */
export function endTreeWithPi(proc: ChildProcess, signal: NodeJS.Signals = "SIGKILL"): void {
	const { pid } = proc;
	if (pid === undefined) return;
	if (ownedTrees.size === 0) process.once("exit", endOwnedTrees);
	ownedTrees.set(pid, signal);
	proc.once("exit", () => {
		ownedTrees.delete(pid);
		if (ownedTrees.size === 0) process.off("exit", endOwnedTrees);
	});
}

/** Followed by the supervisor's PID, so maintenance removes only what a dead one left behind. */
export const CHILD_PROMPT_PREFIX = "pi-persona-prompt-";

async function writeTempPrompt(content: string): Promise<{ path: string; cleanup: () => void }> {
	const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), `${CHILD_PROMPT_PREFIX}${process.pid}-`));
	const file = path.join(dir, "prompt.md");
	const cleanup = () => {
		try {
			fs.rmSync(dir, { recursive: true, force: true });
		} catch {
			/* ignore */
		}
	};
	try {
		await fs.promises.writeFile(file, content, { encoding: "utf-8", mode: 0o600 });
	} catch (err) {
		// Don't leak the just-created temp dir if the write fails before we can
		// hand the caller a cleanup handle.
		cleanup();
		throw err;
	}
	return { path: file, cleanup };
}

export async function runChildAgent(
	spec: ChildRunSpec,
	signal?: AbortSignal,
	opts: ChildEngineOptions = {},
): Promise<ChildRunResult> {
	const resolveInvocation = opts.resolveInvocation ?? getPiInvocation;
	const killGraceMs = opts.killGraceMs ?? 5000;
	const forceKillTree = opts.killProcessTree ?? killProcessTree;
	const maxStderrBytes = opts.maxStderrBytes ?? 256 * 1024;
	const maxLineChars = opts.maxLineChars ?? 32 * 1024 * 1024;

	const args: string[] = ["--mode", "json", "-p"];
	const host = parsePiCliArgs(process.argv);
	if (host.noContextFiles) args.push("--no-context-files");
	if (!spec.mcp || host.noMcp) args.push("--no-mcp");
	if (spec.session) args.push("--session", spec.session.file);
	else args.push("--no-session");
	if (spec.extensionPath) args.push("--extension", spec.extensionPath);
	if (spec.sessionExtensionPath) args.push("--extension", spec.sessionExtensionPath);
	if (spec.model) args.push("--model", spec.model);
	if (spec.thinking !== undefined) args.push("--thinking", spec.thinking);
	if (spec.tools !== undefined) {
		if (spec.tools.length > 0) args.push("--tools", spec.tools.join(","));
		else args.push("--no-tools");
	}
	if (spec.excludeTools && spec.excludeTools.length > 0) args.push("--exclude-tools", spec.excludeTools.join(","));

	let prompt: { path: string; cleanup: () => void } | undefined;
	if (spec.systemPrompt?.trim()) {
		prompt = await writeTempPrompt(spec.systemPrompt);
		args.push("--append-system-prompt", prompt.path);
	}
	// The task goes over STDIN, not argv: `pi -p` prepends piped stdin to the initial
	// message, and a long task (a brief carrying earlier results) easily exceeds Windows'
	// ~32 KiB command-line cap — as argv it would fail to spawn.
	const taskInput = `Task: ${spec.task}`;

	const state = createStreamState();
	let stderr = "";
	let stderrTruncated = false;
	let aborted = false;
	let timeoutError: string | undefined;
	let killSignal: NodeJS.Signals | undefined; // the signal that ended the child, if any (POSIX)
	let progressed = false; // set once the child produces its FIRST real progress (turn/tokens/output)
	let spawnError: Error | undefined;
	let oversizedLine = false; // an unterminated line over maxLineChars — loud failure, never a silent drop
	let diedWithoutStatus = false; // 'close' with null code AND null signal — never a clean exit
	let quiescent = false;

	try {
		const exitCode = await new Promise<number>((resolveP) => {
			// Prompt preparation may have yielded since admission. A stop before launch
			// leaves the transcript quiescent and must never start a child or send its task.
			if (signal?.aborted) {
				aborted = true;
				quiescent = true;
				resolveP(1);
				return;
			}
			const inv = resolveInvocation(args);
			// A stale broker wiring in the SUPERVISOR's own environment must not leak into a
			// plain child: PI_PERSONA_BUS would boot the child's bridge against a dead (or
			// foreign) endpoint, and a stale bus token was minted for another spawn. The adapter
			// re-adds these deliberately via opts.env when a broker is actually live for THIS run.
			const inherited = { ...process.env };
			delete inherited.PI_PERSONA_BUS;
			delete inherited.PI_PERSONA_HANDLE;
			delete inherited.PI_PERSONA_BUS_TOKEN;
			delete inherited.PI_PERSONA_PEERS;
			delete inherited.PI_PERSONA_ALLOW_BLOCKING;
			delete inherited.PI_PERSONA_BUS_TOOLS;
			delete inherited.PI_PERSONA_MEMORY_PERSONA;
			delete inherited.PI_PERSONA_CODE_OUTLINE;
			delete inherited.PI_PERSONA_SELECTED_SKILLS;
			delete inherited.PI_PERSONA_SESSION_CONTRACT;
			try { spec.session?.setExternalWriter?.("launching"); }
			catch (error) {
				spawnError = error instanceof Error ? error : new Error(String(error));
				quiescent = true;
				resolveP(1);
				return;
			}
			const proc = spawn(inv.command, inv.args, {
				cwd: spec.cwd ?? process.cwd(),
				shell: false,
				stdio: ["pipe", "pipe", "pipe"],
				// POSIX: give the child its own process group so an escalated
				// force-kill reaches its grandchildren too.
				detached: process.platform !== "win32",
				// CRITICAL: disable pi-persona inside the child so it is a pure executor
				// (no persona restore, no input-hook orchestration, no `delegate` tool).
				// Without this, a globally-installed pi-persona makes every child a
				// supervisor that re-spawns → exponential fork bomb.
				// PI_PERSONA_CHILD marks the child process; PI_PERSONA_LEG is the dedicated
				// "delegated worker leg" marker a companion extension reads to tell a real leg from
				// a user-set PI_PERSONA_DISABLE kill switch (see inproc.ts pushDisableGuard).
				env: { ...inherited, PI_PERSONA_DISABLE: "1", PI_PERSONA_CHILD: "1", PI_PERSONA_LEG: "1", ...opts.env },
			});
			endTreeWithPi(proc, "SIGTERM");
			if (proc.pid !== undefined) {
				try { spec.session?.setExternalWriter?.(proc.pid); }
				catch { /* the durable launching state still excludes an uncertain writer */ }
			}

			let settled = false;
			let exited = false; // real liveness: set on 'close' (NOT proc.killed, which is "signal sent")
			let killing = false;
			const reader = createLineReader(maxLineChars);
			let disarmIdle: (() => void) | undefined;
			let disarmHard: (() => void) | undefined;
			let disarmStartup: (() => void) | undefined;
			let graceTimer: ReturnType<typeof setTimeout> | undefined;
			let lastResortTimer: ReturnType<typeof setTimeout> | undefined;

			// Calls whose start crossed the progress seam but whose end has not. The tool NAME is kept
			// beside the id because a synthetic close in finish() has to carry it.
			const openToolCalls = new Map<string, string>();
			const emitProgress = (progress: ProgressSnapshot): void => {
				try { opts.onProgress?.(progress); }
				catch { /* observation must not interrupt stream parsing, watchdogs or settlement */ }
			};

			const onLine = (line: string) => {
				if (!line.trim()) return;
				try {
					const toolEvent = applyEvent(state, JSON.parse(line));
					// Ordinary stream progress stays coalesced to one snapshot per stdout chunk below.
					// Tool lifecycle transitions are the exception: several can share one chunk and each
					// authoritative transition must cross the progress seam exactly once.
					if (toolEvent) {
						if (toolEvent.phase === "start") openToolCalls.set(toolEvent.callId, toolEvent.name);
						else openToolCalls.delete(toolEvent.callId);
						emitProgress(snapshot(state, toolEvent));
					}
				} catch {
					/* ignore non-JSON noise */
				}
			};

			// Graceful SIGTERM, then escalate to a force tree-kill if the child has
			// not actually exited after the grace window. Idempotent and timer-safe.
			const kill = () => {
				if (killing) return;
				killing = true;
				disarmIdle?.();
				disarmHard?.();
				disarmStartup?.();
				const pid = proc.pid;
				// POSIX: the child is a process-GROUP leader (detached above), so signal the
				// whole group — its own tool subprocesses (grandchildren) must die with it,
				// not survive as orphans holding the workspace.
				const signalGroup = (sig: NodeJS.Signals): boolean => {
					if (process.platform === "win32" || pid === undefined) return false;
					try {
						process.kill(-pid, sig);
						return true;
					} catch {
						return false; // the group is already gone
					}
				};
				// Last resort: if NEITHER 'close' nor 'error' ever arrives after a kill (a
				// wedged process handle, a failed tree-kill), settle the run anyway — an
				// unsettled promise here hangs the whole strategy.
				lastResortTimer = setTimeout(() => {
					if (!settled) finish(1);
				}, killGraceMs + 5000);
				lastResortTimer.unref?.();
				// On Windows, proc.kill("SIGTERM") maps to TerminateProcess: it kills ONLY the root
				// and fires `close` synchronously, which clears the grace timer before it can run —
				// so the tree-kill never fires and the child's own tool subprocesses are orphaned.
				// Go straight to the force tree-kill (taskkill /F /T) there.
				if (process.platform === "win32") {
					if (pid !== undefined) forceKillTree(pid);
					return;
				}
				if (!signalGroup("SIGTERM")) {
					try {
						proc.kill("SIGTERM");
					} catch {
						/* ignore */
					}
				}
				graceTimer = setTimeout(() => {
					if (!exited && pid !== undefined) {
						forceKillTree(pid);
						signalGroup("SIGKILL"); // belt-and-braces for grandchildren the tree-kill missed
					}
				}, killGraceMs);
				graceTimer.unref?.();
			};

			const onAbort = () => {
				aborted = true;
				kill();
			};

			// Resolve exactly once; flush the trailing partial line + a final
			// progress tick, and detach the abort listener so a shared/long-lived
			// AbortSignal doesn't accumulate dead `kill` closures.
			const finish = (code: number) => {
				if (settled) return;
				settled = true;
				disarmIdle?.();
				disarmHard?.();
				disarmStartup?.();
				if (graceTimer) clearTimeout(graceTimer);
				if (lastResortTimer) clearTimeout(lastResortTimer);
				if (signal) signal.removeEventListener("abort", onAbort);
				// What the child left unterminated is its last line. A flood is not among it: the reader
				// dropped that when it passed the limit.
				onLine(reader.end());
				// A killed child (UI stop, idle/hard/startup deadline) never emits the
				// tool_execution_end for whatever it was running, so close each abandoned call here —
				// exactly once, mirroring what applyEvent would have produced. Without it the consumer
				// shows that tool "running" forever and its telemetry record is pinned by the replay
				// seed. A child that ended normally has nothing open, so nothing is double-closed.
				for (const [callId, name] of openToolCalls) {
					state.chat.observe({ type: "tool_execution_end", toolCallId: callId, toolName: name, isError: true });
					emitProgress(snapshot(state, { phase: "end", callId, name, failed: true }));
				}
				openToolCalls.clear();
				// The process is gone, so no further event can complete a call that never started.
				state.chat.settle();
				emitProgress(snapshot(state));
				resolveP(code);
			};

			// Idle timeout: a child that emits NOTHING for `timeoutMs` is treated as hung
			// and killed — but any output (re)arms the timer, so a long-but-*active* agent
			// (streaming turn/tool events) keeps running.
			// Hard wall-clock cap: armed ONCE, never re-armed by output — a definite lifetime ceiling
			// that kills a busy-but-non-converging child the idle window above never catches.
			const expire = (kind: WatchdogDeadline, ms: number) => {
				timeoutError = deadlineDiagnostic(kind, ms, "child", openToolCalls, state.errorMessage);
				kill();
			};
			const armHardCap = () => {
				const capMs = opts.hardTimeoutMs;
				if (!isPositiveFiniteMs(capMs) || settled || killing) return;
				disarmHard = armWatchdogTimeout(() => expire("hard", capMs), capMs);
			};
			const armTimeout = () => {
				const ms = opts.timeoutMs;
				if (!isPositiveFiniteMs(ms) || settled || killing) return;
				disarmIdle?.();
				disarmIdle = armWatchdogTimeout(() => {
					// The bus, not this local flag, is the source of truth for "still blocked": a
					// child mid-ask legitimately emits nothing, and only the supervisor's bus knows
					// whether that ask is still outstanding right now.
					if (opts.isBlocked?.()) {
						armTimeout();
						return;
					}
					expire("idle", ms);
				}, ms);
			};
			// Startup deadline: armed ONCE at spawn, cancelled the instant the child makes real
			// progress. Fires for a child that has produced no assistant output at all (no completed
			// turn / tokens / streamed text) — the header line + bare turn_start noise do NOT count,
			// so a stalled init is caught while a slow-but-streaming turn survives. It cannot see
			// the difference between a hung init and a first provider response that simply hasn't
			// arrived, so the window has to be sized for the slowest acceptable cold start.
			const armStartup = () => {
				const ms = opts.startupTimeoutMs;
				if (!isPositiveFiniteMs(ms) || settled || killing) return;
				disarmStartup = armWatchdogTimeout(() => {
					if (progressed) return;
					if (opts.isBlocked?.()) {
						armStartup();
						return;
					}
					expire("startup", ms);
				}, ms);
			};
			const noteProgress = () => {
				if (progressed) return;
				const s = snapshot(state);
				if (s.turns > 0 || s.tokens > 0 || s.output.length > 0) {
					progressed = true;
					disarmStartup?.();
				}
			};

			// Deliver the task and close stdin (pi waits for EOF before starting). A child
			// that dies before reading (spawn failure, early exit) emits an async 'error'
			// (EPIPE) on stdin — tolerate it, the exit path reports the real cause.
			proc.stdin?.on("error", () => {});
			proc.stdin?.end(taskInput);

			proc.stdout?.setEncoding("utf8");
			proc.stdout?.on("data", (d: string) => {
				if (oversizedLine) return; // already failing loudly — stop processing the flood
				const fed = reader.feed(d);
				// Completed events precede any oversized trailing line. Keep their usage and
				// tool transitions even when this same read forces the run to stop.
				for (const line of fed.lines) onLine(line);
				// An unterminated line over maxLineChars is stream noise (or a stuck flood),
				// never a leg's real output. Dropping it silently would let a flooded leg
				// "succeed" on truncated output — kill the child and fail LOUDLY instead.
				if (fed.overflow) {
					oversizedLine = true;
					kill();
					return;
				}
				// Inside a line the engine does not read, nothing was read. That is not output, so the
				// idle window keeps running and stops a line of that kind that never ends.
				if (fed.skipped) return;
				noteProgress(); // first real progress cancels the startup deadline
				emitProgress(snapshot(state));
				armTimeout(); // output → reset the idle clock
			});
			// A stream 'error' (e.g. EPIPE on a dying child) on an emitter with no
			// listener is rethrown as an uncaught exception — tolerate it.
			proc.stdout?.on("error", () => {});

			proc.stderr?.on("data", (d: Buffer) => {
				if (stderr.length >= maxStderrBytes) return;
				const chunk = d.toString();
				const room = maxStderrBytes - stderr.length;
				if (chunk.length > room) {
					stderr += chunk.slice(0, room);
					if (!stderrTruncated) {
						stderr += "\n…[stderr truncated]";
						stderrTruncated = true;
					}
				} else {
					stderr += chunk;
				}
			});
			proc.stderr?.on("error", () => {});

			proc.on("close", (code, sig) => {
				exited = true;
				quiescent = true;
				// POSIX signal death closes with code=null. Mapping that to 0 would report a
				// child killed by something OUTSIDE this engine (OOM killer, `kill -9`, shutdown)
				// as a clean success carrying its truncated mid-run output — none of the
				// abort/timeout flags are set for those, so nothing else would catch it.
				// A null code WITHOUT a signal is just as abnormal (a wedged spawn): never 0.
				if (sig) killSignal = sig;
				if (code === null && !sig) diedWithoutStatus = true;
				finish(code ?? 1);
			});
			// A spawn failure (e.g. ENOENT: `pi` not on PATH) must not be silently
			// folded into a bare exit code — capture it so it surfaces in errorMessage.
			proc.on("error", (err: Error) => {
				spawnError = err;
				if (proc.pid === undefined) quiescent = true;
				finish(1);
			});

			armTimeout(); // start the idle clock (reset on every chunk of output)
			armHardCap(); // start the lifetime ceiling (never reset)
			armStartup(); // start the first-progress deadline (cancelled by the first real progress)
			if (signal) {
				if (signal.aborted) onAbort();
				else signal.addEventListener("abort", onAbort, { once: true });
			}
		});

		const ok =
			!aborted &&
			timeoutError === undefined &&
			!oversizedLine &&
			!diedWithoutStatus &&
			exitCode === 0 &&
			state.stopReason !== "error" &&
			state.stopReason !== "aborted";
		const result: ChildRunResult = {
			ok,
			output: state.output,
			usage: state.usage,
			exitCode,
			...safeChildStderr(stderr),
			aborted,
			quiescent,
			// A hard-cap OR startup-deadline kill is a timeout-class death (never a provider reroute) —
			// surface it via the same flag the idle timeout uses; the errorMessage below says WHICH fired.
			timedOut: timeoutError !== undefined,
		};
		if (state.model !== undefined) result.model = state.model;
		if (state.thinkingEffective !== undefined) result.thinkingEffective = state.thinkingEffective;
		if (state.stopReason !== undefined) result.stopReason = state.stopReason;
		// errorMessage precedence: a timeout/abort is the *cause of death*, so label
		// it explicitly and fold in any stream-level error rather than letting the
		// stream message hide why the child actually stopped.
		const streamErr = state.errorMessage;
		if (timeoutError !== undefined) {
			result.errorMessage = timeoutError;
		} else if (aborted) {
			result.errorMessage = `agent aborted${streamErr ? ` (last error: ${streamErr})` : ""}`;
		} else if (oversizedLine) {
			result.errorMessage = `agent emitted an unterminated line over ${maxLineChars} characters — killed as stream noise (a flooded leg fails loudly; it never "succeeds" on truncated output)`;
		} else if (diedWithoutStatus) {
			result.errorMessage = `agent process closed without an exit code or signal${streamErr ? ` (last error: ${streamErr})` : ""}`;
		} else if (spawnError) {
			result.errorMessage = `failed to spawn pi: ${spawnError.message}`;
		} else if (killSignal) {
			// Reached only for a kill this engine did NOT initiate — the branches above own
			// every engine-initiated one and say which deadline fired.
			result.errorMessage = `agent process was killed by ${killSignal}${streamErr ? ` (last error: ${streamErr})` : ""}`;
		} else if (streamErr !== undefined) {
			result.errorMessage = streamErr;
		}
		return result;
	} finally {
		prompt?.cleanup();
	}
}
