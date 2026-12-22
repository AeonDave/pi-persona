import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdtemp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getShellConfig, SHELL_COMMAND_ENV_VAR } from "@earendil-works/pi-coding-agent";
import { applyWorktreeVerification, captureVerificationTarget, runWorktreeVerification } from "../../src/engine/worktree-verification.ts";
import { createBuildEngine, type BuildEngineDeps } from "../../src/extension/engine.ts";
import { captureWorktreeArtifact, defaultGitExec, MAX_WORKTREE_ARTIFACT_CHARS, withWorktree } from "../../src/engine/worktree.ts";
import { emptyUsage } from "../../src/engine/stream.ts";
import { createTerminalResultRecord, readStoredBodyPage } from "../../src/results/record.ts";
import { RESULT_MAX_BODY_CHARS } from "../../src/results/types.ts";

test("the verification target pins the exact filesystem IDs, not rounded doubles", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-persona-wt-"));
	try {
		const { dev, ino } = await lstat(dir, { bigint: true });
		assert.deepEqual(await captureVerificationTarget(dir), { dev, ino });
	} finally { await rm(dir, { recursive: true }); }
});

test("concurrent shell commands preserve the parent environment and execute their own source", async () => {
	const previous = process.env[SHELL_COMMAND_ENV_VAR];
	const marker = getShellConfig().commandTransport === "env" ? "parent-environment-marker" : undefined;
	if (marker === undefined) delete process.env[SHELL_COMMAND_ENV_VAR];
	else process.env[SHELL_COMMAND_ENV_VAR] = marker;
	try {
		const labels = ["first", "second"];
		const runs = labels.map((label) => runWorktreeVerification({
			command: `node -e "console.log(JSON.stringify(['${label}', process.env.${SHELL_COMMAND_ENV_VAR} ?? null]))"`,
		}, process.cwd()));
		assert.equal(process.env[SHELL_COMMAND_ENV_VAR], marker);
		const results = await Promise.all(runs);
		for (const [i, { report }] of results.entries()) {
			assert.equal(report.status, "passed", report.output);
			assert.deepEqual(JSON.parse(report.output.trim()), [labels[i], null]);
		}
		assert.equal(process.env[SHELL_COMMAND_ENV_VAR], marker);
	} finally {
		if (previous === undefined) delete process.env[SHELL_COMMAND_ENV_VAR];
		else process.env[SHELL_COMMAND_ENV_VAR] = previous;
	}
});

async function fixture() {
	const temp = await mkdtemp(join(tmpdir(), "persona-verify-git-"));
	const repo = join(temp, "repo");
	await mkdir(repo);
	const git = async (...args: string[]) => { const result = await defaultGitExec(["-C", repo, ...args]); assert.equal(result.code, 0, result.stderr); };
	await git("init", "--quiet");
	await git("config", "user.name", "Persona Test");
	await git("config", "user.email", "persona@example.invalid");
	await git("config", "core.hooksPath", join(temp, "empty-hooks"));
	await writeFile(join(repo, "file.txt"), "baseline\n");
	await git("add", "file.txt");
	await git("commit", "--quiet", "-m", "baseline");
	const dirs: string[] = [];
	let allowed = true;
	let workerOk = true;
	let quiescent = true;
	let failureKind: "provider" | "timeout" | "abort" = "provider";
	let workerOutput = "All checks passed (worker claim).";
	let afterWorker: (() => void | Promise<void>) | undefined;
	const agents = [{ name: "a", model: "p/m", systemPrompt: "x", source: "test" }];
	const ctx = { cwd: repo, model: { provider: "p", id: "m" }, modelRegistry: { getAll: () => [], getAvailable: () => [] }, sessionManager: { getSessionId: () => "s" } } as unknown as BuildEngineDeps["lastCtx"];
	const deps = (): BuildEngineDeps => ({ agents, contractDefs: {}, controller: { activePersona: undefined, capabilities: undefined } as never, host: { getThinkingLevel: () => "high" } as never, config: { engine: "child", broker: false, changeReport: false } as never, personaConfigs: {} as never, lastCtx: ctx, engineFactories: { makeInProcessEngine: () => { throw new Error("unexpected inproc"); }, makeEngine: (options) => ({ run: async (spec) => {
		const cwd = options.cwd!;
		dirs.push(cwd);
		await writeFile(join(cwd, "file.txt"), "worker edit\n");
		await afterWorker?.();
		return { agent: "a", ok: workerOk, output: workerOutput, usage: emptyUsage(), sessionQuiescent: quiescent, ...(spec.session ? { sessionSaved: workerOk } : {}), ...(workerOk ? {} : { failureKind, modelUsed: "p/m", error: "worker failed" }) };
	} }) }, makeBrokerDeps: () => undefined, userAgentDir: () => temp, childPiSettingsEnv: () => ({}), runLimits: { timeoutMs: 1000 } as never, bus: {} as never, supervisorHandle: "s", canVerify: () => allowed });
	return { repo, temp, dirs, agents, engine: createBuildEngine(deps)(undefined, undefined, { providerFallback: false }), setAllowed: (v: boolean) => { allowed = v; }, setOutput: (value: string) => { workerOutput = value; }, setWorker: (ok: boolean, quiet = true, kind: "provider" | "timeout" | "abort" = "provider") => { workerOk = ok; quiescent = quiet; failureKind = kind; }, afterWorker: (fn: () => void | Promise<void>) => { afterWorker = fn; }, cleanup: async () => {
		for (const dir of dirs) if (existsSync(dir)) {
			await defaultGitExec(["-C", repo, "worktree", "remove", "--force", dir]);
			await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); // a killed command can briefly hold it on Windows
		}
		await rm(temp, { recursive: true, force: true });
	} };
}

test("a proposed patch remains readable but cannot substitute for a worktree edit under verification", { timeout: 30000 }, async () => {
	const f = await fixture();
	try {
		const proposal = "--- a/file.txt\n+++ b/file.txt\n@@ -1 +1 @@\n-baseline\n+worker edit\n";
		f.setOutput(proposal);
		f.afterWorker(() => writeFile(join(f.dirs.at(-1)!, "file.txt"), "baseline\n"));
		const spec = { agent: "a", task: "edit", isolation: "worktree" as const };
		const plain = await f.engine.run(spec);
		assert.equal(plain.ok, true, plain.error);
		assert.equal(plain.output, proposal);
		const checked = await f.engine.run({ ...spec, verification: { command: "node -e \"require('node:fs').writeFileSync('report.txt','ok')\"" } });
		assert.equal(checked.ok, false, "neither worker prose nor files created by the check are the requested change");
		assert.equal(checked.failureKind, "contract");
		assert.equal(checked.verification?.status, "skipped");
		assert.match(checked.error!, /no worktree changes/i);
		assert.ok(checked.output.includes(proposal.trim()));
		assert.doesNotMatch(checked.output, /ISOLATED WORKTREE ARTIFACT/);
		assert.equal(checked.worktreeRecovery?.path, f.dirs[1]);
		assert.equal(existsSync(join(f.dirs[1]!, "report.txt")), false);
	} finally { await f.cleanup(); }
});

test("a successful command that undoes the edit cannot promote a worker's text patch", { timeout: 30000 }, async () => {
	const f = await fixture();
	try {
		f.setOutput("--- a/file.txt\n+++ b/file.txt\n@@ -1 +1 @@\n-baseline\n+worker edit\n");
		const result = await f.engine.run({ agent: "a", task: "edit", isolation: "worktree",
			verification: { command: "node -e \"require('node:fs').writeFileSync('file.txt','baseline\\n')\"" } });
		assert.equal(result.ok, false);
		assert.equal(result.verification?.exitCode, 0);
		assert.equal(result.failureKind, "contract");
		assert.equal(result.worktreeRecovery?.path, f.dirs[0]);
		assert.match(result.output, /\+worker edit/);
		assert.doesNotMatch(result.output, /ISOLATED WORKTREE ARTIFACT/);
	} finally { await f.cleanup(); }
});

for (const stage of ["input", "export"]) {
	test(`verification rejects a text fallback when ${stage} capture exceeds the patch bound`, { timeout: 30000 }, async () => {
		const f = await fixture();
		try {
			f.setOutput("--- a/file.txt\n+++ b/file.txt\n@@ -1 +1 @@\n-baseline\n+proposal\n");
			const size = MAX_WORKTREE_ARTIFACT_CHARS + 1;
			if (stage === "input") f.afterWorker(() => writeFile(join(f.dirs[0]!, "file.txt"), "x".repeat(size)));
			const result = await f.engine.run({ agent: "a", task: "edit", isolation: "worktree",
				verification: { command: `node -e "require('node:fs').writeFileSync('report.txt','x'.repeat(${size}))"` } });
			assert.equal(result.ok, false);
			assert.equal(result.failureKind, "contract");
			assert.equal(result.verification?.status, stage === "input" ? "skipped" : "error");
			assert.equal(result.verification?.exitCode, stage === "input" ? undefined : 0);
			assert.equal(result.verification?.exportPatchSha256, undefined);
			assert.equal(result.worktreeRecovery?.path, f.dirs[0]);
			assert.match(result.output, /too large/);
			assert.match(result.output, /\+proposal/);
			assert.doesNotMatch(result.output, /ISOLATED WORKTREE ARTIFACT/);
			assert.equal(existsSync(join(f.dirs[0]!, "report.txt")), stage === "export");
		} finally { await f.cleanup(); }
	});
}

test("a check cannot substitute its generated report for the entire worker patch", { timeout: 30000 }, async () => {
	const f = await fixture();
	try {
		const result = await f.engine.run({ agent: "a", task: "edit", isolation: "worktree",
			verification: { command: "node -e \"const fs=require('fs');fs.writeFileSync('file.txt','baseline\\n');fs.writeFileSync('report.txt','ok')\"" } });
		assert.equal(result.ok, false);
		assert.equal(result.verification?.exitCode, 0);
		assert.match(result.error!, /no worker patch survived/i);
		assert.equal(result.worktreeRecovery?.path, f.dirs[0]);
		assert.match(result.output, /report\.txt/);
	} finally { await f.cleanup(); }
});

test("cancellation after the worker withholds the patch and retains the checkout", { timeout: 30000 }, async () => {
	const f = await fixture();
	try {
		const stop = new AbortController();
		f.afterWorker(() => stop.abort());
		const result = await f.engine.run({ agent: "a", task: "edit", isolation: "worktree",
			verification: { command: "echo unexpected" } }, undefined, stop.signal);
		assert.equal(result.failureKind, "abort");
		assert.equal(result.verification?.status, "skipped");
		assert.equal(result.worktreeRecovery?.path, f.dirs[0]);
		assert.doesNotMatch(result.output, /ISOLATED WORKTREE ARTIFACT/);
		assert.match(result.worktreeRecovery!.reason, /^Cancelled; retained without export/);
	} finally { await f.cleanup(); }
});

test("a stopped worker that is not proven quiescent keeps the may-still-be-writing warning", { timeout: 30000 }, async () => {
	const f = await fixture();
	try {
		f.setWorker(false, false, "abort");
		const result = await f.engine.run({ agent: "a", task: "edit", isolation: "worktree" });
		assert.equal(result.failureKind, "abort");
		assert.match(result.worktreeRecovery!.reason, /may still be writing/);
		assert.doesNotMatch(result.worktreeRecovery!.reason, /^Cancelled/);
	} finally { await f.cleanup(); }
});

test("cancelling verification mid-command keeps the may-still-be-writing warning", { timeout: 30000 }, async () => {
	const f = await fixture();
	try {
		const stop = new AbortController();
		const running = f.engine.run({ agent: "a", task: "edit", isolation: "worktree",
			verification: { command: "node -e \"require('node:fs').writeFileSync('started.txt','x');setInterval(()=>{},1000)\"" } }, undefined, stop.signal);
		// Abort only once the command is demonstrably running in the retained checkout.
		for (let attempt = 0; attempt < 600 && !(f.dirs[0] && existsSync(join(f.dirs[0], "started.txt"))); attempt++) await new Promise((resolve) => setTimeout(resolve, 50));
		assert.ok(f.dirs[0] && existsSync(join(f.dirs[0], "started.txt")), "the verification command started");
		stop.abort();
		const result = await running;
		assert.equal(result.failureKind, "abort");
		assert.equal(result.verification?.status, "aborted");
		assert.match(result.worktreeRecovery!.reason, /may still be writing/);
		assert.doesNotMatch(result.worktreeRecovery!.reason, /^Cancelled/);
	} finally { await f.cleanup(); }
});

for (const stage of ["failed worker", "successful command"] as const) {
	test(`losing the Git link during capture after a ${stage} withholds that snapshot`, { timeout: 30000 }, async () => {
		const f = await fixture();
		try {
			await withWorktree(f.repo, defaultGitExec, async (path, baseCommit) => {
				f.dirs.push(path);
				const link = join(path, ".git");
				const saved = join(f.temp, "saved-link");
				const ok = stage === "successful command";
				await writeFile(join(path, "file.txt"), "worker edit\n");
				let captures = 0;
				try {
					const { result, artifact } = await applyWorktreeVerification({ command: "echo ok" },
						{ root: f.repo, path, baseCommit }, await captureVerificationTarget(path),
						{ agent: "a", ok, sessionQuiescent: true, output: "", usage: emptyUsage() },
						{ allowed: () => true, capture: async () => {
							const patch = await captureWorktreeArtifact(path, baseCommit);
							assert.ok(patch.ok && patch.diff.includes("+worker edit"));
							if (++captures === (ok ? 2 : 1)) await rename(link, saved);
							return patch;
						} });
					assert.equal(captures, ok ? 2 : 1);
					assert.equal(result.ok, false, "exit zero cannot certify an unregistered checkout");
					assert.equal(artifact, undefined, "a stale capture must not authorize delivery or cleanup");
					assert.equal(result.verification?.status, ok ? "error" : "skipped");
					assert.equal(result.verification?.exitCode, ok ? 0 : undefined);
					assert.equal(result.verification?.exportPatchSha256, undefined);
				} finally {
					if (existsSync(saved)) await rename(saved, link);
				}
				return { cleanup: "remove", value: undefined };
			});
		} finally { await f.cleanup(); }
	});
}

test("cancellation during export wins over a successful command", { timeout: 30000 }, async () => {
	const f = await fixture();
	try {
		await withWorktree(f.repo, defaultGitExec, async (path, baseCommit) => {
			f.dirs.push(path);
			const stop = new AbortController();
			await writeFile(join(path, "file.txt"), "edit");
			let captures = 0;
			const { result, artifact } = await applyWorktreeVerification({ command: "echo ok" },
				{ root: f.repo, path, baseCommit }, await captureVerificationTarget(path),
				{ agent: "a", ok: true, sessionQuiescent: true, output: "", usage: emptyUsage() },
				{ signal: stop.signal, allowed: () => true, capture: async () => {
					const patch = await captureWorktreeArtifact(path, baseCommit);
					if (++captures === 2) stop.abort();
					return patch;
				} });
			assert.equal(result.ok, false);
			assert.equal(result.failureKind, "abort");
			assert.equal(result.verification?.exitCode, 0);
			assert.equal(artifact, undefined);
			return { cleanup: "remove", value: undefined };
		});
	} finally { await f.cleanup(); }
});

test("runtime verification executes in the exact worktree before export and cannot change the source checkout", { timeout: 30000 }, async () => {
	const f = await fixture();
	try {
		const result = await f.engine.run({ agent: "a", task: "edit", isolation: "worktree", verification: { command: "node -e \"require('node:fs').writeFileSync('verified.txt',process.cwd())\"" } });
		assert.equal(result.ok, true, result.error);
		assert.equal(result.verification?.status, "passed");
		assert.equal(result.verification?.exportStatus, "recheck-required");
		assert.match(result.output, /Command passed · export needs recheck/);
		assert.equal(result.verification?.cwd, f.dirs[0]);
		assert.match(result.output, /verified.txt/);
		assert.match(result.output, /patch changed during verification; recheck the export/i);
		assert.notEqual(result.verification?.inputPatchSha256, result.verification?.exportPatchSha256);
		const exported = result.output.split("```diff\n").at(-1)!.split("\n```")[0] + "\n";
		assert.equal(result.verification?.exportPatchSha256, createHash("sha256").update(exported).digest("hex"));
		assert.match(result.output, /RUNTIME WORKTREE VERIFICATION: passed/);
		assert.equal(existsSync(f.dirs[0]!), false);
		assert.equal(existsSync(join(f.repo, "verified.txt")), false);
		assert.equal(await readFile(join(f.repo, "file.txt"), "utf8"), "baseline\n");
	} finally { await f.cleanup(); }
});

test("a passing check rewriting one of two edits keeps both files but cannot approve the changed export", { timeout: 30000 }, async () => {
	const f = await fixture();
	try {
		f.afterWorker(() => writeFile(join(f.dirs[0]!, "second.txt"), "preserved\n"));
		const result = await f.engine.run({ agent: "a", task: "edit", isolation: "worktree",
			verification: { command: "node -e \"require('node:fs').writeFileSync('file.txt','rewritten\\n')\"" } });
		assert.equal(result.ok, true, result.error);
		assert.equal(result.verification?.status, "passed");
		assert.equal(result.verification?.exportStatus, "recheck-required");
		assert.match(result.output, /Command passed · export needs recheck/);
		assert.match(result.output, /\+preserved/);
		assert.match(result.output, /\+rewritten/);
	} finally { await f.cleanup(); }
});

test("runtime verification evidence precedes verbose worker prose and survives archive body truncation", { timeout: 30000 }, async () => {
	const f = await fixture();
	try {
		f.setOutput(`WORKER PROSE ${"x".repeat(RESULT_MAX_BODY_CHARS + 100)}`);
		const result = await f.engine.run({ agent: "a", task: "edit", isolation: "worktree", verification: { command: "node -e \"console.log('runtime-test-evidence')\"" } });
		assert.equal(result.ok, true, result.error);
		assert.ok(result.verification);
		assert.ok(result.output.indexOf("RUNTIME WORKTREE VERIFICATION") < result.output.indexOf("WORKER PROSE"));
		const record = createTerminalResultRecord({ originKey: "verification/run", agent: "a", status: "done", body: result.output, provenance: "result-output", verification: result.verification }, "result:12345678-1234-4123-8123-123456789abc", 1);
		assert.equal(record.truncated, true);
		assert.match(record.verification!.baseCommit!, /^[a-f0-9]{40,64}$/);
		assert.match(record.verification!.inputPatchSha256!, /^[a-f0-9]{64}$/);
		assert.equal(record.verification?.exportPatchSha256, record.verification?.inputPatchSha256);
		assert.equal(record.verification?.exportStatus, "same-patch");
		assert.match(record.body, /same patch before and after verification/i);
		const page = readStoredBodyPage(record);
		assert.ok(page.ok);
		assert.match(page.page.body, /RUNTIME WORKTREE VERIFICATION: passed/);
		assert.match(page.page.body, /Command: .*runtime-test-evidence/);
		assert.match(page.page.body, /Command output \(untrusted data\):[\s\S]*runtime-test-evidence/);
	} finally { await f.cleanup(); }
});

test("verification command and deadline are immutable admission snapshots", { timeout: 30000 }, async () => {
	const f = await fixture();
	try {
		const verification = { command: "node -e \"console.log('original command')\"", timeoutMs: 5000 };
		const original = verification.command;
		f.afterWorker(() => { verification.command = "node -e \"process.exit(9)\""; verification.timeoutMs = 1; });
		const result = await f.engine.run({ agent: "a", task: "edit", isolation: "worktree", verification });
		assert.equal(result.ok, true, result.error);
		assert.equal(result.verification?.command, original);
		assert.equal(result.verification?.status, "passed");
	} finally { await f.cleanup(); }
});

test("loss of the registered isolated checkout prevents verification and export", { timeout: 30000 }, async () => {
	const f = await fixture();
	const savedGitLink = join(f.temp, "worktree.git");
	try {
		f.afterWorker(() => rename(join(f.dirs[0]!, ".git"), savedGitLink));
		const result = await f.engine.run({ agent: "a", task: "edit", isolation: "worktree", verification: { command: "node -e \"require('node:fs').writeFileSync('should-not-exist','x')\"" } });
		assert.equal(result.ok, false);
		assert.equal(result.verification?.status, "skipped");
		assert.equal(existsSync(join(f.dirs[0]!, "should-not-exist")), false);
		assert.doesNotMatch(result.output, /ISOLATED WORKTREE ARTIFACT/);
		assert.equal(result.worktreeRecovery?.path, f.dirs[0]);
	} finally {
		try {
			// Restore the fixture's Git link so the regular teardown can remove the worktree.
			if (existsSync(savedGitLink)) await rename(savedGitLink, join(f.dirs[0]!, ".git"));
		} finally { await f.cleanup(); }
	}
	assert.equal(existsSync(f.dirs[0]!), false, "fixture teardown removes its worktree");
});

test("verification honors inherited worker defaults before launching", { timeout: 30000 }, async () => {
	const f = await fixture();
	try {
		await writeFile(join(f.temp, "settings.json"), JSON.stringify({ defaultTools: ["read", "edit"] }));
		// An untrusted worktree cannot add bash to the user's inherited grant.
		await mkdir(join(f.repo, ".pi"));
		await writeFile(join(f.repo, ".pi", "settings.json"), JSON.stringify({ defaultTools: ["read", "edit", "bash"] }));
		assert.equal((await defaultGitExec(["-C", f.repo, "add", "-f", ".pi/settings.json"])).code, 0);
		assert.equal((await defaultGitExec(["-C", f.repo, "commit", "-qm", "project defaults"])).code, 0);
		const result = await f.engine.run({ agent: "a", task: "edit", isolation: "worktree", verification: { command: "echo denied" } });
		assert.equal(result.ok, false);
		assert.match(result.error!, /effective host defaults/);
		assert.equal(f.dirs.length, 0);
	} finally { await f.cleanup(); }
});

test("continued worktree verification runs again in the retained checkout before exporting its latest state", { timeout: 30000 }, async () => {
	const f = await fixture();
	try {
		const verification = { command: "node -e \"const fs=require('node:fs');fs.writeFileSync('counter.txt',String(fs.existsSync('counter.txt')?Number(fs.readFileSync('counter.txt'))+1:1))\"" };
		const first = await f.engine.run({ agent: "a", task: "edit", isolation: "worktree", verification, session: { file: join(f.temp, "session.jsonl"), resume: false } });
		assert.equal(first.ok, true, first.error);
		assert.ok(first.sessionWorktree);
		await writeFile(join(f.repo, "unrelated.txt"), "keep unrelated work");
		const second = await f.engine.run({ agent: "a", task: "again", isolation: "worktree", verification, session: { file: join(f.temp, "session.jsonl"), resume: true, worktree: first.sessionWorktree } });
		assert.equal(second.ok, true, second.error);
		assert.equal(second.verification?.cwd, first.sessionWorktree.path);
		assert.equal(second.verification?.baseCommit, first.sessionWorktree.baseCommit);
		assert.equal(second.verification?.inputPatchSha256, first.verification?.exportPatchSha256);
		assert.notEqual(second.verification?.inputPatchSha256, second.verification?.exportPatchSha256);
		assert.equal(await readFile(join(first.sessionWorktree.path, "counter.txt"), "utf8"), "2");
		assert.match(second.output, /\+2/);
		assert.equal(await readFile(join(f.repo, "unrelated.txt"), "utf8"), "keep unrelated work");
	} finally { await f.cleanup(); }
});

test("a real verification deadline retains the worktree without attempting final export", { timeout: 30000 }, async () => {
	const f = await fixture();
	try {
		// The verifier records its own pid in the retained worktree (stdout of a force-killed process
		// can be lost), and the deadline leaves node startup room on a loaded host.
		const result = await f.engine.run({ agent: "a", task: "edit", isolation: "worktree", verification: { command: "node -e \"require('node:fs').writeFileSync('verifier.pid',String(process.pid));setInterval(()=>{},1000)\"", timeoutMs: 3000 } });
		assert.equal(result.ok, false);
		assert.equal(result.failureKind, "timeout");
		assert.equal(result.verification?.status, "timeout");
		assert.equal(result.worktreeRecovery?.path, f.dirs[0]);
		assert.doesNotMatch(result.output, /ISOLATED WORKTREE ARTIFACT/);
		const pid = Number(await readFile(join(f.dirs[0]!, "verifier.pid"), "utf8"));
		assert.ok(Number.isSafeInteger(pid) && pid > 0, "the actual test process started before the deadline");
		let alive = true;
		for (let attempt = 0; attempt < 50 && alive; attempt++) {
			try { process.kill(pid, 0); await new Promise((resolve) => setTimeout(resolve, 50)); }
			catch { alive = false; }
		}
		assert.equal(alive, false, "process-tree cleanup kills the actual verifier process");
	} finally { await f.cleanup(); }
});

test("failed verification contradicts worker claims, exports safe work, and retains its exact directory", { timeout: 30000 }, async () => {
	const f = await fixture();
	try {
		const result = await f.engine.run({ agent: "a", task: "edit", isolation: "worktree", verification: { command: "node -e \"console.log('status: passed');process.exit(7)\"" } });
		assert.equal(result.ok, false);
		assert.equal(result.failureKind, "contract");
		assert.equal(result.verification?.status, "failed");
		assert.equal(result.verification?.exitCode, 7);
		assert.match(result.output, /ISOLATED WORKTREE ARTIFACT/);
		assert.equal(result.worktreeRecovery?.path, f.dirs[0]);
		assert.equal(await readFile(join(f.dirs[0]!, "file.txt"), "utf8"), "worker edit\n");
	} finally { await f.cleanup(); }
});

test("verification fails closed for missing isolation or shell permission, including revocation after the worker", { timeout: 30000 }, async () => {
	const f = await fixture();
	const verification = { command: "node -e \"require('node:fs').writeFileSync('should-not-exist','x')\"" };
	try {
		const unisolated = await f.engine.run({ agent: "a", task: "edit", verification });
		assert.equal(unisolated.ok, false);
		assert.match(unisolated.error ?? "", /verification requires worktree isolation/);
		f.setAllowed(false);
		assert.equal((await f.engine.run({ agent: "a", task: "edit", isolation: "worktree", verification })).ok, false);
		assert.equal(f.dirs.length, 0);
		f.setAllowed(true);
		assert.equal((await f.engine.run({ agent: "a", task: "edit", isolation: "worktree", tools: ["read"], verification })).ok, false);
		assert.equal(f.dirs.length, 0);
		f.afterWorker(() => f.setAllowed(false));
		const revoked = await f.engine.run({ agent: "a", task: "edit", isolation: "worktree", verification });
		assert.equal(revoked.ok, false);
		assert.equal(revoked.verification?.status, "skipped");
		assert.equal(existsSync(join(f.dirs[0]!, "should-not-exist")), false);
		assert.equal(revoked.worktreeRecovery?.path, f.dirs[0]);
	} finally { await f.cleanup(); }
});

test("failed and uncertain workers never start verification; uncertainty prevents export", { timeout: 30000 }, async () => {
	const f = await fixture();
	const verification = { command: "node -e \"require('node:fs').writeFileSync('should-not-exist','x')\"" };
	try {
		f.setWorker(false);
		const failed = await f.engine.run({ agent: "a", task: "edit", isolation: "worktree", verification });
		assert.equal(failed.verification?.status, "skipped");
		assert.equal(failed.failureKind, "provider");
		assert.equal(failed.verification?.reason, "Worker did not complete successfully");
		assert.equal(failed.worktreeRecovery, undefined, "a worker provider failure removes its worktree");
		f.setWorker(true, false);
		const uncertain = await f.engine.run({ agent: "a", task: "edit", isolation: "worktree", verification });
		assert.equal(uncertain.verification?.status, "skipped");
		assert.equal(uncertain.ok, false);
		assert.doesNotMatch(uncertain.output, /ISOLATED WORKTREE ARTIFACT/);
		assert.equal(existsSync(join(f.dirs[1]!, "should-not-exist")), false);
	} finally { await f.cleanup(); }
});

test("a non-provider worker failure under requested verification retains the worktree with a truthful notice", { timeout: 30000 }, async () => {
	const f = await fixture();
	try {
		f.setWorker(false, true, "timeout");
		const result = await f.engine.run({ agent: "a", task: "edit", isolation: "worktree", verification: { command: "node -e \"require('node:fs').writeFileSync('should-not-exist','x')\"" } });
		assert.equal(result.ok, false);
		assert.equal(result.failureKind, "timeout");
		assert.equal(result.verification?.status, "skipped");
		assert.equal(result.worktreeRecovery?.path, f.dirs[0]);
		assert.equal(result.worktreeRecovery?.reason, "Isolated worker did not complete; verification did not run; retained for recovery");
		assert.doesNotMatch(result.output, /Worktree verification skipped; retained/);
		assert.equal(existsSync(join(f.dirs[0]!, "should-not-exist")), false);
	} finally { await f.cleanup(); }
});
