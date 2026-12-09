// Fake `pi --mode json -p` for engine plumbing tests — no LLM, deterministic.
// The task arrives over STDIN (like the real engine sends it — argv carries only
// flags); behaviour is keyed off its content:
//   contains "[sleep]" -> hang forever (so the test can abort it)
//   contains "[fail]"  -> emit an error stop reason
//   otherwise          -> emit a normal assistant message_end echoing the task
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const emit = (obj) => process.stdout.write(`${JSON.stringify(obj)}\n`);

let stdinData = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => {
	stdinData += d;
});
process.stdin.on("end", () => run(stdinData || (args[args.length - 1] ?? "")));

function run(task) {
	if (task.includes("[sleep]")) {
		setInterval(() => {}, 1000); // keep the process alive until killed
	} else if (task.includes("[ignore-term]")) {
		process.on("SIGTERM", () => {}); // refuse graceful termination → forces the SIGKILL escalation
		setInterval(() => {}, 1000);
	} else if (task.includes("[echo-then-hang]")) {
		// What REAL pi does at agent-loop start: echo the delivered user prompt as a
		// message_start/message_end pair, then (here) black-hole the first provider request.
		// The startup deadline must still fire — the echo is not the child's own progress.
		emit({ type: "agent_start" });
		emit({ type: "message_start", message: { role: "user", content: [{ type: "text", text: task }] } });
		emit({ type: "message_end", message: { role: "user", content: [{ type: "text", text: task }] } });
		setInterval(() => {}, 1000);
	} else if (task.includes("[self-signal]")) {
		// Stands in for an EXTERNAL death (OOM killer, `kill -9`, shutdown) mid-run: a completed
		// turn, then a signal kill nobody in the engine initiated. POSIX only (Windows has no
		// signal death — TerminateProcess yields a plain non-zero exit code).
		emit({
			type: "message_end",
			message: {
				role: "assistant",
				content: [{ type: "text", text: "half-finished work" }],
				model: "stub/model",
				stopReason: "toolUse",
				usage: { input: 1, output: 1, cost: { total: 0 }, totalTokens: 2 },
			},
		});
		setTimeout(() => process.kill(process.pid, "SIGKILL"), 50);
	} else if (task.includes("[drip]") || task.includes("[idle-drip]")) {
		// Emit immediately after boot, then four events. The longer idle-drip keeps gaps
		// below its caller's idle window but total activity above it, with boot-time slack.
		// Ordinary drip retains its short cadence for startup-deadline and hard-cap tests.
		const intervalMs = task.includes("[idle-drip]") ? 600 : 150;
		emit({ type: "turn_start" });
		let n = 0;
		const iv = setInterval(() => {
			n += 1;
			emit({ type: "turn_start" });
			if (n >= 4) {
				clearInterval(iv);
				emit({
					type: "message_end",
					message: {
						role: "assistant",
						content: [{ type: "text", text: "done" }],
						model: "stub/model",
						stopReason: "end",
						usage: { input: 1, output: 1, cost: { total: 0 }, totalTokens: 2 },
					},
				});
				process.exit(0);
			}
		}, intervalMs);
	} else if (task.includes("[spew-stderr]")) {
		process.stderr.write("E".repeat(500000)); // flood stderr to exercise the retention cap
		emit({
			type: "message_end",
			message: {
				role: "assistant",
				content: [{ type: "text", text: "done" }],
				model: "stub/model",
				stopReason: "end",
				usage: { input: 1, output: 1, cost: { total: 0 }, totalTokens: 2 },
			},
		});
		process.exit(0);
	} else if (task.includes("[provider-fail]")) {
		// A pre-stream provider death: the request is rejected and pi exits non-zero BEFORE
		// emitting a single assistant event — the evidence lives only in stderr.
		process.stderr.write("Error: 429 rate limit exceeded (provider)\n");
		process.exit(1);
	} else if (task.includes("[big-agent-end]") || task.includes("[big-tool-result]")) {
		// What real pi emits for a long run: the last two lines repeat every message of the turn and
		// of the run, so `agent_end` grows with the run (3 MiB here). [big-tool-result] adds one tool
		// result of 2 MiB first, the size of an image `read` returns.
		const pad = (chars) => "A".repeat(chars);
		const answer = {
			role: "assistant",
			content: [{ type: "text", text: "the finished report" }],
			model: "stub/model",
			stopReason: "end",
			usage: { input: 1, output: 1, cost: { total: 0 }, totalTokens: 2 },
		};
		if (task.includes("[big-tool-result]")) {
			const result = { role: "toolResult", toolCallId: "call-1", toolName: "read", content: [{ type: "image", data: pad(2 * 1024 * 1024) }], isError: false, usage: { input: 5, output: 7 } };
			emit({ type: "tool_execution_start", toolCallId: "call-1", toolName: "read", args: { path: "plot.png" } });
			emit({ type: "tool_execution_end", toolCallId: "call-1", toolName: "read", result, isError: false });
			emit({ type: "message_end", message: result });
		}
		emit({ type: "message_end", message: answer });
		emit({ type: "turn_end", message: answer, toolResults: [] });
		process.stdout.write(`${JSON.stringify({ type: "agent_end", messages: [{ role: "toolResult", content: [{ type: "text", text: pad(3 * 1024 * 1024) }] }, answer] })}\n`, () => process.exit(0));
	} else if (task.includes("[flood-agent-end]")) {
		// A line that opens like `agent_end` and never ends. The engine skips such a line instead of
		// buffering it, so only its idle window can stop this child.
		process.stdout.write('{"type":"agent_end","messages":["');
		setInterval(() => process.stdout.write("x".repeat(64 * 1024)), 20);
	} else if (task.includes("[flood-line]")) {
		// One unterminated line over the 1 Mi-character limit its test sets — stream noise. The engine
		// must kill the child and fail LOUDLY, never drop the line and "succeed".
		// Drain BEFORE exit: process.exit() after a huge stdout.write drops the kernel
		// buffer on Linux (pipe ~64 KiB), so the parent never sees a >1 MiB remainder
		// and the flood "succeeds" on truncated output — the exact bug this fixture exists to catch.
		process.stdout.write("x".repeat(2 * 1024 * 1024), () => {
			process.exit(0);
		});
	} else if (task.includes("[fail]")) {
		emit({
			type: "message_end",
			message: {
				role: "assistant",
				content: [],
				stopReason: "error",
				errorMessage: "stub failure",
				usage: { input: 1, output: 0, cost: { total: 0 }, totalTokens: 1 },
			},
		});
		process.exit(0);
	} else if (task.includes("[env]")) {
		emit({
			type: "message_end",
			message: {
				role: "assistant",
				content: [{ type: "text", text: `PI_PERSONA_DISABLE=${process.env.PI_PERSONA_DISABLE ?? "unset"} PI_PERSONA_CHILD=${process.env.PI_PERSONA_CHILD ?? "unset"} PI_PERSONA_LEG=${process.env.PI_PERSONA_LEG ?? "unset"} PI_PERSONA_BUS=${process.env.PI_PERSONA_BUS ?? "unset"} PI_PERSONA_BUS_TOKEN=${process.env.PI_PERSONA_BUS_TOKEN ?? "unset"} PI_PERSONA_HANDLE=${process.env.PI_PERSONA_HANDLE ?? "unset"} PI_PERSONA_PEERS=${process.env.PI_PERSONA_PEERS ?? "unset"} PI_PERSONA_ALLOW_BLOCKING=${process.env.PI_PERSONA_ALLOW_BLOCKING ?? "unset"}` }],
				model: "stub/model",
				stopReason: "end",
				usage: { input: 1, output: 1, cost: { total: 0 }, totalTokens: 2 },
			},
		});
		process.exit(0);
	} else if (task.includes("[sysprompt]")) {
		// Echo the system prompt the engine composed for this leg — it arrives as the file
		// named by `--append-system-prompt`, which is deleted as soon as the child exits.
		const at = args.indexOf("--append-system-prompt");
		const text = at >= 0 ? readFileSync(args[at + 1], "utf8") : "(no system prompt)";
		emit({
			type: "message_end",
			message: {
				role: "assistant",
				content: [{ type: "text", text: `sysprompt: ${text}` }],
				model: "stub/model",
				stopReason: "end",
				usage: { input: 1, output: 1, cost: { total: 0 }, totalTokens: 2 },
			},
		});
		process.exit(0);
	} else if (task.includes("[args]")) {
		emit({
			type: "message_end",
			message: {
				role: "assistant",
				content: [{ type: "text", text: `args: ${args.join(" ")}` }],
				model: "stub/model",
				stopReason: "end",
				usage: { input: 1, output: 1, cost: { total: 0 }, totalTokens: 2 },
			},
		});
		process.exit(0);
	} else if (task.includes("[len]")) {
		// Echo the received task's LENGTH — proves a huge task survives the stdin path intact.
		emit({
			type: "message_end",
			message: {
				role: "assistant",
				content: [{ type: "text", text: `len: ${task.length}` }],
				model: "stub/model",
				stopReason: "end",
				usage: { input: 1, output: 1, cost: { total: 0 }, totalTokens: 2 },
			},
		});
		process.exit(0);
	} else if (task.includes("[json]")) {
		emit({
			type: "message_end",
			message: {
				role: "assistant",
				content: [{ type: "text", text: JSON.stringify({ result: "done", confidence: 0.9, stance: "approve" }) }],
				model: "stub/model",
				stopReason: "end",
				usage: { input: 5, output: 3, cost: { total: 0.001 }, totalTokens: 20 },
			},
		});
		process.exit(0);
	} else {
		emit({ type: "turn_start" });
		emit({
			type: "message_end",
			message: {
				role: "assistant",
				content: [{ type: "text", text: `echo: ${task}` }],
				model: "stub/model",
				stopReason: "end",
				usage: { input: 5, output: 3, cacheRead: 0, cacheWrite: 0, cost: { total: 0.002 }, totalTokens: 42 },
			},
		});
		process.exit(0);
	}
}
