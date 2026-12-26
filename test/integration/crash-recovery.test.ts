/**
 * The real Pi CLI, offline, ended without `session_shutdown` while a worker and a script are busy: once by
 * an uncaught exception, once by a kill it cannot see. Nothing of the old run may go on, and the next start
 * must close the old telemetry and tell the model what is gone.
 */
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = join(dirname(fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"))), "cli.js");
const provider = fileURLToPath(new URL("../fixtures/crash-provider.mjs", import.meta.url));
const extension = fileURLToPath(new URL("../../src/extension.ts", import.meta.url));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until<T>(what: string, probe: () => Promise<T | undefined | false>, ms = 40_000): Promise<T> {
	for (const deadline = Date.now() + ms; Date.now() < deadline; await sleep(100)) {
		// A line may still be half written.
		const value = await probe().catch((error: unknown) => { if (error instanceof SyntaxError) return undefined; throw error; });
		if (value) return value;
	}
	throw new Error(`timed out: ${what}`);
}

async function filesUnder(dir: string): Promise<string[]> {
	const names = await readdir(dir, { recursive: true }).catch(() => []);
	return names.filter((name) => name.endsWith(".jsonl")).map((name) => join(dir, name));
}

for (const crash of ["uncaught exception", "kill"] as const) {
	test(`after a crash (${crash}) the old run is over and the next start says so`, { timeout: 150_000 }, async () => {
		const root = await mkdtemp(join(tmpdir(), "pi-persona-crash-"));
		const agentDir = join(root, "agent"), cwd = join(root, "workspace"), ticks = join(root, "ticks");
		await Promise.all([join(agentDir, "persona", "agents"), cwd, ticks].map((dir) => mkdir(dir, { recursive: true })));
		await writeFile(join(agentDir, "persona", "agents", "crash-worker.md"), "---\nname: crash-worker\ntools: bash\n---\nWorker.\n");
		await writeFile(join(agentDir, "settings.json"), JSON.stringify({ extensions: [provider, extension], retry: { enabled: false }, compaction: { enabled: false } }));
		const live = new Set<ChildProcess>();
		const start = (...args: string[]) => {
			const child = spawn(process.execPath, [cli, "--mode", "rpc", "--model", "crash-test/local", ...args], {
				cwd, windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
				env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_AGENT_DIR: agentDir, PI_OFFLINE: "1", PI_PERSONA_ENGINE: "child", CRASH_TICKS: ticks },
			});
			live.add(child);
			child.stdin.on("error", () => {});
			child.stdout.resume();
			const exited = new Promise<void>((resolve) => child.once("exit", () => { live.delete(child); resolve(); }));
			return { child, exited, say: (message: string) => child.stdin.write(`${JSON.stringify({ type: "prompt", message })}\n`) };
		};
		const count = async (name: string) => (await readFile(join(ticks, name), "utf8").catch(() => "")).split("\n").length - 1;
		const stops = (name: string) => until(`${name} stops`, async () => { const before = await count(name); await sleep(1_500); return await count(name) === before; }, 15_000);
		try {
			const first = start();
			first.say("LAUNCH");
			await until("worker and script are busy", async () => await count("worker") > 2 && await count("script") > 2);
			if (crash === "kill") first.child.kill("SIGKILL");
			else first.say("THROW");
			await first.exited;
			const crashedAt = Date.now();
			await sleep(100);
			await writeFile(join(ticks, "gone"), "");
			// A killed Pi runs no code. The orphaned worker then ends its own command, except on Windows, where the
			// system ends the worker first and the command's descendants belong to nobody.
			if (crash === "uncaught exception") await stops("script");
			if (crash === "uncaught exception" || process.platform !== "win32") await stops("worker");

			const session = (await filesUnder(join(agentDir, "sessions")))[0];
			assert.ok(session);
			const second = start("--session", session);
			second.say("CONTINUE");
			const notice = await until("the restore notice", async () => {
				for (const line of (await readFile(session, "utf8")).split("\n")) {
					if (line.includes("Session restored.")) return (JSON.parse(line) as { content: string }).content;
				}
				return undefined;
			});
			assert.match(notice, /^Session restored\. Pi had closed unexpectedly\. /);
			assert.match(notice, /: run run-1 \(stopped or never reported\); 1 script\./);

			const events = await until("the new telemetry", async () => {
				for (const file of await filesUnder(agentDir)) {
					if (file.startsWith(join(agentDir, "sessions"))) continue;
					const read = (await readFile(file, "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line) as { type: string; ts: number; payload: { reason?: string } });
					if (read.filter((event) => event.type === "instance.started").length === 2) return read;
				}
				return undefined;
			});
			const restarted = events.findLastIndex((event) => event.type === "instance.started");
			const closed = events[restarted - 1];
			assert.equal(closed?.type, "instance.stopped");
			assert.equal(closed?.payload.reason, "crashed");
			assert.ok(closed!.ts <= crashedAt, "the old run ends when it was last seen, not when Pi came back");
			second.child.stdin.end();
			await second.exited;
		} finally {
			for (const child of live) child.kill("SIGKILL");
			await rm(root, { recursive: true, force: true, maxRetries: 60, retryDelay: 500 });
		}
	});
}
