import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { runChildAgent } from "../../src/engine/child.ts";

const cli = join(dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "cli.js");
const provider = fileURLToPath(new URL("../fixtures/worker-chat-provider.mjs", import.meta.url));

// The real Pi CLI, offline, with a scripted model: what `pi --mode json` actually writes, not a fake of it.
// Sixteen reads of a 45 KB file make Pi's closing `agent_end` line (every message of the run) about
// 920 K characters, while the longest line the engine reads stays near 170 K (measured on Pi 1.9.0).
// The limit sits between them: a reader that kept `agent_end` would fail this finished run.
test("the child engine finishes a real Pi run whose closing line is longer than the line limit", { timeout: 60_000 }, async () => {
	const cwd = await mkdtemp(join(tmpdir(), "persona-real-stream-"));
	try {
		const line = "lorem ipsum dolor sit amet ".repeat(3);
		await writeFile(join(cwd, "chat-input.txt"), Array.from({ length: 560 }, () => line).join("\n"));
		await writeFile(join(cwd, "settings.json"), JSON.stringify({ extensions: [provider], retry: { enabled: false }, compaction: { enabled: false } }));
		const result = await runChildAgent({ task: "READ TASK", model: "worker-chat-test/local", tools: ["read"], cwd }, undefined, {
			resolveInvocation: (args) => ({ command: process.execPath, args: [cli, ...args] }),
			env: { PI_CODING_AGENT_DIR: cwd, PI_OFFLINE: "1", WORKER_CHAT_READS: "16" },
			maxLineChars: 360_000,
		});
		assert.equal(result.ok, true, result.errorMessage);
		assert.equal(result.output, "CHAT ANSWER");
		assert.equal(result.usage.turns, 17, "sixteen tool turns and the answer were all read");
		assert.ok(result.usage.output > 0);
	} finally {
		await rm(cwd, { recursive: true, force: true });
	}
});
