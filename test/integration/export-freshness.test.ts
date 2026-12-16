import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultGitExec, captureWorktreeArtifact } from "../../src/engine/worktree.ts";
import { compareExport, describeComparison } from "../../src/engine/export-freshness.ts";
import { TerminalResultArchive } from "../../src/results/archive.ts";
import { TERMINAL_RESULT_ENTRY, RESULT_MAX_BODY_CHARS, type TerminalResultRecord } from "../../src/results/types.ts";

test("compare a reopened receipt to the current checkout without applying the export or running its command", { timeout: 30000 }, async (t) => {
	const repo = await mkdtemp(join(tmpdir(), "freshness-"));
	t.after(() => rm(repo, { recursive: true, force: true }));
	const git = async (...args: string[]) => {
		const r = await defaultGitExec(["-C", repo, ...args]);
		assert.equal(r.code, 0, r.stderr);
		return r.stdout.trim();
	};
	await git("init", "--quiet");
	await git("config", "core.hooksPath", join(repo, ".git", "none"));
	await writeFile(join(repo, "file.txt"), "initial\n");
	await git("add", "file.txt");
	await git("-c", "user.name=Test", "-c", "user.email=t@example.invalid", "commit", "-qm", "base");
	const baseCommit = await git("rev-parse", "HEAD");
	await writeFile(join(repo, "file.txt"), "worker\n");
	await writeFile(join(repo, "extra.txt"), "new\n");
	const patch = await captureWorktreeArtifact(repo, baseCommit);
	assert.ok(patch.ok);
	const digest = createHash("sha256").update(patch.diff).digest("hex");
	const logs: TerminalResultRecord[] = [];
	const archive = () => new TerminalResultArchive({ persistent: true,
		entries: () => logs.map(data => ({ type: "custom", customType: TERMINAL_RESULT_ENTRY, data })),
		append: (_type, data) => logs.push(data as TerminalResultRecord) });
	const save = (input = digest, body = "untrusted report") => {
		const saved = archive().save({ originKey: "test-" + logs.length, agent: "worker", status: "done", provenance: "result-output", body,
			verification: { status: "passed", command: "exit 1", exitCode: 0, cwd: join(repo, "never-follow-this-directory"), output: "", outputTruncated: false,
				durationMs: 1, baseCommit, inputPatchSha256: input, exportPatchSha256: digest } });
		assert.ok(saved.ok);
		return saved.ref;
	};
	const ref = save();
	const different = save("a".repeat(64));
	const check = (id = ref, dir = repo) => compareExport(dir, archive().verificationFor(id), () => true);
	const index = await readFile(join(repo, ".git", "index"));
	assert.equal((await check()).state, "same-snapshot");
	const alias = join(repo, "..", repo.split(/[\\/]/).at(-1)! + "-link");
	await symlink(repo, alias, process.platform === "win32" ? "junction" : "dir");
	try {
		assert.equal((await check(ref, alias)).state, "same-snapshot", "an unchanged root link identifies the same directory");
		let replaced = false;
		const changedLink = await compareExport(alias, archive().verificationFor(ref), () => true, async (args) => {
			if (!replaced) {
				replaced = true;
				const other = join(repo, ".git", "other");
				await mkdir(other);
				await unlink(alias);
				await symlink(other, alias, process.platform === "win32" ? "junction" : "dir");
			}
			return defaultGitExec(args);
		});
		assert.equal(changedLink.state, "unknown");
	} finally { await unlink(alias); }
	const sameExport = await check(different);
	assert.equal(sameExport.state, "same-snapshot");
	assert.equal(sameExport.exportStatus, "recheck-required", "matching an unchecked export cannot upgrade it");
	assert.deepEqual(await readFile(join(repo, ".git", "index")), index);
	assert.equal((await check("result:11111111-2222-4333-8444-555555555555")).state, "unknown");
	assert.equal((await check(save(digest, "a".repeat(RESULT_MAX_BODY_CHARS + 1)))).state, "unknown", "cannot revalidate lost payload");
	await mkdir(join(repo, "nested"));
	assert.equal((await check(ref, join(repo, "nested"))).state, "unknown");
	assert.equal((await compareExport(repo, archive().verificationFor(ref), () => false)).state, "unknown");
	await writeFile(join(repo, "extra.txt"), "changed\n");
	assert.equal((await check()).state, "changed");
	await writeFile(join(repo, "extra.txt"), "new\n");
	await git("update-index", "--assume-unchanged", "file.txt");
	assert.equal((await check()).state, "unknown");
	await git("update-index", "--no-assume-unchanged", "file.txt");
	const intact = archive().verificationFor(ref);
	assert.ok(intact);
	let captures = 0;
	const drift = await compareExport(repo, intact, () => true, async (args) => {
		const value = await defaultGitExec(args);
		if (args.includes("--no-index") && ++captures === 1) await writeFile(join(repo, "extra.txt"), "after first capture\n");
		return value;
	});
	assert.equal(drift.state, "unknown");
	assert.equal(captures, 2);
	let granted = true;
	const revoked = await compareExport(repo, intact, () => granted, async (args) => {
		assert.ok(granted);
		granted = false;
		return defaultGitExec(args);
	});
	assert.equal(revoked.state, "unknown");
	assert.match(describeComparison(sameExport), /same-snapshot.*export needs recheck.*not approval/);
	const corrupted = logs[0]!;
	corrupted.body = corrupted.body.replace("report", "REPORT");
	assert.equal((await check()).state, "unknown");
	await git("-c", "user.name=Test", "-c", "user.email=t@example.invalid", "commit", "--allow-empty", "-qm", "moved");
	assert.equal((await check(different)).state, "changed");
});
