import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { compareExport } from "../../../src/engine/export-freshness.ts";
import type { GitExec } from "../../../src/engine/worktree.ts";
import type { WorktreeVerificationResult } from "../../../src/core/worktree-verification.ts";

const digest = createHash("sha256").update("diff\n").digest("hex");
const receipt: WorktreeVerificationResult = { status: "passed", command: "npm test", cwd: "/do-not-open", durationMs: 1,
	baseCommit: "b".repeat(40), inputPatchSha256: digest, exportPatchSha256: digest, exitCode: 0, output: "", outputTruncated: false };

test("incomplete or inconsistent verification metadata cannot start Git or certify the checkout", async () => {
	const { baseCommit: _base, ...noBase } = receipt;
	for (const report of [undefined, noBase, { ...receipt, baseCommit: "--help" }, { ...receipt, exportPatchSha256: "wrong" },
		{ ...receipt, exportStatus: "recheck-required" as const }, { ...receipt, exitCode: 3 }]) {
		let calls = 0;
		const result = await compareExport(process.cwd(), report, () => true, async () => { calls++; throw Error(); });
		assert.equal(result.state, "unknown");
		assert.equal(calls, 0);
	}
});

test("an unsupported Git option never causes an unguarded retry or a misleading drift diagnosis", async () => {
	let calls = 0;
	const result = await compareExport(process.cwd(), receipt, () => true, async args => {
		calls++;
		assert.ok(args.includes("--no-lazy-fetch"));
		return { code: 129, stdout: "", stderr: "unknown option: --no-lazy-fetch" };
	});
	assert.equal(calls, 1);
	assert.equal(result.state, "unknown");
	assert.match(result.reason, /Git.*option.*--no-lazy-fetch/);
});

test("incomparable, failed and changing snapshots never look current", async () => {
	const cwd = await realpath(process.cwd());
	for (const fault of ["index", "revoked", "submodule", "head", "exec", "patch", "index-override", "control"]) {
		let count = 0, reads = 0;
		const argsSeen: string[][] = [];
		const exec: GitExec = async (args) => {
			argsSeen.push(args);
			const ok = (stdout: string) => ({ code: 0, stderr: "", stdout });
			if (args.includes("--show-toplevel")) return ok(cwd + "\n");
			if (args.includes("HEAD")) return ok(fault === "head" && count++ ? "e".repeat(40) : receipt.baseCommit!);
			if (args.includes("--stage")) {
				if (fault === "index") return ok("S 100644 " + "e".repeat(40) + " 0\tmissing\0");
				if (fault === "submodule") return ok("H 160000 " + "e".repeat(40) + " 0\tmodule\0");
				return ok("");
			}
			if (args.includes("diff")) {
				if (fault === "exec") throw Error("command stderr must stay private");
				return ok(fault === "patch" && reads++ ? "different" : "diff\n");
			}
			return ok("");
		};
		const env = process.env.GIT_INDEX_FILE;
		if (fault === "index-override") process.env.GIT_INDEX_FILE = "not-ours";
		try {
			const result = await compareExport(cwd, receipt, () => fault !== "revoked" || argsSeen.length < 2, exec);
			assert.equal(result.state, fault === "control" ? "same-snapshot" : "unknown", fault);
			assert.doesNotMatch(JSON.stringify(result), /private|do-not-open|npm test/);
			assert.ok(argsSeen.every((args) => args.includes("--no-optional-locks") && !args.includes(receipt.cwd)));
			if (fault === "index-override") assert.equal(argsSeen.length, 0);
		} finally {
			if (env === undefined) delete process.env.GIT_INDEX_FILE;
			else process.env.GIT_INDEX_FILE = env;
		}
	}
});
