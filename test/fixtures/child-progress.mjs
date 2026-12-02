import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runChildAgent } from "../../src/engine/child.ts";

const [phase, payload] = process.argv.slice(2);
const worker = fileURLToPath(new URL("./child-json-stream.mjs", import.meta.url));
let promptPath;
let plain = 0;
const transitions = [];
let failures = 0;
const result = await runChildAgent({ task: "short worker", systemPrompt: "temporary worker prompt" }, undefined, {
	resolveInvocation(args) {
		promptPath = args[args.indexOf("--append-system-prompt") + 1];
		return { command: process.execPath, args: [worker, "exit", "0", payload] };
	},
	onProgress(snapshot) {
		if (snapshot.toolEvent) transitions.push(snapshot.toolEvent);
		else plain++;
		if ((phase === "tool-end" && snapshot.toolEvent?.phase === "end") ||
			(phase === "stream" && !snapshot.toolEvent && plain === 1) ||
			(phase === "settle" && !snapshot.toolEvent && plain === 2)) {
			failures++;
			throw new Error("progress sink failed");
		}
	},
});
const observed = { result, transitions, plain, failures, promptRemoved: !existsSync(promptPath) };
console.log(JSON.stringify({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: JSON.stringify(observed) }], stopReason: "stop" } }));
